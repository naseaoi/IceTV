import {
  type DiscontSegment,
  parseDiscontinuitySegments,
  rebuildContinuousPlaylist,
  removeAdSegmentsKeepingDiscontinuities,
} from '@/features/play/lib/ad-filter-manifest';
import {
  type AdFilterSignal,
  type SourceAdFilterStrategy,
  getSourceAdFilterStrategy,
} from '@/features/play/lib/ad-filter-strategy-registry';
import {
  filterAdsFromM3U8,
  resolveSegmentAssetUri,
} from '@/features/play/lib/playUtils';

const FRAME_GRID_STEP = 0.04;
const EXACT_GRID_TOLERANCE = 0.0005;

function isNearGrid(d: number, step: number): boolean {
  if (d <= 0) return false;
  const snapped = Math.round(d / step) * step;
  return Math.abs(d - snapped) < EXACT_GRID_TOLERANCE;
}

// 源站按固定片数插 DISCONTINUITY，块时长随镜头切分浮动（同一集可在 10–38 秒间），只按片数判定。
function hasPeriodicLayout(segments: DiscontSegment[]): boolean {
  if (segments.length < 8) return false;

  const counts = new Map<number, number>();
  for (const segment of segments) {
    const count = segment.tsDurations.length;
    counts.set(count, (counts.get(count) || 0) + 1);
  }
  let modeCount = 0;
  let modeFragments = 0;
  counts.forEach((value, fragments) => {
    if (value > modeCount) {
      modeCount = value;
      modeFragments = fragments;
    }
  });
  return modeFragments >= 3 && modeCount / segments.length >= 0.7;
}

// 固定切片的独立素材只在块尾出现残片。布局不符时连断点也保留。
function detectFixedDurationTail(
  segments: DiscontSegment[],
): Set<number> | null {
  const step = segments[0].tsDurations[0];
  if (!Number.isFinite(step) || step <= 0) return null;

  const result = new Set<number>();
  let total = 0;
  let partial = 0;
  for (const [index, segment] of segments.entries()) {
    const pieces = segment.tsDurations;
    total += pieces.length;
    if (
      pieces.some(
        (d, i) =>
          i < pieces.length - 1 && Math.abs(d - step) >= EXACT_GRID_TOLERANCE,
      )
    )
      return null;
    const last = pieces[pieces.length - 1];
    if (Math.abs(last - step) < EXACT_GRID_TOLERANCE) continue;
    if (last <= 0 || last > step) return null;
    partial++;
    if (index === segments.length - 1) continue;
    if (pieces.length === 1 || result.size > 0) return null;
    result.add(index);
  }
  return partial / total <= 0.05 ? result : null;
}

function detectKnownAdTemplates(
  segments: DiscontSegment[],
  templates: readonly (readonly number[])[],
): Set<number> {
  const result = new Set<number>();
  segments.forEach((segment, index) => {
    const durations = segment.tsDurations;
    if (
      templates.some(
        (template) =>
          template.length === durations.length &&
          template.every(
            (duration, i) =>
              Math.abs(duration - durations[i]) < EXACT_GRID_TOLERANCE,
          ),
      )
    ) {
      result.add(index);
    }
  });
  return result;
}

// 由粗到细；更细的网格包含更粗网格的点，同覆盖率时取先出现的粗网格。
const CONTENT_FRAME_STEPS = [
  FRAME_GRID_STEP,
  1 / 24,
  1001 / 24000,
  1 / 30,
  1001 / 30000,
  1 / 50,
  1 / 60,
  1001 / 60000,
];

function detectContentFrameStep(segments: DiscontSegment[]): number | null {
  const durations = segments.flatMap((segment) => segment.tsDurations);
  let bestStep: number | null = null;
  let bestCoverage = 0;
  for (const step of CONTENT_FRAME_STEPS) {
    const coverage =
      durations.filter((d) => isNearGrid(d, step)).length / durations.length;
    if (coverage > bestCoverage) {
      bestStep = step;
      bestCoverage = coverage;
    }
  }
  return bestCoverage >= 0.8 ? bestStep : null;
}

// 广告素材按 25fps 切片，EXTINF 是 0.04 的精确倍数。正片换成其他帧率时，广告块会带出
// 不在正片帧网格上的时长（23.976fps 正片里的 4.000、24fps 正片里的 5.48）；整秒对 24fps
// 正片仍是整帧，只看 0.04 网格会误删。正片本身是 25fps 或无法确定帧率时不判定。
function detectFrameGridClips(segments: DiscontSegment[]): Set<number> {
  const result = new Set<number>();
  const contentStep = detectContentFrameStep(segments);
  if (contentStep === null || contentStep === FRAME_GRID_STEP) return result;

  segments.forEach((segment, index) => {
    if (
      segment.tsDurations.length >= 2 &&
      segment.tsDurations.every((d) => isNearGrid(d, FRAME_GRID_STEP)) &&
      segment.tsDurations.some((d) => !isNearGrid(d, contentStep))
    ) {
      result.add(index);
    }
  });
  return result;
}

function collectSegmentHosts(seg: DiscontSegment, baseUrl: string): string[] {
  const hosts: string[] = [];
  for (const p of seg.tsPaths) {
    try {
      hosts.push(
        new URL(resolveSegmentAssetUri(p), baseUrl).host.toLowerCase(),
      );
    } catch {}
  }
  return hosts;
}

function detectByHostAnomaly(
  segments: DiscontSegment[],
  baseUrl: string,
): Set<number> {
  const result = new Set<number>();

  const globalCounts = new Map<string, number>();
  const segmentHosts = segments.map((s) => collectSegmentHosts(s, baseUrl));
  let totalTs = 0;
  for (let i = 0; i < segments.length; i++) {
    totalTs += segments[i].tsPaths.length;
    for (const h of segmentHosts[i]) {
      globalCounts.set(h, (globalCounts.get(h) || 0) + 1);
    }
  }
  if (totalTs === 0) return result;

  let dominantHost: string | null = null;
  let dominantCount = 0;
  globalCounts.forEach((v, k) => {
    if (v > dominantCount) {
      dominantHost = k;
      dominantCount = v;
    }
  });
  if (!dominantHost || dominantCount / totalTs < 0.6) return result;

  for (let i = 0; i < segments.length; i++) {
    const hosts = segmentHosts[i];
    if (hosts.length < 2) continue;
    if (hosts.every((h) => h !== dominantHost)) {
      result.add(i);
    }
  }
  return result;
}

function strategyUsesSignal(
  strategy: SourceAdFilterStrategy,
  signal: AdFilterSignal,
): boolean {
  return strategy.signals.includes(signal);
}

function applyAdFilterStrategy(
  m3u8Content: string,
  originM3u8Url: string,
  strategy: SourceAdFilterStrategy,
): string {
  if (!m3u8Content.includes('#EXT-X-DISCONTINUITY')) return m3u8Content;

  // 初始化段可能切换编码，字节范围还可能继承上一片的偏移量。
  if (
    strategy.timeline === 'continuous' &&
    /^#EXT-X-(MAP|BYTERANGE):/m.test(m3u8Content)
  )
    return m3u8Content;
  const { lines, segments } = parseDiscontinuitySegments(m3u8Content);
  const minSegments = strategy.timeline === 'continuous' ? 3 : 4;
  if (segments.length < minSegments) return m3u8Content;

  const adSet = strategyUsesSignal(strategy, 'fixed-duration-tail')
    ? detectFixedDurationTail(segments)
    : new Set<number>();
  if (!adSet) return m3u8Content;
  if (strategyUsesSignal(strategy, 'frame-grid-clips')) {
    detectFrameGridClips(segments).forEach((index) => adSet.add(index));
  }
  if (strategyUsesSignal(strategy, 'host-anomaly')) {
    detectByHostAnomaly(
      segments,
      resolveSegmentAssetUri(originM3u8Url),
    ).forEach((index) => adSet.add(index));
  }

  if (strategyUsesSignal(strategy, 'known-ad-templates')) {
    const matches = detectKnownAdTemplates(segments, strategy.adTemplates);
    matches.forEach((index) => adSet.add(index));
    // 片尾字幕可能同时命中模板和帧网格，合并各信号后再保护连续的重复模板末块。
    const last = segments.length - 1;
    const durations = segments[last].tsDurations;
    const previous = segments[last - 1].tsDurations;
    if (
      matches.has(last) &&
      previous.length === durations.length &&
      previous.every((d) => d === durations[0]) &&
      durations.slice(0, -1).every((d) => d === durations[0]) &&
      durations[durations.length - 1] < durations[0] &&
      Array.from(matches).some(
        (i) =>
          i !== last && segments[i].tsDurations.join() === durations.join(),
      )
    ) {
      adSet.delete(last);
    }
  }

  if (
    strategy.timeline === 'continuous' ||
    (strategy.timeline === 'continuous-periodic' && hasPeriodicLayout(segments))
  ) {
    return rebuildContinuousPlaylist(lines, segments, adSet);
  }
  if (adSet.size === 0) return m3u8Content;
  return removeAdSegmentsKeepingDiscontinuities(lines, segments, adSet);
}

export function filterM3U8AdsForSource(
  m3u8Content: string,
  manifestUrl: string,
  source: string | null | undefined,
): string {
  const strategy = getSourceAdFilterStrategy(source);
  if (!strategy) return filterAdsFromM3U8(m3u8Content, manifestUrl);
  return applyAdFilterStrategy(m3u8Content, manifestUrl, strategy);
}
