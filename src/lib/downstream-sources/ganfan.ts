import {
  constants,
  createCipheriv,
  createPublicKey,
  publicEncrypt,
  randomInt,
  randomUUID,
} from 'node:crypto';

import { waitForSharedLoad } from '@/lib/concurrency';
import type { ApiSite } from '@/lib/config';
import { buildLazyEpisodeUrl, parseLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { parseSeriesStatus } from '@/lib/series-status';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import type { SearchResult } from '@/lib/types';
import { validateProxyUrlForRequest } from '@/lib/url-guard';
import { cleanHtmlTags, normalizeInlineText } from '@/lib/utils';

import { requestSourceBytes, requestSourceJson } from './request.server';
import {
  createTimedAbortController,
  matchesSiteHost,
  NoPlayableEpisodesError,
} from './shared';

const PUBLISH_HOST = 'xpgandroid03-1372779881.cos.ap-beijing.myqcloud.com';
const PUBLISH_URL = `https://${PUBLISH_HOST}/app_xpg_android.txt`;
// 公开 App 协议常量；dataKey/dataIv 使用 UTF-8 原串，不做 Base64/hex 解码。
const PUBLIC_KEY =
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCduNEnfxGaLuQRk5ABzXHhPV43zi00sCHjLo8BYc+Wi6xXm2b4v0i28Sq4WlNCKhseft9fz8kO/qLr6/022o1RcuOU7e4GFL3U9WnNODwRBYSYWd+K8nqpI/tAUDmZEBGRWqjrc7x6aMl3A+xpnWkLbPCLsuhbuuUE3tv09oeOpwIDAQAB';
const DATA_KEY = 'S0VNDTJHOFHHCNMRAW5IV2TOS2PBPQ==';
const DATA_IV = 'OC1A06E197EF10CF3F6058CA7A803B5E';
const COMMON_KEY = 'ed5fdsgucxumegqa';
const PKG = 'com.juechufsh.android.xpg1';
const APP_NAME = '小苹果';
const VERSION = '1.0.0.3';
const V_APP = '1003';
const ORIGIN_TTL_MS = 10 * 60 * 1000;
// 发布服务短时故障时，过期入口最多再用一小时；连续失败只推迟刷新，不延长上限。
const ORIGIN_MAX_STALE_MS = 6 * ORIGIN_TTL_MS;
const ORIGIN_RETRY_MS = 30_000;
const TIMEOUT_MS = 20_000;

type ProtoValue = bigint | Buffer;
type ProtoMessage = Map<number, ProtoValue[]>;
type Origin = { url: string; refreshAt: number; staleUntil: number };
type PlayTarget = { vodPlayFrom: string; playUrl: string };
let deviceId: string | undefined;
let cachedOrigin: Origin | undefined;
let originInflight: Promise<Origin> | undefined;
const episodeInflight = new Map<string, Promise<string>>();

function protocolError(): Error {
  return new Error('干饭返回的协议数据无效');
}

function encodeVarint(value: bigint): Buffer {
  if (value < 0n || value > 0xffffffffffffffffn) throw protocolError();
  const bytes: number[] = [];
  do {
    bytes.push(Number(value & 127n) | (value > 127n ? 128 : 0));
    value >>= 7n;
  } while (value);
  return Buffer.from(bytes);
}

export function encodeGanfanProto(
  fields: ReadonlyArray<readonly [number, string | Buffer | bigint]>,
): Buffer {
  return Buffer.concat(
    fields.flatMap(([field, value]) => {
      if (!Number.isInteger(field) || field < 1 || field > 0x1fffffff) {
        throw protocolError();
      }
      if (typeof value === 'bigint') {
        return [encodeVarint(BigInt(field * 8)), encodeVarint(value)];
      }
      const bytes = Buffer.from(value);
      return [
        encodeVarint(BigInt(field * 8 + 2)),
        encodeVarint(BigInt(bytes.length)),
        bytes,
      ];
    }),
  );
}

export function decodeGanfanProto(input: Uint8Array): ProtoMessage {
  const bytes = Buffer.from(input);
  const result: ProtoMessage = new Map();
  let offset = 0;
  function varint(): bigint {
    let value = 0n;
    for (let i = 0; i < 10; i++) {
      if (offset >= bytes.length) throw protocolError();
      const byte = bytes[offset++];
      if (i === 9 && byte > 1) throw protocolError();
      value |= BigInt(byte & 127) << BigInt(i * 7);
      if (!(byte & 128)) return value;
    }
    throw protocolError();
  }
  while (offset < bytes.length) {
    const tag = varint();
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (field < 1 || field > 0x1fffffff) throw protocolError();
    let value: ProtoValue;
    if (wire === 0) {
      value = varint();
    } else {
      const length =
        wire === 2 ? varint() : wire === 1 ? 8n : wire === 5 ? 4n : -1n;
      if (length < 0n || length > BigInt(bytes.length - offset)) {
        throw protocolError();
      }
      value = bytes.subarray(offset, offset + Number(length));
      offset += Number(length);
    }
    const values = result.get(field) ?? [];
    values.push(value);
    result.set(field, values);
  }
  return result;
}

function text(message: ProtoMessage, field: number): string {
  const value = message.get(field)?.[0];
  return value === undefined ? '' : value.toString();
}

function messages(message: ProtoMessage, field: number): ProtoMessage[] {
  return (message.get(field) ?? []).map((value) => {
    if (!Buffer.isBuffer(value)) throw protocolError();
    return decodeGanfanProto(value);
  });
}

function randomString(length: number): string {
  const chars =
    '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  return (
    Array.from(
      { length: length - 1 },
      () => chars[randomInt(chars.length)],
    ).join('') + '='
  );
}

function encrypt(value: string, key: string, cbc = false): Buffer {
  const cipher = createCipheriv(
    `aes-${Buffer.byteLength(key) * 8}-${cbc ? 'cbc' : 'ecb'}`,
    Buffer.from(key),
    cbc ? Buffer.from(key) : null,
  );
  return Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
}

function requestHeaders(): Record<string, string> {
  deviceId ??= randomUUID().replace(/-/g, '').toUpperCase();
  const timestamp = Date.now();
  const randomStr = randomString(16);
  const sig = publicEncrypt(
    {
      key: createPublicKey({
        key: Buffer.from(PUBLIC_KEY, 'base64'),
        format: 'der',
        type: 'spki',
      }),
      padding: constants.RSA_PKCS1_PADDING,
    },
    Buffer.from(`${timestamp}${randomStr}${V_APP}`),
  ).toString('base64');
  const sig23 = encrypt(`${timestamp}${randomStr}`, DATA_IV).toString('base64');
  const params = {
    country: 'CN',
    vName: VERSION,
    pkg: PKG,
    appName: APP_NAME,
    vApp: V_APP,
    plat: 'android',
    v: 1,
    device: 0,
    tenantId: '',
    uuid: deviceId,
    udid: deviceId,
    androidID: '',
    timestamp,
    random_str: randomStr,
    sig,
    sig2: sig23.slice(0, 8),
    sig3: sig23.slice(8),
  };
  return {
    'User-Agent': 'okhttp/3.12.1',
    Accept: 'application/x-protobuf',
    'Content-Type': 'application/x-protobuf',
    publicParams: JSON.stringify({
      paramsData: encrypt(JSON.stringify(params), COMMON_KEY, true).toString(
        'hex',
      ),
    }),
  };
}

function requestBody(params: Record<string, string>): Buffer {
  const timestamp = Date.now();
  const r8 = randomString(8);
  const r20 = randomString(20);
  // App 按原串拼接，签名内的 &/= 也保持原值，不做表单转义。
  const plain = Object.entries(params)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const encrypted =
    r8 + encrypt(`${plain}${timestamp}`, DATA_KEY).toString('base64');
  return encodeGanfanProto([
    [1, encrypted.slice(0, 20)],
    [2, encrypted.slice(20)],
    [3, r20],
    [4, BigInt(timestamp)],
    [5, r8],
  ]);
}

async function withBudget<T>(
  task: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  const budget = createTimedAbortController(parentSignal, TIMEOUT_MS);
  try {
    return await waitForSharedLoad(() => task(budget.signal), budget.signal);
  } catch (error) {
    if (budget.isTimeout()) throw new Error('干饭请求超时');
    throw error;
  } finally {
    budget.cleanup();
  }
}

function httpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

async function readPublishedOrigin(signal: AbortSignal): Promise<string> {
  const data = await requestSourceJson('干饭发布地址', PUBLISH_URL, { signal });
  const domain =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>).domain
      : undefined;
  const url = typeof domain === 'string' ? httpUrl(domain) : null;
  if (!url || domain !== url.origin)
    throw new Error('干饭发布地址返回的域名无效');
  const validation = await validateProxyUrlForRequest(url.origin, { signal });
  if (!validation.ok) throw new Error('干饭发布地址返回的域名不可用');
  return url.origin;
}

async function refreshOrigin(): Promise<Origin> {
  try {
    const url = await withBudget(readPublishedOrigin);
    const refreshAt = Date.now() + ORIGIN_TTL_MS;
    cachedOrigin = {
      url,
      refreshAt,
      staleUntil: refreshAt + ORIGIN_MAX_STALE_MS,
    };
  } catch (error) {
    const now = Date.now();
    // 业务失败触发的强制刷新也可回退，陈旧上限始终以最后一次发布成功为准。
    if (
      error instanceof ResourceLimitError ||
      !cachedOrigin ||
      now >= cachedOrigin.staleUntil
    ) {
      throw error;
    }
    cachedOrigin.refreshAt = Math.min(
      now + ORIGIN_RETRY_MS,
      cachedOrigin.staleUntil,
    );
  }
  return cachedOrigin;
}

function getOrigin(signal: AbortSignal): Promise<Origin> {
  return waitForSharedLoad(() => {
    if (cachedOrigin && cachedOrigin.refreshAt > Date.now())
      return Promise.resolve(cachedOrigin);
    // 发布地址加载独立计时；单个搜索取消只退出等待，不影响其他消费者。
    originInflight ??= refreshOrigin().finally(() => {
      originInflight = undefined;
    });
    return originInflight;
  }, signal);
}

async function requestGanfan(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
  options: { allowEmptyPayload?: boolean } = {},
): Promise<ProtoMessage> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const origin = await getOrigin(signal);
    try {
      signal.throwIfAborted();
      const bytes = await requestSourceBytes('干饭', origin.url + path, {
        method: 'POST',
        headers: requestHeaders(),
        body: new Uint8Array(requestBody(params)),
        // 接口均为只读查询，出口建连后断开时可换出口重放。
        retrySafeReadOnlyBody: true,
        signal,
      });
      const outer = decodeGanfanProto(new Uint8Array(bytes));
      if (text(outer, 1) !== '200') throw new Error('干饭接口响应失败');
      const payload = outer.get(3)?.[0];
      // 空搜索只返回成功码，省略空消息；详情与取址仍要求正文。
      if (payload === undefined && options.allowEmptyPayload) return new Map();
      if (!Buffer.isBuffer(payload)) throw new Error('干饭接口响应无效');
      return decodeGanfanProto(payload);
    } catch (error) {
      if (signal.aborted || error instanceof ResourceLimitError) throw error;
      // 只强制刷新本次使用的版本，保留旧入口供发布服务同时故障时回退。
      if (cachedOrigin === origin) cachedOrigin.refreshAt = 0;
      if (attempt === 1) throw error;
    }
  }
  throw new Error('干饭接口响应失败');
}

export function isGanfanSource(site: ApiSite): boolean {
  return matchesSiteHost(site, PUBLISH_HOST);
}

function result(
  site: ApiSite,
  data: ProtoMessage,
  id: string,
  detail: boolean,
): SearchResult {
  const image = messages(data, 2)[0];
  const year = text(data, detail ? 18 : 14);
  const remarks = text(data, detail ? 26 : 13);
  return {
    id,
    title: normalizeInlineText(text(data, detail ? 9 : 5)),
    poster: image
      ? detail
        ? text(image, 1)
        : text(image, 2) || text(image, 1)
      : '',
    year: /^\d{4}$/.test(year) ? year : 'unknown',
    desc: cleanHtmlTags(text(data, detail ? 6 : 4)),
    ...(!detail && { class: text(data, 15) }),
    series_status: parseSeriesStatus({ vod_remarks: remarks }),
    episodes: [],
    episodes_titles: [],
    source: site.key,
    source_name: site.name,
    douban_id: 0,
  };
}

export async function searchFromGanfan(
  site: ApiSite,
  query: string,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  return withBudget(async (signal) => {
    const data = await requestGanfan(
      '/api/proto/v5/drama/search',
      {
        searchKeys: query,
        page: '1',
        pagesize: '21',
      },
      signal,
      { allowEmptyPayload: true },
    );
    const entries = messages(data, 1);
    const results = entries
      .map((item) => result(site, item, text(item, 3), false))
      .filter((item) => /^[1-9]\d*$/.test(item.id) && item.title);
    if (entries.length && !results.length) throw new Error('干饭搜索响应无效');
    return results;
  }, signal);
}

// 详情生成与取址解析共用，保证交付的每个懒地址都能被解析。
function toPlayTarget(
  vodPlayFrom: unknown,
  playUrl: unknown,
): PlayTarget | null {
  if (
    typeof vodPlayFrom !== 'string' ||
    !/^[\w-]{1,100}$/.test(vodPlayFrom) ||
    typeof playUrl !== 'string' ||
    !playUrl.trim() ||
    playUrl.length > 6000 ||
    /[\u0000-\u001f]/.test(playUrl)
  )
    return null;
  return { vodPlayFrom, playUrl };
}

function lazyPath(target: PlayTarget): string | null {
  const path = `/play/${Buffer.from(JSON.stringify(target)).toString('base64url')}`;
  return parseLazyEpisodeUrl(buildLazyEpisodeUrl('ganfan', path)) ? path : null;
}

function directMediaUrl(playUrl: string): string | undefined {
  const url = httpUrl(playUrl);
  return url && /\.(?:m3u8|mp4)$/i.test(url.pathname) ? url.href : undefined;
}

export async function getDetailFromGanfan(
  site: ApiSite,
  id: string,
): Promise<SearchResult> {
  if (!/^[1-9]\d{0,19}$/.test(id)) throw new Error('无效的干饭作品编号');
  return withBudget(async (signal) => {
    const data = await requestGanfan(
      '/api/proto/v5/drama/getDetail',
      { id },
      signal,
    );
    const detail = result(site, data, id, true);
    if (!detail.title) throw new Error('干饭详情响应无效');
    const groups = new Map<
      string,
      Array<{ title: string; url: string; source: string; direct: boolean }>
    >();
    const entries = messages(data, 29);
    // 续播按组内下标定位，混合线路只删懒解析条目会使后续集号前移。
    const skippedSources = new Set(['yunpan']);
    for (const entry of entries) {
      const source = text(entry, 9);
      if (source !== 'hongguo' && source !== 'duanju') continue;
      const playUrl = text(entry, 4);
      if (playUrl && !directMediaUrl(playUrl)) skippedSources.add(source);
    }
    let invalidEpisode = false;
    for (const entry of entries) {
      const title = normalizeInlineText(text(entry, 2));
      const rawUrl = entry.get(4)?.[0];
      const rawSource = entry.get(9)?.[0];
      if (!title || !Buffer.isBuffer(rawUrl) || !Buffer.isBuffer(rawSource)) {
        invalidEpisode = true;
        continue;
      }
      const playUrl = rawUrl.toString();
      const vodPlayFrom = rawSource.toString();
      const label = normalizeInlineText(text(entry, 10)) || vodPlayFrom;
      if (!vodPlayFrom.trim()) {
        invalidEpisode = true;
        continue;
      }
      if (!playUrl || skippedSources.has(vodPlayFrom)) continue;
      const direct = directMediaUrl(playUrl);
      let url = direct;
      if (!url) {
        const target = toPlayTarget(vodPlayFrom, playUrl);
        const path = target && lazyPath(target);
        if (!path) {
          invalidEpisode = true;
          continue;
        }
        url = buildLazyEpisodeUrl('ganfan', path);
      }
      const group = groups.get(label) ?? [];
      group.push({
        title,
        url,
        source: vodPlayFrom,
        direct: Boolean(direct),
      });
      groups.set(label, group);
    }
    if (!groups.size) {
      if (invalidEpisode) throw new Error('干饭剧集响应无效');
      throw new NoPlayableEpisodesError('干饭暂无可用剧集');
    }
    // 部分目标无法解析的线路保留为备选；多集作品中混入的单集直链组让出默认起播位置。
    const multiEpisode = [...groups.values()].some(
      (episodes) => episodes.length > 1,
    );
    const orderedGroups = [...groups].map(([label, episodes]) => ({
      label,
      episodes,
      priority:
        multiEpisode && episodes.length === 1 && episodes[0].direct
          ? 2
          : episodes.some(({ source }) => source === 'RRSP')
            ? 1
            : 0,
    }));
    orderedGroups.sort((a, b) => a.priority - b.priority);
    detail.episode_group_kind = 'lines';
    detail.episode_groups = [];
    for (const { label, episodes } of orderedGroups) {
      detail.episode_groups.push({ label, count: episodes.length });
      detail.episodes.push(...episodes.map((episode) => episode.url));
      detail.episodes_titles.push(...episodes.map((episode) => episode.title));
    }
    return detail;
  });
}

function parsePlayTarget(path: string): PlayTarget {
  if (!parseLazyEpisodeUrl(buildLazyEpisodeUrl('ganfan', path)))
    throw new Error('无效的干饭集数地址');
  let target: unknown;
  try {
    const encoded = path.slice('/play/'.length);
    const bytes = Buffer.from(encoded, 'base64url');
    if (bytes.toString('base64url') !== encoded) throw new Error();
    target = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('无效的干饭集数地址');
  }
  if (!target || typeof target !== 'object' || Array.isArray(target))
    throw new Error('无效的干饭集数地址');
  const { vodPlayFrom, playUrl } = target as Record<string, unknown>;
  const parsed =
    Object.keys(target).length === 2 && toPlayTarget(vodPlayFrom, playUrl);
  if (!parsed) throw new Error('无效的干饭集数地址');
  return parsed;
}

export async function resolveGanfanEpisodeUrlByPath(
  _site: ApiSite,
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const target = parsePlayTarget(path);
  return withBudget(async (signal) => {
    let pending = episodeInflight.get(path);
    if (!pending) {
      pending = withBudget(async (sharedSignal) => {
        const data = await requestGanfan(
          '/api/proto/v5/videoUsableUrl',
          target,
          sharedSignal,
        );
        const url = httpUrl(text(data, 1));
        if (!url) throw new Error('干饭返回的播放地址无效');
        const headerNames = messages(data, 6)
          .map((header) => text(header, 1))
          .filter(Boolean);
        if (headerNames.length) {
          // 当前播放契约只支持 URL；只记录字段名，避免把媒体令牌写入日志。
          console.warn('[ganfan.playback-headers]', {
            source: target.vodPlayFrom,
            names: headerNames,
          });
        }
        const validation = await validateProxyUrlForRequest(url.href, {
          signal: sharedSignal,
        });
        if (!validation.ok) throw new Error('干饭播放地址不可用');
        return validation.url;
      }).finally(() => {
        episodeInflight.delete(path);
      });
      episodeInflight.set(path, pending);
    }
    return waitForSharedLoad(() => pending!, signal);
  }, signal);
}
