import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { setImmediate as scheduleImmediate } from 'node:timers';
import { createGunzip } from 'node:zlib';

import { normalizeLiveChannelName } from '@/features/live/lib/liveChannelName';
import {
  createLiveLineId,
  getLiveUserAgent,
} from '@/features/live/lib/liveLineId.server';
import { normalizeLiveLogoUrl } from '@/features/live/lib/liveLogoUrl';
import type { LiveChannel } from '@/features/live/types';
import { runWithConcurrency } from '@/lib/concurrency';
import { getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';
import {
  fetchStreamThroughProxy,
  fetchTextThroughProxy,
  getProxyUrlForTarget,
} from '@/lib/http-proxy-json';
import { createSwrCache } from '@/lib/server-cache';
import { fetchWithUrlGuard, UrlValidationError } from '@/lib/url-guard';
import type { AdminConfig } from '@/types/admin';

const defaultUA = getLiveUserAgent();
const MAX_LIVE_PLAYLIST_BYTES = 5 * 1024 * 1024;
const MAX_EPG_RESPONSE_BYTES = 50 * 1024 * 1024;
const MAX_EPG_TEXT_BYTES = 100 * 1024 * 1024;
const MAX_EPG_XML_BLOCK_CHARS = 2 * 1024 * 1024;
const EPG_PARSE_CHUNK_BYTES = 256 * 1024;
const DEFAULT_EPG_PAST_HOURS = 6;
const DEFAULT_EPG_FUTURE_HOURS = 48;
const DEFAULT_EPG_PROGRAMS_PER_CHANNEL = 240;

export interface LiveChannels {
  channelNumber: number;
  channels: LiveChannel[];
  epgUrl: string;
  epgs: {
    [key: string]: {
      start: string;
      end: string;
      title: string;
    }[];
  };
}

type LiveConfigEntry = NonNullable<AdminConfig['LiveConfig']>[number];

const CACHE_FRESH_MS = 30 * 60 * 1000;
const CACHE_STALE_MS = 90 * 60 * 1000;
const DEFAULT_LIVE_REFRESH_CONCURRENCY = 2;
const cachedLiveChannels = createSwrCache<{
  configKey: string;
  data: LiveChannels;
  epgExpiresAt: number;
}>({
  name: 'live-channels',
  freshMs: CACHE_FRESH_MS,
  staleMs: CACHE_STALE_MS,
  maxSize: 64,
  maxWeightBytes: 32 * 1024 * 1024,
});
type LiveRefresh = {
  configKey: string;
  playlist: Promise<LiveChannels>;
  complete: Promise<LiveChannels>;
};
const inflightRequests = new Map<string, LiveRefresh>();

function getLiveConfigCacheKey(liveInfo: LiveConfigEntry) {
  return JSON.stringify([
    liveInfo.key,
    liveInfo.url.trim(),
    liveInfo.ua?.trim() || defaultUA,
    liveInfo.epg?.trim() || '',
  ]);
}

export function deleteCachedLiveChannels(key: string) {
  cachedLiveChannels.invalidate(key);
  inflightRequests.delete(key);
}

export function isLiveEntryEnabledInConfig(config: {
  SiteConfig?: { EnableLiveEntry?: boolean };
}) {
  return config.SiteConfig?.EnableLiveEntry === true;
}

export async function isLiveEntryEnabled() {
  const config = await getConfigForRead();
  return isLiveEntryEnabledInConfig(config);
}

export async function getCachedLiveChannels(
  key: string,
  { includeEpg = false }: { includeEpg?: boolean } = {},
): Promise<LiveChannels | null> {
  const config = await getConfigForRead();
  if (!isLiveEntryEnabledInConfig(config)) return null;

  const liveInfo = config.LiveConfig?.find((live) => live.key === key);
  if (!liveInfo || liveInfo.disabled) return null;

  const entry = cachedLiveChannels.peek(key);
  const cached =
    entry?.value.configKey === getLiveConfigCacheKey(liveInfo) ? entry : null;
  if (cached?.fresh) return withUnexpiredEpg(cached.value);

  const { playlist, complete } = loadLiveChannels(liveInfo);
  if (cached || !includeEpg) {
    void complete.catch((error) => {
      if (cached)
        console.warn(`后台刷新直播源失败 [${liveInfo.name || key}]:`, error);
    });
  }
  if (cached) return withUnexpiredEpg(cached.value);

  const data = await (includeEpg ? complete : playlist);
  return data.channelNumber > 0 ? data : null;
}

function withUnexpiredEpg({
  data,
  epgExpiresAt,
}: {
  data: LiveChannels;
  epgExpiresAt: number;
}) {
  return epgExpiresAt && epgExpiresAt <= Date.now()
    ? { ...data, epgs: {} }
    : data;
}

export async function refreshLiveChannels(
  liveInfo: LiveConfigEntry,
  persistCount = true,
): Promise<number> {
  return (await loadLiveChannels(liveInfo, persistCount).complete)
    .channelNumber;
}

function loadLiveChannels(
  liveInfo: LiveConfigEntry,
  persistCount = true,
): LiveRefresh {
  const { key } = liveInfo;
  const configKey = getLiveConfigCacheKey(liveInfo);
  const existing = inflightRequests.get(key);
  if (persistCount && existing?.configKey === configKey) return existing;

  const ua = liveInfo.ua?.trim() || defaultUA;
  const previous = persistCount
    ? cachedLiveChannels.peek(key)?.value
    : undefined;
  // 删除缓存或配置切换后，迟到的刷新只交付原调用者。
  const isCurrent = () => inflightRequests.get(key) === refresh;
  const playlist = fetchLivePlaylistText(liveInfo.url.trim(), ua).then(
    async (text): Promise<LiveChannels> => {
      const { channels, tvgUrl } = parseLivePlaylist(key, text);
      if (isCurrent())
        await db.setLiveSourceChannelCount(liveInfo, channels.length);
      return {
        channelNumber: channels.length,
        channels: channels.map((channel) => ({
          ...channel,
          lineId: createLiveLineId(liveInfo, channel.url),
        })),
        epgUrl: liveInfo.epg?.trim() || tvgUrl,
        epgs: {},
      };
    },
  );
  const complete = playlist
    .then(async (playlistData) => {
      const { epgUrl, channels } = playlistData;
      const epgs = await parseEpg(epgUrl, ua, channels);
      const now = Date.now();
      const fallback =
        previous?.configKey === configKey &&
        previous.data.epgUrl === epgUrl &&
        previous.epgExpiresAt > now
          ? previous
          : undefined;
      const data = { ...playlistData, epgs: epgs ?? fallback?.data.epgs ?? {} };
      const epgExpiresAt = epgs
        ? now + CACHE_FRESH_MS + CACHE_STALE_MS
        : (fallback?.epgExpiresAt ?? 0);
      if (isCurrent())
        cachedLiveChannels.set(key, { configKey, data, epgExpiresAt });
      return data;
    })
    .finally(() => {
      if (isCurrent()) inflightRequests.delete(key);
    });
  const refresh = { configKey, playlist, complete };
  if (persistCount) inflightRequests.set(key, refresh);
  return refresh;
}

export async function refreshLiveChannelSources(
  liveInfos: LiveConfigEntry[],
): Promise<{
  refreshed: number;
  failed: { key: string; name: string }[];
}> {
  const result = {
    refreshed: 0,
    failed: [] as { key: string; name: string }[],
  };
  const tasks = liveInfos
    .filter((liveInfo) => !liveInfo.disabled)
    .map((liveInfo) => async () => {
      try {
        await refreshLiveChannels(liveInfo);
        result.refreshed += 1;
      } catch (error) {
        console.error(
          `刷新直播源失败 [${liveInfo.name || liveInfo.key}]:`,
          error,
        );
        result.failed.push({
          key: liveInfo.key,
          name: liveInfo.name || liveInfo.key,
        });
      }
    });

  await runWithConcurrency(tasks, getLiveRefreshConcurrency());
  return result;
}

function getLiveRefreshConcurrency() {
  const parsed = Number.parseInt(
    process.env.LIVE_REFRESH_CONCURRENCY || '',
    10,
  );
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIVE_REFRESH_CONCURRENCY;
  }
  return Math.min(2, parsed);
}

async function fetchLivePlaylistText(url: string, ua: string): Promise<string> {
  const targetUrl = new URL(url);

  try {
    const response = await fetchWithUrlGuard(targetUrl.toString(), {
      useProxyPool: false,
      headers: {
        'User-Agent': ua,
      },
      timeoutMs: 15_000,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`直播源请求失败: ${response.status}`);
    }
    const buffer = await readResponseBody(
      response,
      MAX_LIVE_PLAYLIST_BYTES,
      '直播源',
    );
    return buffer.toString('utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error instanceof UrlValidationError || isResponseLimitError(error)) {
      throw error;
    }

    const proxyUrl = getProxyUrlForTarget(targetUrl);
    if (!proxyUrl) {
      throw error;
    }

    return fetchTextThroughProxy(targetUrl, proxyUrl, {
      timeoutMs: 15_000,
      userAgent: ua,
      maxBytes: MAX_LIVE_PLAYLIST_BYTES,
    });
  }
}

async function parseEpg(
  epgUrl: string,
  ua: string,
  channels: { tvgId: string; name: string }[],
): Promise<LiveChannels['epgs'] | undefined> {
  if (!epgUrl) {
    return {};
  }

  try {
    return await fetchEpgData(epgUrl, ua, channels);
  } catch (error) {
    console.warn('解析节目单失败:', error);
    return undefined;
  }
}

async function fetchEpgData(
  url: string,
  ua: string,
  channels: { tvgId: string; name: string }[],
) {
  const targetUrl = new URL(url);

  try {
    const response = await fetchWithUrlGuard(targetUrl.toString(), {
      useProxyPool: false,
      headers: {
        Accept: 'application/xml,text/xml,*/*',
        'User-Agent': ua,
      },
      timeoutMs: 30_000,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`节目单请求失败: ${response.status}`);
    }
    return parseEpgResponseStream(
      response.body,
      response.headers,
      targetUrl,
      channels,
      MAX_EPG_RESPONSE_BYTES,
    );
  } catch (error) {
    if (error instanceof UrlValidationError || isResponseLimitError(error)) {
      throw error;
    }

    const proxyUrl = getProxyUrlForTarget(targetUrl);
    if (!proxyUrl) {
      throw error;
    }

    const response = await fetchStreamThroughProxy(targetUrl, proxyUrl, {
      timeoutMs: 30_000,
      userAgent: ua,
      maxBytes: MAX_EPG_RESPONSE_BYTES,
      accept: 'application/xml,text/xml,*/*',
    });
    return parseEpgResponseStream(
      response.body,
      response.headers,
      targetUrl,
      channels,
      MAX_EPG_RESPONSE_BYTES,
    );
  }
}

async function parseEpgResponseStream(
  body: ReadableStream<Uint8Array> | null,
  headers: Headers,
  url: URL,
  channels: { tvgId: string; name: string }[],
  maxResponseBytes: number,
) {
  if (!body) {
    return {};
  }

  const reader = body.getReader();
  let input: Readable | undefined;
  let decodedStream: Readable | undefined;
  try {
    const firstRead = await reader.read();
    if (firstRead.done || !firstRead.value) return {};

    const firstChunk = Buffer.from(firstRead.value);
    const shouldGunzip = isGzipEpg(headers, url, firstChunk);

    async function* readChunks() {
      let totalBytes = firstChunk.length;
      if (totalBytes > maxResponseBytes) {
        throw new Error('节目单文件过大');
      }
      yield firstChunk;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        totalBytes += chunk.length;
        if (totalBytes > maxResponseBytes) {
          throw new Error('节目单文件过大');
        }
        yield chunk;
      }
    }

    input = Readable.from(readChunks());
    decodedStream = shouldGunzip ? input.pipe(createGunzip()) : input;
    if (decodedStream !== input) {
      input.on('error', (error) => decodedStream?.destroy(error));
    }
    const decoder = new StringDecoder('utf8');
    const collector = new EpgXmlCollector(channels);
    let decodedBytes = 0;

    for await (const rawChunk of decodedStream) {
      const chunk = Buffer.isBuffer(rawChunk)
        ? rawChunk
        : Buffer.from(rawChunk as Uint8Array);
      decodedBytes += chunk.length;
      if (decodedBytes > MAX_EPG_TEXT_BYTES) {
        throw new Error('节目单解压后文件过大');
      }

      for (
        let offset = 0;
        offset < chunk.length;
        offset += EPG_PARSE_CHUNK_BYTES
      ) {
        collector.push(
          decoder.write(chunk.subarray(offset, offset + EPG_PARSE_CHUNK_BYTES)),
        );
        if (offset + EPG_PARSE_CHUNK_BYTES < chunk.length) {
          await yieldToEventLoop();
        }
      }
    }

    collector.push(decoder.end());
    return collector.finish();
  } finally {
    decodedStream?.destroy();
    input?.destroy();
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function isGzipEpg(headers: Headers, url: URL, firstChunk: Buffer) {
  const contentEncoding = headers.get('content-encoding') || '';
  const hasGzipHint =
    contentEncoding.toLowerCase().includes('gzip') ||
    url.pathname.toLowerCase().endsWith('.gz');
  if (firstChunk.length < 2) {
    return hasGzipHint;
  }
  return firstChunk[0] === 0x1f && firstChunk[1] === 0x8b;
}

function yieldToEventLoop() {
  return new Promise<void>((resolve) => scheduleImmediate(resolve));
}

async function readResponseBody(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) {
    return Buffer.alloc(0);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        throw new Error(`${label}文件过大`);
      }
      chunks.push(chunk);
    }

    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function isResponseLimitError(error: unknown): boolean {
  return error instanceof Error && error.message.endsWith('文件过大');
}

export function parseEpgXmlForChannels(
  content: string,
  channels: { tvgId: string; name: string }[],
  options: EpgParseOptions = {},
): {
  [key: string]: {
    start: string;
    end: string;
    title: string;
  }[];
} {
  const collector = new EpgXmlCollector(channels, options);
  collector.push(content);
  return collector.finish();
}

type EpgParseOptions = {
  now?: number;
  pastHours?: number;
  futureHours?: number;
  maxProgramsPerChannel?: number;
};

type EpgProgram = {
  start: string;
  end: string;
  title: string;
};

class EpgXmlCollector {
  private buffer = '';
  private readonly result: Record<string, EpgProgram[]> = {};
  private readonly aliasToKeys: Map<string, Set<string>>;
  private readonly exactAliasToKeys: Map<string, Set<string>>;
  private readonly epgChannelToKeys = new Map<string, Set<string>>();
  private readonly now: number;
  private readonly pastMs: number;
  private readonly futureMs: number;
  private readonly maxProgramsPerChannel: number;

  constructor(
    channels: { tvgId: string; name: string }[],
    options: EpgParseOptions = {},
  ) {
    this.aliasToKeys = buildEpgAliasMap(channels);
    this.exactAliasToKeys = buildEpgAliasMap(channels, true);
    this.now = options.now ?? Date.now();
    this.pastMs =
      readPositiveNumber(options.pastHours, DEFAULT_EPG_PAST_HOURS) *
      60 *
      60 *
      1000;
    this.futureMs =
      readPositiveNumber(options.futureHours, DEFAULT_EPG_FUTURE_HOURS) *
      60 *
      60 *
      1000;
    this.maxProgramsPerChannel = Math.floor(
      readPositiveNumber(
        options.maxProgramsPerChannel,
        DEFAULT_EPG_PROGRAMS_PER_CHANNEL,
      ),
    );

    for (const channel of channels) {
      for (const key of getChannelResultKeys(channel)) {
        mergeKeySet(this.epgChannelToKeys, key, new Set([key]));
      }
    }
  }

  push(content: string) {
    if (!content) return;
    this.buffer += content;
    this.consumeBlocks();
  }

  finish() {
    this.consumeBlocks();
    this.buffer = '';
    return this.result;
  }

  private consumeBlocks() {
    while (this.buffer) {
      const startMatch = /<(channel|programme)\b/i.exec(this.buffer);
      if (!startMatch || startMatch.index === undefined) {
        this.buffer = this.buffer.slice(-64);
        return;
      }

      if (startMatch.index > 0) {
        this.buffer = this.buffer.slice(startMatch.index);
      }

      const blockType = startMatch[1].toLowerCase() as 'channel' | 'programme';
      const closeMatch = new RegExp(`</${blockType}\\s*>`, 'i').exec(
        this.buffer,
      );
      if (!closeMatch || closeMatch.index === undefined) {
        this.trimOversizedBlock();
        return;
      }

      const blockEnd = closeMatch.index + closeMatch[0].length;
      const block = this.buffer.slice(0, blockEnd);
      this.buffer = this.buffer.slice(blockEnd);

      if (blockType === 'channel') {
        this.consumeChannel(block);
      } else {
        this.consumeProgramme(block);
      }
    }
  }

  private trimOversizedBlock() {
    if (this.buffer.length <= MAX_EPG_XML_BLOCK_CHARS) return;
    const nextStart = /<(channel|programme)\b/i.exec(this.buffer.slice(1));
    this.buffer = nextStart
      ? this.buffer.slice((nextStart.index || 0) + 1)
      : this.buffer.slice(-64);
  }

  private consumeChannel(block: string) {
    const openTag = block.match(/^<channel\s+([^>]*)>/i);
    if (!openTag) return;

    const epgChannelId = getXmlAttr(openTag[1], 'id');
    if (!epgChannelId) return;

    const aliases = [epgChannelId];
    const displayNameRegex =
      /<display-name(?:\s+[^>]*)?>([\s\S]*?)<\/display-name>/gi;
    let displayNameMatch: RegExpExecArray | null;
    while ((displayNameMatch = displayNameRegex.exec(block))) {
      const displayName = stripXmlText(displayNameMatch[1]);
      aliases.push(displayName);
    }

    // 精确 ID 优先，其次精确名称；有精确命中时不合并模糊别名。
    const exactKeys = aliases
      .map((alias) => this.exactAliasToKeys.get(alias))
      .find((keys) => keys?.size);
    const matchedKeys =
      exactKeys ??
      new Set(
        aliases.flatMap((alias) => [...matchEpgKeys(this.aliasToKeys, alias)]),
      );
    if (matchedKeys.size > 0) {
      this.epgChannelToKeys.set(epgChannelId, matchedKeys);
    }
  }

  private consumeProgramme(block: string) {
    const openTag = block.match(/^<programme\s+([^>]*)>/i);
    if (!openTag) return;

    const attrs = openTag[1];
    const epgChannelId = getXmlAttr(attrs, 'channel');
    const start = getXmlAttr(attrs, 'start');
    const end = getXmlAttr(attrs, 'stop');
    if (
      !epgChannelId ||
      !start ||
      !end ||
      !isEpgProgramInWindow(start, end, this.now, this.pastMs, this.futureMs)
    ) {
      return;
    }

    const keys =
      this.epgChannelToKeys.get(epgChannelId) ||
      this.exactAliasToKeys.get(epgChannelId) ||
      matchEpgKeys(this.aliasToKeys, epgChannelId);
    if (!keys || keys.size === 0) return;

    const titleMatch = block.match(/<title(?:\s+[^>]*)?>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripXmlText(titleMatch[1]) : '';
    if (!title) return;

    const program = { start, end, title };
    for (const key of keys) {
      const programs = this.result[key] || [];
      if (programs.length >= this.maxProgramsPerChannel) continue;
      programs.push(program);
      this.result[key] = programs;
    }
  }
}

function isEpgProgramInWindow(
  start: string,
  end: string,
  now: number,
  pastMs: number,
  futureMs: number,
) {
  const startMs = parseEpgTimestamp(start);
  const endMs = parseEpgTimestamp(end);
  if (startMs === null || endMs === null) {
    return true;
  }
  return endMs >= now - pastMs && startMs <= now + futureMs;
}

function parseEpgTimestamp(value: string): number | null {
  const trimmed = value.trim();
  const xmlTvMatch = trimmed.match(
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2})|\s*Z)?$/,
  );
  if (xmlTvMatch) {
    const [
      ,
      year,
      month,
      day,
      hour,
      minute,
      second,
      sign,
      zoneHour,
      zoneMinute,
    ] = xmlTvMatch;
    const utc = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );
    if (!sign) {
      return utc;
    }
    const offsetMs = (Number(zoneHour) * 60 + Number(zoneMinute)) * 60 * 1000;
    return sign === '+' ? utc - offsetMs : utc + offsetMs;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function readPositiveNumber(value: number | undefined, fallback: number) {
  return Number.isFinite(value) && value !== undefined && value > 0
    ? value
    : fallback;
}

function buildEpgAliasMap(
  channels: { tvgId: string; name: string }[],
  exact = false,
) {
  const aliasToKeys = new Map<string, Set<string>>();
  for (const channel of channels) {
    const keys = getChannelResultKeys(channel);
    for (const value of [channel.tvgId, channel.name]) {
      for (const alias of exact ? [value.trim()] : createEpgAliases(value)) {
        mergeKeySet(aliasToKeys, alias, keys);
      }
    }
  }
  return aliasToKeys;
}

function getChannelResultKeys(channel: { tvgId: string; name: string }) {
  return new Set([channel.tvgId, channel.name].filter(Boolean));
}

function matchEpgKeys(aliasToKeys: Map<string, Set<string>>, value: string) {
  const matchedKeys = new Set<string>();
  for (const alias of createEpgAliases(value)) {
    const keys = aliasToKeys.get(alias);
    if (!keys) {
      continue;
    }
    for (const key of keys) {
      matchedKeys.add(key);
    }
  }
  return matchedKeys;
}

function createEpgAliases(value: string) {
  const values = new Set<string>();
  const raw = value.trim();
  if (!raw) {
    return values;
  }

  values.add(raw);
  values.add(raw.replace(/[\[(（【].*?[\])）】]/g, ''));
  values.add(raw.split('@')[0]);
  values.add(raw.split('.')[0]);
  values.add(raw.replace(/\.(cn|com|tv).*$/i, ''));

  const normalizedValues = new Set<string>();
  for (const item of values) {
    const normalized = normalizeLiveChannelName(item);
    if (normalized) {
      normalizedValues.add(normalized);
    }
  }
  return normalizedValues;
}

function mergeKeySet(
  target: Map<string, Set<string>>,
  key: string,
  values: Set<string>,
) {
  if (!key) {
    return;
  }
  const current = target.get(key) || new Set<string>();
  for (const value of values) {
    current.add(value);
  }
  target.set(key, current);
}

function getXmlAttr(attrs: string, name: string) {
  const match = attrs.match(new RegExp(`${name}=(['"])(.*?)\\1`, 'i'));
  return match ? stripXmlText(match[2]) : '';
}

function stripXmlText(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

/**
 * 解析M3U文件内容，提取频道信息
 * @param m3uContent M3U文件的内容字符串
 * @returns 频道信息数组
 */
export function parseLivePlaylist(
  sourceKey: string,
  content: string,
): {
  tvgUrl: string;
  channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[];
} {
  const normalizedContent = content.replace(/^\uFEFF/, '');
  if (
    /^\s*#EXTM3U/im.test(normalizedContent) ||
    /^\s*#EXTINF:/im.test(normalizedContent)
  ) {
    return parseM3U(sourceKey, normalizedContent);
  }

  return parseTextIptv(sourceKey, normalizedContent);
}

function parseM3U(
  sourceKey: string,
  m3uContent: string,
): {
  tvgUrl: string;
  channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[];
} {
  const channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[] = [];

  const lines = m3uContent
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let tvgUrl = '';
  let channelIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 检查是否是 #EXTM3U 行，提取 tvg-url
    if (line.startsWith('#EXTM3U')) {
      // 支持两种格式：x-tvg-url 和 url-tvg
      const tvgUrlMatch = line.match(/(?:x-tvg-url|url-tvg)="([^"]*)"/);
      tvgUrl = tvgUrlMatch ? tvgUrlMatch[1].split(',')[0].trim() : '';
      continue;
    }

    // 检查是否是 #EXTINF 行
    if (line.startsWith('#EXTINF:')) {
      // 提取 tvg-id
      const tvgIdMatch = line.match(/tvg-id="([^"]*)"/);
      const tvgId = tvgIdMatch ? tvgIdMatch[1] : '';

      // 提取 tvg-name
      const tvgNameMatch = line.match(/tvg-name="([^"]*)"/);
      const tvgName = tvgNameMatch ? tvgNameMatch[1] : '';

      // 提取 tvg-logo
      const tvgLogoMatch = line.match(/tvg-logo="([^"]*)"/);
      const logo = normalizeLiveLogoUrl(tvgLogoMatch?.[1] ?? '');

      // 提取 group-title
      const groupTitleMatch = line.match(/group-title="([^"]*)"/);
      const group = groupTitleMatch ? groupTitleMatch[1] : '无分组';

      // 提取标题（#EXTINF 行最后的逗号后面的内容）
      const titleMatch = line.match(/,([^,]*)$/);
      const title = titleMatch ? titleMatch[1].trim() : '';

      // 优先使用 tvg-name，如果没有则使用标题
      const name = title || tvgName || '';

      // 检查下一行是否是URL
      if (i + 1 < lines.length && !lines[i + 1].startsWith('#')) {
        const url = lines[i + 1];

        // 只有当有名称和URL时才添加到结果中
        if (name && url) {
          channels.push({
            id: `${sourceKey}-${channelIndex}`,
            tvgId,
            name,
            logo,
            group,
            url,
          });
          channelIndex++;
        }

        // 跳过下一行，因为已经处理了
        i++;
      }
    }
  }

  return { tvgUrl, channels };
}

function parseTextIptv(
  sourceKey: string,
  content: string,
): {
  tvgUrl: string;
  channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[];
} {
  const channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[] = [];
  const lines = content
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  let group = '未分组';
  let channelIndex = 0;

  for (const line of lines) {
    const separatorIndex = line.indexOf(',');
    if (separatorIndex === -1) {
      continue;
    }

    const name = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();

    if (!name || !value) {
      continue;
    }

    if (value.toLowerCase() === '#genre#') {
      group = name;
      continue;
    }

    channels.push({
      id: `${sourceKey}-${channelIndex}`,
      tvgId: name,
      name,
      logo: '',
      group,
      url: value,
    });
    channelIndex++;
  }

  return { tvgUrl: '', channels };
}
