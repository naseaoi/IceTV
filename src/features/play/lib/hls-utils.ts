import { filterM3U8AdsForSource } from '@/features/play/lib/ad-segment-detector';
import {
  type FragmentMemoryEntry,
  createFragmentEntryFromResponse,
  isCacheableFragmentUrl,
} from '@/features/play/lib/fragmentMemoryCache';
import { isSourceServerUnavailable } from '@/features/play/lib/relayFailureMemory';
import { throwIfPlaybackCancelled } from '@/features/play/lib/sharedPlaybackTask';
import { fetchSourceProbe } from '@/features/play/lib/sourceProbeRequest';
import {
  isSourceProbeNetworkError,
  readSourceProbeBody,
  SourceProbeDeferredError,
  SourceProbeNetworkError,
  SourceProbeRelayCooldownError,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  computeProbeLoadSpeed,
  HLS_PROBE_SPEED_MIN_BYTES,
  isInvalidMediaContentType,
  mapDimensionsToQuality,
} from '@/features/play/lib/vodProbeMetrics';
import { buildVodProxyUrl } from '@/features/play/lib/vodProxyUrl';
import { resolveVodQualityPolicy } from '@/features/play/lib/vodQualityPolicy';
import { createTimedAbortController } from '@/lib/downstream-sources/shared';
import {
  readBlockAdEnabled,
  readSourcePreferredQualityPreference,
} from '@/lib/local-preferences';
import {
  type SourcePlaybackRoute,
  clearSourceProxyOverride,
  rememberSourceServerProxy,
} from '@/lib/proxy-modes';
import { reportSourceRouteStat } from '@/lib/source-route-stats.client';

type VideoProbeResult = {
  quality: string;
  loadSpeed: string;
  pingTime: number;
};

export type ProbeSegmentSample = {
  url: string;
  entry: FragmentMemoryEntry;
};

type MasterVariant = {
  url: string;
  width: number;
  height: number;
  bandwidth: number;
};

type PartialProbeResult = {
  quality: string;
  pingTime: number;
};

type VideoDimensions = {
  width: number;
  height: number;
};

type SegmentProbeResult = {
  loadSpeed: string;
  firstByteAt: number;
  dimensions: VideoDimensions | null;
  videoCodec: TsVideoCodec | null;
  sample: FragmentMemoryEntry | null;
};

class ProbeError extends Error {
  partial?: PartialProbeResult;

  constructor(message: string, partial?: PartialProbeResult, cause?: unknown) {
    super(message, { cause });
    this.name = 'ProbeError';
    this.partial = partial;
  }
}

async function loadProbePlaylist(
  url: string,
  timeoutMs = 8000,
  signal?: AbortSignal,
) {
  throwIfPlaybackCancelled(signal);
  const abortState = createTimedAbortController(signal, timeoutMs);
  try {
    const response = await fetchSourceProbe(url, {
      cache: 'no-store',
      signal: abortState.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceProbeNetworkError(
        `Failed to load playlist: ${response.status}`,
      );
    }
    const content = await readSourceProbeBody(() => response.text());
    if (!content.includes('#EXTM3U')) {
      throw new SourceProbeNetworkError('Invalid m3u8 playlist');
    }
    return {
      content,
      url: response.url || new URL(url, window.location.href).href,
    };
  } catch (error) {
    throwIfPlaybackCancelled(signal);
    if ((error as Error)?.name === 'AbortError' && abortState.signal.aborted)
      throw new SourceProbeNetworkError('Timeout loading playlist');
    throw error;
  } finally {
    abortState.cleanup();
  }
}

// 只回答清单能否确认可用：检测暂缓与源站失败都返回 false，调用方无需区分原因
export async function checkM3u8PlaylistAvailable(
  playlistUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const { content } = await loadProbePlaylist(playlistUrl, timeoutMs, signal);
    return content.includes('#EXTM3U');
  } catch {
    return false;
  }
}

function getNonCommentLines(content: string): string[] {
  return content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function parseMasterVariants(
  content: string,
  baseUrl: string,
): MasterVariant[] {
  const lines = content.split('\n');
  const variants: MasterVariant[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const nextLine = lines[i + 1]?.trim() || '';
    if (!nextLine || nextLine.startsWith('#')) continue;

    const resolutionMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
    const width = resolutionMatch ? Number.parseInt(resolutionMatch[1], 10) : 0;
    const height = resolutionMatch
      ? Number.parseInt(resolutionMatch[2], 10)
      : 0;
    const bandwidthMatch = line.match(/[,:]BANDWIDTH=(\d+)/i);
    const bandwidth = bandwidthMatch
      ? Number.parseInt(bandwidthMatch[1], 10)
      : 0;
    variants.push({
      url: new URL(nextLine, baseUrl).href,
      width,
      height,
      bandwidth,
    });
  }

  return variants;
}

function compareVariantQualityDesc(a: MasterVariant, b: MasterVariant): number {
  const areaDiff = b.width * b.height - a.width * a.height;
  if (areaDiff !== 0) return areaDiff;
  const edgeDiff = Math.max(b.width, b.height) - Math.max(a.width, a.height);
  if (edgeDiff !== 0) return edgeDiff;
  return b.bandwidth - a.bandwidth;
}

function resolveProbeTargetHeight(sourceKey: string): number | null {
  const policy = resolveVodQualityPolicy(sourceKey);
  const preference = sourceKey
    ? readSourcePreferredQualityPreference(sourceKey)
    : { mode: 'default' as const };
  if (preference.mode === 'manual') {
    return preference.height;
  }
  if (preference.mode === 'default') {
    return (
      policy.defaultHeight ??
      policy.autoStartHeight ??
      policy.autoMaxHeight ??
      null
    );
  }
  return policy.autoStartHeight ?? policy.autoMaxHeight ?? null;
}

function selectTargetVariant(
  variants: MasterVariant[],
  targetHeight: number | null,
): MasterVariant {
  if (targetHeight !== null && targetHeight > 0) {
    const sizedVariants = variants.filter((v) => v.height > 0);
    if (sizedVariants.length > 0) {
      const withinTarget = sizedVariants.filter(
        (v) => v.height <= targetHeight,
      );
      if (withinTarget.length > 0) {
        return [...withinTarget].sort(
          (a, b) =>
            b.height - a.height ||
            b.width - a.width ||
            b.bandwidth - a.bandwidth,
        )[0];
      }
      return [...sizedVariants].sort(
        (a, b) =>
          a.height - b.height || a.width - b.width || b.bandwidth - a.bandwidth,
      )[0];
    }
  }
  return [...variants].sort(compareVariantQualityDesc)[0];
}

function pickProbeVariant(variants: MasterVariant[], sourceKey: string) {
  if (!variants.length) return null;

  // 判定 master 声明的 RESOLUTION 是否可信。
  // 源站常见的虚标情形：
  // 1) 混合声明：部分 variant 有 RESOLUTION，部分没有 —— 缺失者可能才是真实高清轨；
  // 2) 统一虚标：所有 variant 的 RESOLUTION 完全相同，但 BANDWIDTH 差距 >2x，
  //    正常情况下带宽翻倍通常伴随分辨率提升，同分辨率带宽剧变多为占位元数据。
  // 命中任一情形时视为不可信，后续 quality 直接标"未知"，避免误导用户。
  const hasMissingResolution = variants.some(
    (v) => v.width <= 0 || v.height <= 0,
  );
  let suspiciousBandwidth = false;
  if (!hasMissingResolution && variants.length >= 2) {
    const allSameResolution = variants.every(
      (v) => v.width === variants[0].width && v.height === variants[0].height,
    );
    const bandwidths = variants.map((v) => v.bandwidth).filter((bw) => bw > 0);
    if (allSameResolution && bandwidths.length >= 2) {
      const maxBw = Math.max(...bandwidths);
      const minBw = Math.min(...bandwidths);
      if (minBw > 0 && maxBw / minBw > 2) {
        suspiciousBandwidth = true;
      }
    }
  }
  const resolutionTrusted = !hasMissingResolution && !suspiciousBandwidth;
  const targetHeight = resolveProbeTargetHeight(sourceKey);
  const selectedVariant = selectTargetVariant(variants, targetHeight);

  return {
    variant: selectedVariant,
    resolutionTrusted,
  };
}

/**
 * 从 master playlist 抽出所有 variant 的 CODECS 声明。
 * 格式：#EXT-X-STREAM-INF:...,CODECS="avc1.64001f,mp4a.40.2",...
 */
function extractMasterCodecs(playlistContent: string): string[] {
  return Array.from(
    playlistContent.matchAll(/#EXT-X-STREAM-INF:[^\n]*CODECS="([^"]+)"/gi),
  ).map((m) => m[1]);
}

/**
 * 基于浏览器 MediaSource.isTypeSupported 判定 master playlist 里的 codec 是否可解码。
 * 命中任何一个可播放的 variant 即算通过；全部不支持才抛错。
 * 说明：
 * - 仅对声明了 CODECS 的 master 生效。media playlist（单档 TS）通常不带 codec，留空放行，
 *   让后续真实起播再暴露问题，避免把大量源误判为不可播放。
 * - 服务端渲染或老浏览器无 MediaSource 时直接跳过，不影响探测流程。
 */
function ensureCodecsPlayable(playlistContent: string): void {
  if (typeof window === 'undefined' || typeof MediaSource === 'undefined') {
    return;
  }

  const codecsList = extractMasterCodecs(playlistContent);
  if (codecsList.length === 0) return;

  const anyPlayable = codecsList.some((codecs) => {
    try {
      return (
        MediaSource.isTypeSupported(`video/mp4; codecs="${codecs}"`) ||
        MediaSource.isTypeSupported(`video/mp2t; codecs="${codecs}"`)
      );
    } catch {
      return false;
    }
  });

  if (!anyPlayable) {
    throw new Error(`Unsupported codec: ${codecsList.join(' | ')}`);
  }
}

type TsVideoCodec = 'avc' | 'hevc';

/** 从 TS 首片的 PAT / PMT 读取首个视频流类型；加密或非 TS 分片返回 null。 */
export function detectTsVideoCodec(sample: Uint8Array): TsVideoCodec | null {
  let pmtPid = -1;
  for (let offset = 0; offset + 188 <= sample.byteLength; offset += 188) {
    if (sample[offset] !== 0x47) continue;
    const pid = ((sample[offset + 1] & 0x1f) << 8) | sample[offset + 2];
    const payloadStart = (sample[offset + 1] & 0x40) !== 0;
    if (!payloadStart || (pid !== 0 && pid !== pmtPid)) continue;
    const adaptationControl = (sample[offset + 3] >> 4) & 0x03;
    if (adaptationControl === 0 || adaptationControl === 2) continue;
    const packetEnd = offset + 188;
    let pos = offset + 4;
    if (adaptationControl === 3) pos += 1 + sample[pos];
    if (pos >= packetEnd) continue;
    pos += 1 + sample[pos];
    if (pos + 12 > packetEnd) continue;
    const sectionLength = ((sample[pos + 1] & 0x0f) << 8) | sample[pos + 2];
    // 段长含末尾 4 字节 CRC；只解析落在本包内的部分。
    const sectionEnd = Math.min(packetEnd, pos + 3 + sectionLength - 4);
    if (pid === 0) {
      if (sample[pos] !== 0x00) continue;
      for (let entry = pos + 8; entry + 4 <= sectionEnd; entry += 4) {
        const programNumber = (sample[entry] << 8) | sample[entry + 1];
        if (programNumber === 0) continue;
        pmtPid = ((sample[entry + 2] & 0x1f) << 8) | sample[entry + 3];
        break;
      }
      continue;
    }
    if (sample[pos] !== 0x02) continue;
    const programInfoLength =
      ((sample[pos + 10] & 0x0f) << 8) | sample[pos + 11];
    for (
      let entry = pos + 12 + programInfoLength;
      entry + 5 <= sectionEnd;
      entry += 5 + (((sample[entry + 3] & 0x0f) << 8) | sample[entry + 4])
    ) {
      if (sample[entry] === 0x1b) return 'avc';
      if (sample[entry] === 0x24) return 'hevc';
    }
    return null;
  }
  return null;
}

// HEVC Main 3.1 是最低常见档；连它都不支持的设备无法播放任何 HEVC 分片。
const HEVC_BASELINE_TYPE = 'video/mp4; codecs="hvc1.1.6.L93.B0"';

function canDecodeHevc(): boolean {
  if (typeof window === 'undefined') return true;
  const mediaSource =
    window.MediaSource ??
    (window as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
  // 无 MSE 时由浏览器原生播放 HLS，是否支持交给播放器判断。
  if (typeof mediaSource?.isTypeSupported !== 'function') return true;
  try {
    return mediaSource.isTypeSupported(HEVC_BASELINE_TYPE);
  } catch {
    return true;
  }
}

function getFirstSegmentUrl(content: string, baseUrl: string): string | null {
  const uri = getNonCommentLines(content)[0];
  return uri ? new URL(uri, baseUrl).href : null;
}

function getFirstAes128KeyUrl(content: string, baseUrl: string): string | null {
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!/^#EXT-X-KEY:/i.test(line)) continue;
    const methodMatch = line.match(/[:,]\s*METHOD=([^,\s]+)/i);
    if (methodMatch?.[1]?.toUpperCase() !== 'AES-128') continue;
    const uriMatch = line.match(/[:,]\s*URI="([^"]+)"/i);
    const rawUri = uriMatch?.[1]?.trim();
    if (!rawUri) continue;
    try {
      return new URL(rawUri, baseUrl).href;
    } catch {
      return null;
    }
  }
  return null;
}

const KEY_PROBE_TIMEOUT_MS = 8_000;
const KEY_PROBE_MAX_BYTES = 256;

async function probeKeyReachability(
  keyUrl: string,
  signal?: AbortSignal,
): Promise<void> {
  throwIfPlaybackCancelled(signal);
  const abortState = createTimedAbortController(signal, KEY_PROBE_TIMEOUT_MS);
  try {
    const response = await fetchSourceProbe(keyUrl, {
      cache: 'no-store',
      signal: abortState.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeNetworkError(
        `Failed to load key: ${response.status}`,
      );
    }
    if (isInvalidMediaContentType(response.headers?.get('content-type'))) {
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeNetworkError('Invalid key content type');
    }
    const reader = response.body?.getReader();
    let bytes = 0;
    if (reader) {
      let reachedLimit = false;
      while (bytes < KEY_PROBE_MAX_BYTES) {
        const { done, value } = await readSourceProbeBody(() => reader.read());
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        bytes += value.byteLength;
        if (bytes >= KEY_PROBE_MAX_BYTES) {
          reachedLimit = true;
          break;
        }
      }
      if (reachedLimit) {
        try {
          await reader.cancel();
        } catch {
          /* 忽略 */
        }
      }
    } else if (typeof response.arrayBuffer === 'function') {
      const buffer = await readSourceProbeBody(() => response.arrayBuffer());
      bytes = buffer.byteLength;
    } else if (typeof response.text === 'function') {
      const text = await readSourceProbeBody(() => response.text());
      bytes = text.length;
    } else {
      // 响应体未提供读取接口时至少确认了 2xx 可达
      bytes = 1;
    }
    if (bytes === 0) {
      throw new SourceProbeNetworkError('Empty key response');
    }
  } catch (error) {
    throwIfPlaybackCancelled(signal);
    if ((error as Error)?.name === 'AbortError' && abortState.signal.aborted) {
      throw new SourceProbeNetworkError('Timeout loading key');
    }
    throw error;
  } finally {
    abortState.cleanup();
  }
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function collectTsPayload(sample: Uint8Array): Uint8Array {
  const packets: Uint8Array[] = [];
  let total = 0;
  for (let offset = 0; offset + 188 <= sample.byteLength; offset += 188) {
    if (sample[offset] !== 0x47) continue;
    const adaptationControl = (sample[offset + 3] >> 4) & 0x03;
    if (adaptationControl === 0 || adaptationControl === 2) continue;

    let payloadOffset = offset + 4;
    if (adaptationControl === 3) {
      payloadOffset += 1 + sample[offset + 4];
    }
    if (payloadOffset >= offset + 188) continue;

    const payload = sample.subarray(payloadOffset, offset + 188);
    packets.push(payload);
    total += payload.byteLength;
  }
  return concatChunks(packets, total);
}

function findAnnexBNalUnits(bytes: Uint8Array): Uint8Array[] {
  const starts: Array<{ pos: number; len: number }> = [];
  for (let i = 0; i < bytes.byteLength - 4; i += 1) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      starts.push({ pos: i, len: 3 });
      i += 2;
      continue;
    }
    if (
      bytes[i] === 0 &&
      bytes[i + 1] === 0 &&
      bytes[i + 2] === 0 &&
      bytes[i + 3] === 1
    ) {
      starts.push({ pos: i, len: 4 });
      i += 3;
    }
  }

  const units: Uint8Array[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i].pos + starts[i].len;
    const end = starts[i + 1]?.pos ?? bytes.byteLength;
    if (end > start) {
      units.push(bytes.subarray(start, end));
    }
  }
  return units;
}

function nalToRbsp(nal: Uint8Array): Uint8Array {
  const bytes: number[] = [];
  for (let i = 1; i < nal.byteLength; i += 1) {
    if (
      i + 2 < nal.byteLength &&
      nal[i] === 0 &&
      nal[i + 1] === 0 &&
      nal[i + 2] === 3
    ) {
      bytes.push(0, 0);
      i += 2;
      continue;
    }
    bytes.push(nal[i]);
  }
  return Uint8Array.from(bytes);
}

class BitReader {
  private bitOffset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  readBit(): number {
    const byte = this.bytes[this.bitOffset >> 3] || 0;
    const value = (byte >> (7 - (this.bitOffset & 7))) & 1;
    this.bitOffset += 1;
    return value;
  }

  readBits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      value = (value << 1) | this.readBit();
    }
    return value;
  }

  readUE(): number {
    let zeros = 0;
    while (this.bitOffset < this.bytes.byteLength * 8 && this.readBit() === 0) {
      zeros += 1;
    }
    return (1 << zeros) - 1 + this.readBits(zeros);
  }

  readSE(): number {
    const value = this.readUE();
    return value & 1 ? (value + 1) >> 1 : -(value >> 1);
  }
}

function skipScalingList(reader: BitReader, size: number): void {
  let lastScale = 8;
  let nextScale = 8;
  for (let i = 0; i < size; i += 1) {
    if (nextScale !== 0) {
      const deltaScale = reader.readSE();
      nextScale = (lastScale + deltaScale + 256) % 256;
    }
    lastScale = nextScale === 0 ? lastScale : nextScale;
  }
}

function parseSpsDimensions(nal: Uint8Array): VideoDimensions | null {
  try {
    const reader = new BitReader(nalToRbsp(nal));
    const profileIdc = reader.readBits(8);
    reader.readBits(8);
    reader.readBits(8);
    reader.readUE();

    let chromaFormatIdc = 1;
    if (
      [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(
        profileIdc,
      )
    ) {
      chromaFormatIdc = reader.readUE();
      if (chromaFormatIdc === 3) reader.readBit();
      reader.readUE();
      reader.readUE();
      reader.readBit();
      if (reader.readBit()) {
        const count = chromaFormatIdc !== 3 ? 8 : 12;
        for (let i = 0; i < count; i += 1) {
          if (reader.readBit()) {
            skipScalingList(reader, i < 6 ? 16 : 64);
          }
        }
      }
    }

    reader.readUE();
    const picOrderCntType = reader.readUE();
    if (picOrderCntType === 0) {
      reader.readUE();
    } else if (picOrderCntType === 1) {
      reader.readBit();
      reader.readSE();
      reader.readSE();
      const cycleCount = reader.readUE();
      for (let i = 0; i < cycleCount; i += 1) {
        reader.readSE();
      }
    }

    reader.readUE();
    reader.readBit();
    const picWidthInMbsMinus1 = reader.readUE();
    const picHeightInMapUnitsMinus1 = reader.readUE();
    const frameMbsOnlyFlag = reader.readBit();
    if (!frameMbsOnlyFlag) reader.readBit();
    reader.readBit();

    let cropLeft = 0;
    let cropRight = 0;
    let cropTop = 0;
    let cropBottom = 0;
    if (reader.readBit()) {
      cropLeft = reader.readUE();
      cropRight = reader.readUE();
      cropTop = reader.readUE();
      cropBottom = reader.readUE();
    }

    let cropUnitX = 1;
    let cropUnitY = 2 - frameMbsOnlyFlag;
    if (chromaFormatIdc === 1) {
      cropUnitX = 2;
      cropUnitY = 2 * (2 - frameMbsOnlyFlag);
    } else if (chromaFormatIdc === 2) {
      cropUnitX = 2;
      cropUnitY = 2 - frameMbsOnlyFlag;
    }

    return {
      width:
        (picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX,
      height:
        (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16 -
        (cropTop + cropBottom) * cropUnitY,
    };
  } catch {
    return null;
  }
}

function detectSegmentDimensions(sample: Uint8Array): VideoDimensions | null {
  const payload = collectTsPayload(sample);
  const units = findAnnexBNalUnits(payload);
  for (const unit of units) {
    if (((unit[0] || 0) & 0x1f) !== 7) continue;
    const dimensions = parseSpsDimensions(unit);
    if (dimensions?.width && dimensions.height) {
      return dimensions;
    }
  }
  return null;
}

/** 带宽测量目标样本量（字节）。达到后提前中断，避免长尾拖慢测速。 */
const BANDWIDTH_SAMPLE_TARGET_BYTES = 512 * 1024;
/** 带宽测量请求的 Range 上限（字节）。1MB 够大，单次 TS 切片通常也不会超过。 */
const BANDWIDTH_SAMPLE_MAX_BYTES = 1024 * 1024;
/** 带宽测量整体超时（毫秒），超时视为失败。 */
const BANDWIDTH_PROBE_TIMEOUT_MS = 12_000;
const PROBE_SAMPLE_REGISTRY_LIMIT = 4;
const PROBE_SAMPLE_TTL_MS = 60_000;

// 以测速结果对象为键暂存首分片样本，调用方拿到结果后立即取走；上限与过期兜底未被取走的样本占用内存
const probeSegmentSamples = new Map<
  object,
  { sample: ProbeSegmentSample; storedAt: number }
>();

function rememberProbeSegmentSample(
  result: object,
  sample: ProbeSegmentSample,
): void {
  const now = Date.now();
  probeSegmentSamples.forEach((record, key) => {
    if (now - record.storedAt >= PROBE_SAMPLE_TTL_MS) {
      probeSegmentSamples.delete(key);
    }
  });
  probeSegmentSamples.set(result, { sample, storedAt: now });
  while (probeSegmentSamples.size > PROBE_SAMPLE_REGISTRY_LIMIT) {
    const oldestKey = probeSegmentSamples.keys().next().value;
    if (!oldestKey) break;
    probeSegmentSamples.delete(oldestKey);
  }
}

/** 取走测速时读到的首分片样本（仅单码率清单且样本可复用时存在），取后即删除。 */
export function takeProbeSegmentSample(
  result: unknown,
): ProbeSegmentSample | null {
  if (!result || typeof result !== 'object') return null;
  const record = probeSegmentSamples.get(result);
  if (!record) return null;
  probeSegmentSamples.delete(result);
  return Date.now() - record.storedAt < PROBE_SAMPLE_TTL_MS
    ? record.sample
    : null;
}

/**
 * 下载首个 segment 样本并基于「首块之后字节 / (取消读取前结束 − 首块到达)」计算带宽。
 * 忽略 TCP/TLS 握手与首块突发，避免把连接开销或缓存首包算进持续速率。
 * 读到的字节与首字节、传输耗时一并返回，供起播时复用。
 */
async function measureSegmentBandwidth(
  segmentUrl: string,
  signal?: AbortSignal,
): Promise<SegmentProbeResult> {
  throwIfPlaybackCancelled(signal);
  const abortState = createTimedAbortController(
    signal,
    BANDWIDTH_PROBE_TIMEOUT_MS,
  );
  try {
    const requestStartedAt = performance.now();
    const response = await fetchSourceProbe(segmentUrl, {
      cache: 'no-store',
      signal: abortState.signal,
      headers: {
        Range: `bytes=0-${BANDWIDTH_SAMPLE_MAX_BYTES - 1}`,
      },
    });
    const responseAt = performance.now();
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeNetworkError(
        `Failed to load first segment: ${response.status}`,
      );
    }
    if (isInvalidMediaContentType(response.headers?.get('content-type'))) {
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeNetworkError('Invalid segment content type');
    }
    const createSample = (
      data: Uint8Array,
      streamEnded: boolean,
      transferEndAt: number,
    ) =>
      createFragmentEntryFromResponse(response, data, {
        streamEnded,
        requestedBytes: BANDWIDTH_SAMPLE_MAX_BYTES,
        ttfbMs: responseAt - requestStartedAt,
        transferMs: transferEndAt - responseAt,
      });

    const reader = response.body?.getReader();
    if (!reader) {
      // 无 ReadableStream 兜底：使用响应头到正文读完的实际耗时
      const buf = await readSourceProbeBody(() => response.arrayBuffer());
      const transferEndAt = performance.now();
      if (buf.byteLength === 0) {
        throw new SourceProbeNetworkError('Empty segment response');
      }
      const sample = new Uint8Array(buf);
      const sampleEntry = createSample(sample, true, transferEndAt);
      const loadSpeed = computeProbeLoadSpeed({
        bytes: buf.byteLength,
        elapsedMs: transferEndAt - responseAt,
        minBytes: HLS_PROBE_SPEED_MIN_BYTES,
      });
      return {
        loadSpeed,
        firstByteAt: responseAt,
        dimensions: detectSegmentDimensions(sample),
        videoCodec: detectTsVideoCodec(sample),
        sample: sampleEntry,
      };
    }

    let bytes = 0;
    let firstChunkBytes = 0;
    let firstChunkAt = 0;
    let streamEnded = false;
    let reachedTarget = false;
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await readSourceProbeBody(() => reader.read());
      if (done) {
        streamEnded = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      if (firstChunkAt === 0) {
        firstChunkAt = performance.now();
        firstChunkBytes = value.byteLength;
      }
      bytes += value.byteLength;
      chunks.push(value);
      if (bytes >= BANDWIDTH_SAMPLE_TARGET_BYTES) {
        reachedTarget = true;
        break;
      }
    }

    // 在 reader.cancel() 之前记录结束时间，避免 cancel 异步耗时污染速度
    const transferEndAt = performance.now();
    if (reachedTarget) {
      try {
        await reader.cancel();
      } catch {
        /* 忽略 */
      }
    }
    if (bytes === 0) {
      throw new SourceProbeNetworkError('Empty segment response');
    }

    const sample = concatChunks(chunks, bytes);
    const sampleEntry = createSample(sample, streamEnded, transferEndAt);
    const dimensions = detectSegmentDimensions(sample);
    const measuredBytes = bytes - firstChunkBytes;
    const elapsedMs = firstChunkAt > 0 ? transferEndAt - firstChunkAt : 0;
    const loadSpeed = computeProbeLoadSpeed({
      bytes: measuredBytes,
      elapsedMs,
      minBytes: HLS_PROBE_SPEED_MIN_BYTES,
    });

    return {
      loadSpeed,
      firstByteAt: firstChunkAt || responseAt,
      dimensions,
      videoCodec: detectTsVideoCodec(sample),
      sample: sampleEntry,
    };
  } catch (err) {
    throwIfPlaybackCancelled(signal);
    if ((err as Error)?.name === 'AbortError') {
      throw new SourceProbeNetworkError('Timeout loading first segment');
    }
    throw err instanceof Error
      ? err
      : new Error(
          (err as { message?: string })?.message || 'Segment probe failed',
        );
  } finally {
    abortState.cleanup();
  }
}

function pickBestPartial(
  primary?: PartialProbeResult,
  fallback?: PartialProbeResult,
): PartialProbeResult | undefined {
  if (!primary) return fallback;
  if (!fallback) return primary;
  if (primary.quality !== '未知') return primary;
  if (fallback.quality !== '未知') return fallback;
  return primary.pingTime > 0 ? primary : fallback;
}

function normalizeProbeError(
  error: unknown,
  partial?: PartialProbeResult,
): ProbeError {
  if (error instanceof ProbeError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new ProbeError(message, partial, error);
}

async function probeWithMode(
  m3u8Url: string,
  route: SourcePlaybackRoute,
  sourceKey: string,
  signal?: AbortSignal,
): Promise<VideoProbeResult> {
  const proxyUrl = buildVodProxyUrl({
    rawUrl: m3u8Url,
    ...route,
    sourceKey,
    playbackRequestMode: 'initial',
  });

  let partial: PartialProbeResult | undefined;
  // 延迟口径：首个清单请求发起 → 首分片响应首字节（含主清单、子清单、重定向与密钥）
  const probeStartedAt = performance.now();

  try {
    const { content: playlistContent, url: playlistUrl } =
      await loadProbePlaylist(proxyUrl, undefined, signal);
    ensureCodecsPlayable(playlistContent);
    const variants = parseMasterVariants(playlistContent, playlistUrl);
    const pickedVariant = pickProbeVariant(variants, sourceKey);
    const declaredQuality =
      pickedVariant && pickedVariant.resolutionTrusted
        ? mapDimensionsToQuality(
            pickedVariant.variant.width,
            pickedVariant.variant.height,
          )
        : '未知';

    let mediaPlaylistContent = playlistContent;
    let mediaPlaylistUrl = playlistUrl;

    if (pickedVariant?.variant.url) {
      const mediaPlaylist = await loadProbePlaylist(
        pickedVariant.variant.url,
        undefined,
        signal,
      );
      mediaPlaylistContent = mediaPlaylist.content;
      mediaPlaylistUrl = mediaPlaylist.url;
    }

    const effectiveMediaPlaylist = readBlockAdEnabled()
      ? filterM3U8AdsForSource(
          mediaPlaylistContent,
          mediaPlaylistUrl,
          sourceKey,
        )
      : mediaPlaylistContent;

    const aes128KeyUrl = getFirstAes128KeyUrl(
      effectiveMediaPlaylist,
      mediaPlaylistUrl,
    );
    if (aes128KeyUrl) {
      await probeKeyReachability(aes128KeyUrl, signal);
      throwIfPlaybackCancelled(signal);
    }

    const firstSegmentUrl = getFirstSegmentUrl(
      effectiveMediaPlaylist,
      mediaPlaylistUrl,
    );
    if (!firstSegmentUrl) {
      throw new ProbeError('Missing media segment url');
    }

    // 下载首个分片样本做带宽估算。
    const segmentProbe = await measureSegmentBandwidth(firstSegmentUrl, signal);
    throwIfPlaybackCancelled(signal);
    if (segmentProbe.videoCodec === 'hevc' && !canDecodeHevc()) {
      throw new ProbeError('Unsupported codec: hevc segment');
    }
    const loadSpeed = segmentProbe.loadSpeed;
    const pingTime = Math.max(
      0,
      Math.round(segmentProbe.firstByteAt - probeStartedAt),
    );

    const detectedQuality = segmentProbe.dimensions
      ? mapDimensionsToQuality(
          segmentProbe.dimensions.width,
          segmentProbe.dimensions.height,
        )
      : declaredQuality;
    partial = { quality: detectedQuality, pingTime };

    const result: VideoProbeResult = {
      quality: detectedQuality,
      loadSpeed,
      pingTime,
    };
    // 多码率清单起播时档位不确定，只有单码率时首分片才必然被播放器请求
    if (
      segmentProbe.sample &&
      variants.length <= 1 &&
      isCacheableFragmentUrl(firstSegmentUrl)
    ) {
      rememberProbeSegmentSample(result, {
        url: firstSegmentUrl,
        entry: segmentProbe.sample,
      });
    }
    return result;
  } catch (error) {
    throwIfPlaybackCancelled(signal);
    if (
      error instanceof SourceProbeDeferredError ||
      isSourceProbeNetworkError(error)
    )
      throw error;
    if ((error as Error)?.name === 'AbortError') throw error;
    throw normalizeProbeError(error, partial);
  }
}

export async function getVideoResolutionFromM3u8(
  m3u8Url: string,
  route: SourcePlaybackRoute,
  sourceKey = '',
  signal?: AbortSignal,
): Promise<VideoProbeResult> {
  throwIfPlaybackCancelled(signal);
  if (!route.directManifest && isSourceServerUnavailable(sourceKey, m3u8Url)) {
    if (!route.allowAutoFallback) {
      // 固定中转清单的配置交由管理员更改；跳过请求也不重复上报线路样本。
      throw new SourceProbeRelayCooldownError();
    }
    route = {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    };
  }
  try {
    const result = await probeWithMode(m3u8Url, route, sourceKey, signal);
    throwIfPlaybackCancelled(signal);
    reportSourceRouteStat(
      sourceKey,
      route.useServerProxy ? 'server' : 'browser',
      true,
      'primary',
    );
    if (route.allowAutoFallback && !route.useServerProxy && sourceKey) {
      clearSourceProxyOverride(sourceKey, m3u8Url);
    }
    return result;
  } catch (error) {
    throwIfPlaybackCancelled(signal);
    if (
      error instanceof SourceProbeDeferredError ||
      (error as Error)?.name === 'AbortError'
    )
      throw error;
    const firstError = normalizeProbeError(error);

    const networkFailure = isSourceProbeNetworkError(error);
    if (networkFailure && !(error instanceof SourceProbeRelayCooldownError))
      reportSourceRouteStat(
        sourceKey,
        route.useServerProxy ? 'server' : 'browser',
        false,
        'primary',
      );
    if (
      networkFailure &&
      sourceKey &&
      route.allowAutoFallback &&
      (route.useServerProxy || !isSourceServerUnavailable(sourceKey, m3u8Url))
    ) {
      try {
        const fallbackResult = await probeWithMode(
          m3u8Url,
          {
            ...route,
            useServerProxy: !route.useServerProxy,
            directManifest: route.useServerProxy,
          },
          sourceKey,
          signal,
        );
        throwIfPlaybackCancelled(signal);
        reportSourceRouteStat(
          sourceKey,
          route.useServerProxy ? 'browser' : 'server',
          true,
          'fallback',
        );
        if (route.useServerProxy) clearSourceProxyOverride(sourceKey, m3u8Url);
        else rememberSourceServerProxy(sourceKey, m3u8Url);
        return fallbackResult;
      } catch (fallbackError) {
        throwIfPlaybackCancelled(signal);
        if ((fallbackError as Error)?.name === 'AbortError')
          throw fallbackError;
        if (fallbackError instanceof SourceProbeDeferredError)
          throw fallbackError;
        if (
          isSourceProbeNetworkError(fallbackError) &&
          !(fallbackError instanceof SourceProbeRelayCooldownError)
        )
          reportSourceRouteStat(
            sourceKey,
            route.useServerProxy ? 'browser' : 'server',
            false,
            'fallback',
          );
        const normalizedFallbackError = normalizeProbeError(fallbackError);
        const partial = pickBestPartial(
          normalizedFallbackError.partial,
          firstError.partial,
        );
        if (partial) {
          return {
            quality: partial.quality,
            loadSpeed: '未知',
            pingTime: partial.pingTime,
          };
        }
        throw normalizedFallbackError;
      }
    }

    if (firstError.partial) {
      return {
        quality: firstError.partial.quality,
        loadSpeed: '未知',
        pingTime: firstError.partial.pingTime,
      };
    }

    throw new Error(`Error getting video resolution: ${firstError.message}`, {
      cause: firstError,
    });
  }
}
