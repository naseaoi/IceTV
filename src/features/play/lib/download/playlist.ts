import { filterM3U8AdsForSource } from '@/features/play/lib/ad-segment-detector';
import { DisplayableError } from '@/lib/user-facing-error';

export interface Asset {
  url: string;
  key?: { url: string; iv: Uint8Array<ArrayBuffer> };
}
export interface Segment extends Asset {
  init?: Asset;
}

const invalid = '视频清单无效';
const unsupported = '该视频加密方式不支持下载';

export function mediaUrl(uri: string, base?: string): string {
  if (!uri) throw new DisplayableError(invalid);
  let url: URL;
  try {
    url = new URL(uri, base);
  } catch {
    throw new DisplayableError(invalid);
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new DisplayableError(invalid);
  return url.href;
}

function attributes(line: string) {
  const attrs = new Map<string, string>();
  for (const match of line.matchAll(/[:,]\s*([\w-]+)=(?:"([^"]*)"|([^,]*))/g)) {
    attrs.set(match[1], match[2] ?? match[3].trim());
  }
  return attrs;
}

function lines(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function highestVariant(text: string, base: string): string | undefined {
  if (!text.trimStart().startsWith('#EXTM3U'))
    throw new DisplayableError(invalid);
  const entries = lines(text);
  let best = -1;
  let uri: string | undefined;
  entries.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
    const bandwidth = Number(attributes(line).get('BANDWIDTH') ?? 0);
    if (bandwidth > best) {
      best = bandwidth;
      uri = entries[i + 1];
    }
  });
  if (best < 0) return;
  if (!uri || uri.startsWith('#')) throw new DisplayableError(invalid);
  return mediaUrl(uri, base);
}

function makeIv(hex: string) {
  if (!/^[\da-f]{1,32}$/i.test(hex)) throw new DisplayableError(unsupported);
  return Uint8Array.from(hex.padStart(32, '0').match(/../g)!, (pair) =>
    parseInt(pair, 16),
  );
}

export function parseMedia(
  text: string,
  base: string,
  sourceKey: string,
  filter: boolean,
): Segment[] {
  const filtered = filter
    ? filterM3U8AdsForSource(text, base, sourceKey)
    : text;
  const original = lines(text).filter((line) => !line.startsWith('#'));
  const sequence = BigInt(
    /^#EXT-X-MEDIA-SEQUENCE:\s*(\d+)/m.exec(text)?.[1] ?? 0,
  );
  let index = 0;
  let keyUrl: string | undefined;
  let iv: Uint8Array<ArrayBuffer> | undefined;
  let init: Asset | undefined;
  const segments: Segment[] = [];
  for (const line of lines(filtered)) {
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = attributes(line);
      const method = attrs.get('METHOD');
      if (method === 'NONE') {
        keyUrl = undefined;
        continue;
      }
      if (
        method !== 'AES-128' ||
        (attrs.get('KEYFORMAT') ?? 'identity') !== 'identity'
      )
        throw new DisplayableError(unsupported);
      keyUrl = mediaUrl(attrs.get('URI') ?? '', base);
      const explicit = attrs.get('IV');
      iv = explicit ? makeIv(explicit.replace(/^0x/i, '')) : undefined;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = attributes(line);
      if (attrs.has('BYTERANGE'))
        throw new DisplayableError('暂不支持下载字节范围分片');
      if (keyUrl && !iv) throw new DisplayableError(unsupported);
      init = {
        url: mediaUrl(attrs.get('URI') ?? '', base),
        key: keyUrl && iv ? { url: keyUrl, iv } : undefined,
      };
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      throw new DisplayableError('暂不支持下载字节范围分片');
    } else if (!line.startsWith('#')) {
      // 去广告可能移除中间片段，隐式 IV 仍取原清单中的序号。
      index = original.indexOf(line, index);
      if (index < 0) throw new DisplayableError(invalid);
      const key = keyUrl
        ? {
            url: keyUrl,
            iv: iv ?? makeIv((sequence + BigInt(index)).toString(16)),
          }
        : undefined;
      segments.push({ url: mediaUrl(line, base), key, init });
      index++;
    }
  }
  if (!segments.length) throw new DisplayableError(invalid);
  return segments;
}
