import { unstable_rethrow } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';

import { isGuardFailure, requireActiveUser } from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';
import { FixedWindowRateLimiter } from '@/lib/fixed-window-rate-limit';
import { NO_STORE_HEADERS } from '@/lib/http-cache';
import {
  recordSourcePlayOutcome,
  recordSourceSmoothness,
} from '@/lib/source-health.server';
import { recordSourcePlayFailure } from '@/lib/source-play-failures.server';
import {
  type SourcePlayFailure,
  type SourceRouteStatInput,
  type SourceSmoothnessPayload,
  SOURCE_PLAY_FAILURE_KINDS,
  SOURCE_PLAY_FAILURE_STAGES,
} from '@/lib/types';
import { normalizeUsername } from '@/lib/username';

export const runtime = 'nodejs';

const MAX_SOURCE_LENGTH = 191;
const limiter = new FixedWindowRateLimiter(120, 60_000);
type PlayOutcome = Omit<SourceRouteStatInput, 'routeMode' | 'phase'> & {
  probe?: boolean;
  failure?: SourcePlayFailure;
};

function readEvent(
  raw: unknown,
): Pick<PlayOutcome, 'source' | 'eventAt'> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const source = typeof record.source === 'string' ? record.source.trim() : '';
  if (
    !source ||
    source.length > MAX_SOURCE_LENGTH ||
    typeof record.eventAt !== 'number' ||
    !Number.isFinite(record.eventAt)
  )
    return null;
  const now = Date.now();
  return {
    source,
    eventAt:
      record.eventAt >= now - 15 * 60_000 && record.eventAt <= now + 60_000
        ? Math.floor(record.eventAt)
        : now,
  };
}

function readOutcome(raw: unknown): PlayOutcome | null {
  const event = readEvent(raw);
  if (!event) return null;
  const { success, probe, failure } = raw as Record<string, unknown>;
  if (
    typeof success !== 'boolean' ||
    (probe !== undefined && typeof probe !== 'boolean')
  )
    return null;
  let parsedFailure: SourcePlayFailure | undefined;
  if (failure !== undefined) {
    if (
      success ||
      !failure ||
      typeof failure !== 'object' ||
      Array.isArray(failure)
    )
      return null;
    const { stage, kind } = failure as Record<string, unknown>;
    if (
      !SOURCE_PLAY_FAILURE_STAGES.some((value) => value === stage) ||
      !SOURCE_PLAY_FAILURE_KINDS.some((value) => value === kind)
    )
      return null;
    parsedFailure = { stage, kind } as SourcePlayFailure;
  }
  return {
    ...event,
    success,
    ...(probe === undefined ? {} : { probe }),
    ...(parsedFailure ? { failure: parsedFailure } : {}),
  };
}

function readSmooth(raw: unknown): SourceSmoothnessPayload | null {
  const event = readEvent(raw);
  if (!event) return null;
  const { routeMode, mediaType, watchMs, stallMs, stallCount, unknownMs } =
    raw as Record<string, unknown>;
  if (
    (routeMode !== 'browser' && routeMode !== 'server') ||
    (mediaType !== 'hls' && mediaType !== 'mp4') ||
    typeof watchMs !== 'number' ||
    !Number.isFinite(watchMs) ||
    watchMs < 0 ||
    watchMs > 600_000 ||
    typeof stallMs !== 'number' ||
    !Number.isFinite(stallMs) ||
    stallMs < 0 ||
    stallMs > watchMs + 30_000 ||
    typeof unknownMs !== 'number' ||
    !Number.isFinite(unknownMs) ||
    unknownMs < 0 ||
    unknownMs > watchMs + 30_000 ||
    typeof stallCount !== 'number' ||
    !Number.isFinite(stallCount) ||
    stallCount < 0 ||
    stallCount > 120
  )
    return null;
  return {
    ...event,
    routeMode,
    mediaType,
    watchMs: Math.floor(watchMs),
    stallMs: Math.floor(stallMs),
    stallCount: Math.floor(stallCount),
    unknownMs: Math.floor(unknownMs),
  };
}

function readStat(raw: unknown): SourceRouteStatInput | null {
  const outcome = readOutcome(raw);
  if (!outcome || 'failure' in (raw as Record<string, unknown>)) return null;
  const { routeMode, phase } = raw as Record<string, unknown>;
  if (routeMode !== 'browser' && routeMode !== 'server') return null;
  if (phase !== 'primary' && phase !== 'fallback') return null;
  return { ...outcome, routeMode, phase };
}

export async function POST(request: NextRequest) {
  try {
    const guardResult = await requireActiveUser(request);
    if (isGuardFailure(guardResult)) return guardResult.response;

    const verdict = limiter.check(normalizeUsername(guardResult.username));
    if (!verdict.allowed) {
      return NextResponse.json(
        { error: '播放统计上报过于频繁，请稍后重试' },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(verdict.retryAfterSeconds),
          },
        },
      );
    }

    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '播放统计格式无效' }, { status: 400 });
    }
    const envelope = body as Record<string, unknown>;
    const inputs = 'reports' in envelope ? envelope.reports : [body];
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > 100) {
      return NextResponse.json({ error: '播放统计格式无效' }, { status: 400 });
    }
    const reports: {
      stat: SourceRouteStatInput | null;
      outcome: PlayOutcome | null;
      smooth: SourceSmoothnessPayload | null;
    }[] = [];
    for (const raw of inputs) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return NextResponse.json(
          { error: '播放统计格式无效' },
          { status: 400 },
        );
      }
      const input = raw as Record<string, unknown>;
      const legacyStat =
        input.stat !== null &&
        typeof input.stat === 'object' &&
        !Array.isArray(input.stat) &&
        !('phase' in input.stat) &&
        !('failure' in input.stat);
      const stat = 'stat' in input && !legacyStat ? readStat(input.stat) : null;
      const outcome = 'outcome' in input ? readOutcome(input.outcome) : null;
      const smooth = 'smooth' in input ? readSmooth(input.smooth) : null;
      if (
        (!stat && !outcome && !smooth && !legacyStat) ||
        ('smooth' in input && !smooth) ||
        ('stat' in input && !stat && !legacyStat) ||
        ('outcome' in input && !outcome)
      ) {
        return NextResponse.json(
          { error: '播放统计格式无效' },
          { status: 400 },
        );
      }
      reports.push({ stat, outcome, smooth });
    }

    const config = await getConfigForRead();
    const availableSources = new Set(
      (
        await getAvailableApiSites(
          guardResult.username,
          config,
          guardResult.userAccess,
        )
      ).map((source) => source.key),
    );
    if (
      reports.some(
        ({ smooth, stat, outcome }) =>
          (smooth && !availableSources.has(smooth.source)) ||
          (stat && !availableSources.has(stat.source)) ||
          (outcome && !availableSources.has(outcome.source)),
      )
    ) {
      return NextResponse.json({ error: '播放源不可用' }, { status: 400 });
    }

    for (const { stat, outcome, smooth } of reports) {
      await Promise.all([
        smooth &&
        (smooth.watchMs ||
          smooth.stallMs ||
          smooth.stallCount ||
          smooth.unknownMs)
          ? recordSourceSmoothness(guardResult.username, smooth)
          : undefined,
        stat ? db.recordSourceRouteStat(stat) : undefined,
        outcome?.failure
          ? recordSourcePlayFailure(
              outcome.source,
              outcome.failure,
              outcome.eventAt,
              outcome.probe === true,
            )
          : undefined,
        outcome
          ? recordSourcePlayOutcome(
              guardResult.username,
              outcome.source,
              outcome.success,
              outcome.eventAt,
              ...(outcome.probe === undefined ? [] : [outcome.probe]),
            )
          : undefined,
      ]);
    }

    return NextResponse.json(
      { success: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    unstable_rethrow(error);
    console.error('保存源站播放统计失败', error);
    return NextResponse.json({ error: '保存播放统计失败' }, { status: 500 });
  }
}
