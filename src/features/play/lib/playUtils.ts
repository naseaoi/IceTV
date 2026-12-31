export type SourceTestResult = {
  quality: string;
  loadSpeed: string;
  pingTime: number;
};

const AD_KEYWORD_RE =
  /(^|[\/_.?=&-])(ad|ads|adbreak|advert|commercial|promo|preroll|midroll|postroll|bumper|banner|sponsor|vast|vmap|ima|doubleclick|splash)($|[\/_.?=&-])/i;
const AD_TAG_RE =
  /#EXT-X-CUE-OUT|#EXT-X-DATERANGE|#EXT-OATCLS-SCTE35|#EXT-X-SPLICEPOINT-SCTE35|#EXT-X-ASSET|#EXT-X-BREAK|#EXT-X-AD-(?:START|END|SIGNAL)|SCTE35|X-ASSET-LIST|CLASS="?ad"?|TYPE="?AD"?/i;

export function calculateSourceScore(
  testResult: SourceTestResult,
  maxSpeed: number,
  minPing: number,
  maxPing: number,
): number {
  let score = 0;

  const qualityScore = (() => {
    switch (testResult.quality) {
      case '4K':
        return 100;
      case '2K':
        return 85;
      case '1080p':
        return 75;
      case '720p':
        return 60;
      case '480p':
        return 40;
      case 'SD':
        return 20;
      default:
        return 0;
    }
  })();
  score += qualityScore * 0.4;

  const speedScore = (() => {
    const speedStr = testResult.loadSpeed;
    if (speedStr === '未知' || speedStr === '测量中...') return 30;

    const match = speedStr.match(/^([\d.]+)\s*(Mbps|KB\/s|MB\/s)$/);
    if (!match) return 30;

    const value = parseFloat(match[1]);
    const unit = match[2];
    // 统一转换为 KB/s 用于内部评分比较
    let speedKBps: number;
    if (unit === 'Mbps') speedKBps = (value * 1024) / 8;
    else speedKBps = unit === 'MB/s' ? value * 1024 : value;
    const speedRatio = speedKBps / maxSpeed;
    return Math.min(100, Math.max(0, speedRatio * 100));
  })();
  score += speedScore * 0.4;

  const pingScore = (() => {
    const ping = testResult.pingTime;
    if (ping <= 0) return 0;
    if (maxPing === minPing) return 100;
    const pingRatio = (maxPing - ping) / (maxPing - minPing);
    return Math.min(100, Math.max(0, pingRatio * 100));
  })();
  score += pingScore * 0.2;

  return Math.round(score * 100) / 100;
}

function parseExtinfDuration(line: string): number {
  const raw = line.replace('#EXTINF:', '').split(',')[0]?.trim() || '';
  const duration = Number.parseFloat(raw);
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return duration;
}

export function resolveSegmentAssetUri(
  uri: string,
  manifestUrl?: string,
): string {
  try {
    const base =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'http://localhost';
    const parsed = new URL(uri, base);
    const proxiedUrl = parsed.searchParams.get('url');
    const asset = proxiedUrl || uri;
    return manifestUrl ? new URL(asset, manifestUrl).href : asset;
  } catch {
    return uri;
  }
}

function isLikelyAdUri(uri: string): boolean {
  if (!uri) return false;
  const normalized = uri.toLowerCase();
  if (AD_KEYWORD_RE.test(normalized)) return true;

  try {
    const base =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'http://localhost';
    const parsed = new URL(uri, base);
    if (AD_KEYWORD_RE.test(parsed.hostname)) return true;
    let matched = false;
    parsed.searchParams.forEach((value, key) => {
      if (matched) return;
      if (AD_KEYWORD_RE.test(`${key}=${value}`)) {
        matched = true;
      }
    });
    if (matched) return true;
  } catch {
    return false;
  }
  return false;
}

type ParsedDiscontinuitySegment = {
  lines: string[];
  duration: number;
  hasAdTag: boolean;
  hasAdUri: boolean;
  tsDurations: number[];
  assetPrefixes: string[];
};

type SegmentAnalysis = {
  maxDuration: number;
  integerRatios: number[];
  coarseRatios: number[];
  coarseBaseline: number;
  roundedModeShares: number[];
  identifiedAdFlags: boolean[];
  contentPrefix: string | null;
};

const MIN_DOMINANT_ASSET_SHARE = 0.6;
const MAX_DIVERGENT_ASSET_SHARE = 0.25;

/**
 * 取切片 URI 的目录部分，例如
 * `https://host/20221213/4GFb1YPb/2000kb/hls/500.ts` → `https://host/20221213/4GFb1YPb/2000kb/hls`
 */
function extractAssetPrefix(uri: string): string {
  const withoutQuery = uri.split(/[?#]/)[0];
  const lastSlash = withoutQuery.lastIndexOf('/');
  return lastSlash < 0 ? '.' : withoutQuery.slice(0, lastSlash) || '/';
}

function resolveDominantAssetPrefix(
  segments: ParsedDiscontinuitySegment[],
): string | null {
  const durationByPrefix = new Map<string, number>();
  let totalDuration = 0;

  segments.forEach((segment) => {
    const prefix = segment.assetPrefixes[0];
    if (!prefix || segment.duration <= 0) return;
    durationByPrefix.set(
      prefix,
      (durationByPrefix.get(prefix) || 0) + segment.duration,
    );
    totalDuration += segment.duration;
  });

  if (totalDuration <= 0) return null;

  let dominantPrefix: string | null = null;
  let dominantDuration = 0;
  durationByPrefix.forEach((duration, prefix) => {
    if (duration > dominantDuration) {
      dominantDuration = duration;
      dominantPrefix = prefix;
    }
  });

  return dominantDuration / totalDuration >= MIN_DOMINANT_ASSET_SHARE
    ? dominantPrefix
    : null;
}

/**
 * 广告切片通常来自另一套转码资产（不同日期/哈希/码率目录）。整集被切成很多小区间时，
 * 相对时长阈值全部失效，此时资产路径分叉是唯一可靠信号。
 */
function resolveDivergentAssetFlags(
  segments: ParsedDiscontinuitySegment[],
  dominantPrefix: string | null,
): boolean[] {
  const flags = segments.map(() => false);
  if (!dominantPrefix) return flags;

  const totalDuration = segments.reduce(
    (sum, segment) => sum + Math.max(segment.duration, 0),
    0,
  );
  if (totalDuration <= 0) return flags;

  let divergentDuration = 0;
  segments.forEach((segment, index) => {
    const prefix = segment.assetPrefixes[0];
    if (!prefix || prefix === dominantPrefix) return;
    flags[index] = true;
    divergentDuration += Math.max(segment.duration, 0);
  });

  // 分叉区间占比过高说明判断依据不可靠（可能是多码率正片），整体放弃。
  if (divergentDuration / totalDuration > MAX_DIVERGENT_ASSET_SHARE) {
    return segments.map(() => false);
  }

  return flags;
}

const GLOBAL_HLS_TAG_RE =
  /^#(?:EXTM3U$|EXT-X-(?:(?:INDEPENDENT-SEGMENTS|I-FRAMES-ONLY)$|(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|PLAYLIST-TYPE|ALLOW-CACHE|START|DEFINE|SERVER-CONTROL|PART-INF|SKIP):))/;

function parseDiscontinuitySegments(m3u8Content: string, base?: string) {
  const lines = m3u8Content.split('\n');
  const headers: string[] = [];
  const segments: ParsedDiscontinuitySegment[] = [];
  let current: ParsedDiscontinuitySegment = {
    lines: [],
    duration: 0,
    hasAdTag: false,
    hasAdUri: false,
    tsDurations: [],
    assetPrefixes: [],
  };
  let pendingDuration = 0;
  let cueOutActive = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (GLOBAL_HLS_TAG_RE.test(line)) {
      headers.push(rawLine);
      continue;
    }

    // DISCONTINUITY 本身只用来划分区间，不应写回原区间内容。
    if (line === '#EXT-X-DISCONTINUITY') {
      if (current.lines.length > 0) {
        segments.push(current);
        current = {
          lines: [],
          duration: 0,
          hasAdTag: false,
          hasAdUri: false,
          tsDurations: [],
          assetPrefixes: [],
        };
      }
      pendingDuration = 0;
      cueOutActive = false;
      continue;
    }

    current.lines.push(rawLine);

    if (line.startsWith('#EXTINF:')) {
      pendingDuration = parseExtinfDuration(line);
      continue;
    }

    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-CUE-IN')) {
        cueOutActive = false;
      } else if (line.startsWith('#EXT-X-CUE-OUT') || AD_TAG_RE.test(line)) {
        cueOutActive = true;
        current.hasAdTag = true;
      }
      continue;
    }

    if (!line) continue;
    current.duration += pendingDuration;
    current.tsDurations.push(pendingDuration);
    pendingDuration = 0;
    if (cueOutActive) {
      current.hasAdTag = true;
    }
    const asset = resolveSegmentAssetUri(line, base);
    if (isLikelyAdUri(asset)) {
      current.hasAdUri = true;
    }
    const assetPrefix = extractAssetPrefix(asset);
    if (assetPrefix && !current.assetPrefixes.includes(assetPrefix)) {
      current.assetPrefixes.push(assetPrefix);
    }
  }

  if (current.lines.length > 0) {
    segments.push(current);
  }

  return { headers, segments };
}

function isNearInteger(value: number): boolean {
  if (value <= 0) return false;
  return Math.abs(value - Math.round(value)) < 0.01;
}

function isNearGrid(value: number, step: number): boolean {
  if (value <= 0 || step <= 0) return false;
  const snapped = Math.round(value / step) * step;
  return Math.abs(value - snapped) < 0.01;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function calculateRoundedModeShare(values: number[], digits: number): number {
  if (!values.length) return 0;
  const scale = 10 ** digits;
  const counts = new Map<number, number>();
  values.forEach((value) => {
    const rounded = Math.round(value * scale) / scale;
    counts.set(rounded, (counts.get(rounded) || 0) + 1);
  });

  let topCount = 0;
  counts.forEach((count) => {
    if (count > topCount) topCount = count;
  });
  return topCount / values.length;
}

// 跨作品核对过首尾分片字节的同目录插播。清单可能把同一素材拆成两个完整块，
// EXTINF 精度也可能由微秒变成毫秒；只匹配完整块，不在正片内部搜索子序列。
const INSERT_TEMPLATES_MS = [
  [4867, 3333, 5600, 2867, 2967],
  [6033, 3333, 5767, 2233],
  [5567, 2933, 5700, 3333, 1533],
  [6667, 2133, 3233, 5433],
  [6633, 3333, 4800, 1700],
  [5933, 3333, 2800, 5300, 300],
];

function markKnownInserts(
  segments: ParsedDiscontinuitySegment[],
  flags: boolean[],
) {
  segments.forEach(({ tsDurations: first }, index) => {
    if (!first.length) return;
    const next = segments[index + 1]?.tsDurations ?? [];
    for (const template of INSERT_TEMPLATES_MS) {
      const split = first.length < template.length;
      if (first.length + (split ? next.length : 0) !== template.length)
        continue;
      const pieces = split ? first.concat(next) : first;
      if (pieces.every((d, i) => Math.round(d * 1000) === template[i])) {
        flags[index] = true;
        if (split) flags[index + 1] = true;
        break;
      }
    }
  });
}

function analyzeSegments(
  segments: ParsedDiscontinuitySegment[],
): SegmentAnalysis {
  const integerRatios = segments.map((segment) => {
    if (!segment.tsDurations.length) return 0;
    return (
      segment.tsDurations.filter((duration) => isNearInteger(duration)).length /
      segment.tsDurations.length
    );
  });

  const coarseRatios = segments.map((segment) => {
    if (!segment.tsDurations.length) return 0;
    return (
      segment.tsDurations.filter((duration) => isNearGrid(duration, 0.04))
        .length / segment.tsDurations.length
    );
  });

  const dominantPrefix = resolveDominantAssetPrefix(segments);
  const identifiedAdFlags = resolveDivergentAssetFlags(
    segments,
    dominantPrefix,
  );
  markKnownInserts(segments, identifiedAdFlags);

  return {
    maxDuration: Math.max(...segments.map((segment) => segment.duration)),
    integerRatios,
    coarseRatios,
    coarseBaseline: median(coarseRatios),
    roundedModeShares: segments.map((segment) =>
      calculateRoundedModeShare(segment.tsDurations, 2),
    ),
    identifiedAdFlags,
    contentPrefix: identifiedAdFlags.some(Boolean) ? dominantPrefix : null,
  };
}

function isShortEdgeAdCandidate(
  segment: ParsedDiscontinuitySegment,
  maxDuration: number,
) {
  return (
    segment.duration > 0 &&
    segment.duration < 150 &&
    segment.duration < maxDuration * 0.25
  );
}

function isShortMidrollAdCandidate(
  segments: ParsedDiscontinuitySegment[],
  index: number,
  maxDuration: number,
) {
  if (index <= 0 || index >= segments.length - 1) return false;

  const segment = segments[index];
  const prev = segments[index - 1];
  const next = segments[index + 1];
  if (!prev || !next) return false;

  // 中插广告通常表现为“很短的一段”夹在两段明显更长的正片之间。
  // 阈值放宽到 60s / 20%，覆盖 20-60s 的常见广告位（不少源站会插 30s 广告）。
  const isVeryShortMidroll =
    segment.duration > 0 &&
    segment.duration <= 60 &&
    segment.duration < maxDuration * 0.2;
  if (!isVeryShortMidroll) return false;

  const neighborThreshold = Math.max(segment.duration * 3, 90);
  return (
    prev.duration >= neighborThreshold && next.duration >= neighborThreshold
  );
}

function isTrailingShortAdBlockCandidate(
  segments: ParsedDiscontinuitySegment[],
  index: number,
  maxDuration: number,
) {
  if (index <= 0 || index >= segments.length) return false;

  const segment = segments[index];
  if (!isShortEdgeAdCandidate(segment, maxDuration)) return false;

  let firstTrailingIndex = segments.length;
  let trailingDuration = 0;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const current = segments[i];
    if (!isShortEdgeAdCandidate(current, maxDuration)) {
      break;
    }
    firstTrailingIndex = i;
    trailingDuration += current.duration;
  }

  if (index < firstTrailingIndex) return false;
  if (firstTrailingIndex === 0) return false;
  if (trailingDuration <= 0 || trailingDuration >= 150) return false;
  if (trailingDuration >= maxDuration * 0.25) return false;

  const previous = segments[firstTrailingIndex - 1];
  return previous.duration >= Math.max(120, maxDuration * 0.5);
}

function isCoarseFingerprintAdCandidate(
  segments: ParsedDiscontinuitySegment[],
  analysis: SegmentAnalysis,
  index: number,
) {
  if (segments.length < 4) return false;

  const segment = segments[index];
  if (segment.tsDurations.length < 4) return false;

  const coarseRatio = analysis.coarseRatios[index];
  if (coarseRatio < 0.85) return false;

  if (analysis.roundedModeShares[index] < 0.5) return false;
  if (analysis.integerRatios[index] < 0.45) return false;

  const baseline = analysis.coarseBaseline;
  if (baseline >= 0.35 && coarseRatio - baseline < 0.5) {
    return false;
  }

  return true;
}

function isAdSegment(
  segments: ParsedDiscontinuitySegment[],
  analysis: SegmentAnalysis,
  index: number,
): boolean {
  const segment = segments[index];

  // 强信号：广告标签或广告 URL，直接判定为广告。
  if (segment.hasAdTag || segment.hasAdUri) return true;

  // 强信号：资产目录分叉或完整插播模板。
  if (analysis.identifiedAdFlags[index]) return true;

  // 量化步进指纹：覆盖 4.00 / 5.48 / 3.24 / 0.28 这类广告切片。
  if (isCoarseFingerprintAdCandidate(segments, analysis, index)) return true;

  // 已定位插播时，主目录里的短片头、片尾可能只是插播切出的正片余段。
  const isMainAsset =
    segment.assetPrefixes.length === 1 &&
    segment.assetPrefixes[0] === analysis.contentPrefix;
  if (!isMainAsset) {
    const isEdge = index === 0 || index === segments.length - 1;
    if (isEdge && isShortEdgeAdCandidate(segment, analysis.maxDuration)) {
      return true;
    }
    if (
      isTrailingShortAdBlockCandidate(segments, index, analysis.maxDuration)
    ) {
      return true;
    }
  }

  // 补充中插广告场景：很多源站不会打广告标签，但会用一个很短的中间区间插播广告。
  return isShortMidrollAdCandidate(segments, index, analysis.maxDuration);
}

/**
 * 按 DISCONTINUITY 将 M3U8 行切分为多个区间，计算每个区间的总时长，
 * 识别广告区间并移除，只保留正片区间。
 *
 * 判定策略（保守）：
 * 1. 以最长区间为短区间判断基准；已定位插播时，主目录首尾不单凭短时长删除
 * 2. 短区间（时长 < 最长区间的 25% 且 < 150s）标记为疑似广告
 * 3. 区间内片段 URL 命中广告关键词，或一至两块完整匹配已知素材 → 强判定为广告
 * 4. 区间内存在 CUE-OUT / SCTE35 / OATCLS / SPLICEPOINT / ASSET / BREAK
 *    等广告标签 → 强判定为广告
 * 5. 无标签短区间默认只删除首尾；若中间区间不超过 60s 且 < 20% 最大时长、
 *    两侧明显更长，则视为中插广告一并删除
 * 6. 命中 40ms 粗粒度步进指纹（如 4.00 / 5.48 / 3.24 / 0.28），
 *    且显著偏离全局基线时，视为中插广告一并删除
 * 7. 切片 URI 目录与主资产目录分叉（不同日期/哈希/码率），
 *    且分叉总时长不超过 25% 时，强判定为广告
 *
 * 返回过滤后的 M3U8 文本。识别不到广告时原样返回，不再删除 DISCONTINUITY。
 */
export function filterAdsFromM3U8(
  m3u8Content: string,
  manifestUrl?: string,
): string {
  if (!m3u8Content) return '';
  if (!m3u8Content.includes('#EXT-X-DISCONTINUITY')) return m3u8Content;

  const lines = m3u8Content.split('\n');
  const { headers, segments } = parseDiscontinuitySegments(
    m3u8Content,
    manifestUrl && resolveSegmentAssetUri(manifestUrl),
  );

  // 只有 0 或 1 个区间，没有广告可删
  if (segments.length <= 1) return m3u8Content;

  // --- 第二步：识别广告区间 ---
  const analysis = analyzeSegments(segments);
  const adFlags = segments.map((_segment, index) =>
    isAdSegment(segments, analysis, index),
  );

  // 未定位广告或没有剩余媒体时原样返回。删除 DISCONTINUITY 会让 hls.js 在真实不连续点
  // 不重置解封装器，编码参数变化时 MSE 直接崩掉时长。
  if (
    !adFlags.some(Boolean) ||
    !segments.some((segment, i) => !adFlags[i] && segment.tsDurations.length)
  ) {
    return m3u8Content;
  }

  // --- 第三步：重组 M3U8，只保留非广告区间 ---
  const contentLines = [...headers];
  const pendingState: string[] = [];
  let isFirst = true;

  for (let i = 0; i < segments.length; i++) {
    if (adFlags[i]) {
      for (const line of segments[i].lines) {
        if (/^#EXT-X-(KEY|MAP):/.test(line.trim())) pendingState.push(line);
      }
      continue;
    }

    if (isFirst) {
      isFirst = false;
    } else {
      // 非广告区间之间保留 DISCONTINUITY（正片本身可能有合法的不连续点）
      contentLines.push('#EXT-X-DISCONTINUITY');
    }
    // MAP 使用声明时的 KEY；按原顺序恢复跨块生效的状态。
    for (const line of pendingState) contentLines.push(line);
    pendingState.length = 0;
    for (const l of segments[i].lines) {
      contentLines.push(l);
    }
  }

  const hadEndList = lines.some((line) => line.trim() === '#EXT-X-ENDLIST');
  const hasEndList = contentLines.some(
    (line) => line.trim() === '#EXT-X-ENDLIST',
  );
  if (hadEndList && !hasEndList) {
    contentLines.push('#EXT-X-ENDLIST');
  }

  return contentLines.join('\n');
}
