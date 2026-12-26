import { NextRequest, NextResponse } from 'next/server';

import { updateViewerPresence } from '@/features/playback-stats/lib/viewer-presence.server';
import { PLAYBACK_BUCKET_MS } from '@/features/playback-stats/types';
import { partyHub } from '@/features/watch-party/lib/party-hub.server';
import {
  type ActiveUserInfo,
  isGuardFailure,
  requireActiveUser,
} from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';
import { NO_STORE_HEADERS } from '@/lib/http-cache';
import type {
  PlaybackSession,
  PlaybackWatchBucket,
  WatchHistoryWrite,
} from '@/lib/types';
import { normalizeUsername } from '@/lib/username';
import type { WatchLevelUp } from '@/lib/watch-level-types';

export const runtime = 'nodejs';

const MAX_TEXT_LENGTH = 255;
const MAX_LONG_TEXT_LENGTH = 2048;
const MAX_SESSION_SECONDS = 24 * 60 * 60;
const MAX_MUTED_HOSTS = 50;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;

function readString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function readNonNegativeInteger(value: unknown, maxValue: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(Math.floor(parsed), maxValue);
}

function readTimestamp(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  const now = Date.now();
  return Math.min(Math.floor(parsed), now + 60_000);
}

function normalizeSession(input: unknown): PlaybackSession | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const now = Date.now();
  const id = readString(raw.id, 80);
  const source = readString(raw.source, 191);
  const videoId = readString(raw.video_id, 255);
  const title = readString(raw.title, MAX_TEXT_LENGTH);
  const startedAt = readTimestamp(raw.started_at, now);
  const endedAt = Math.max(readTimestamp(raw.ended_at, now), startedAt);
  const createdAt = readTimestamp(raw.created_at, startedAt);

  if (!SESSION_ID_PATTERN.test(id)) return null;
  if (!source || !videoId || !title) return null;

  return {
    id,
    source,
    video_id: videoId,
    episode_index: readNonNegativeInteger(raw.episode_index, 10_000),
    title,
    source_name: readString(raw.source_name, MAX_TEXT_LENGTH),
    cover: readString(raw.cover, MAX_LONG_TEXT_LENGTH),
    year: readString(raw.year, 32),
    started_at: startedAt,
    ended_at: endedAt,
    watch_seconds: readNonNegativeInteger(
      raw.watch_seconds,
      MAX_SESSION_SECONDS,
    ),
    last_position: readNonNegativeInteger(
      raw.last_position,
      MAX_SESSION_SECONDS,
    ),
    total_time: readNonNegativeInteger(raw.total_time, MAX_SESSION_SECONDS),
    created_at: createdAt,
    updated_at: now,
  };
}

function normalizeBuckets(
  input: unknown,
  startedAt: number,
  now: number,
): PlaybackWatchBucket[] | null {
  if (!Array.isArray(input) || input.length > 100) return null;
  const buckets: PlaybackWatchBucket[] = [];
  for (const value of input) {
    if (!value || typeof value !== 'object') return null;
    const { start, watch_ms: watchMs } = value;
    if (
      !Number.isSafeInteger(start) ||
      start % PLAYBACK_BUCKET_MS !== 0 ||
      start < startedAt - PLAYBACK_BUCKET_MS ||
      start > now + 60_000 ||
      !Number.isSafeInteger(watchMs) ||
      watchMs <= 0 ||
      watchMs > PLAYBACK_BUCKET_MS
    )
      return null;
    buckets.push({ start, watch_ms: watchMs });
  }
  return buckets;
}

function normalizeHistory(input: unknown): WatchHistoryWrite | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : undefined;
  if (raw.id !== undefined && (!id || !/^[a-zA-Z0-9_-]{8,80}$/.test(id)))
    return null;
  if (
    !Number.isSafeInteger(raw.total_episodes) ||
    Number(raw.total_episodes) < 1 ||
    Number(raw.total_episodes) > 10_000
  )
    return null;
  for (const key of ['group_index', 'group_total']) {
    if (
      raw[key] !== undefined &&
      (!Number.isSafeInteger(raw[key]) ||
        Number(raw[key]) < 1 ||
        Number(raw[key]) > 10_000)
    )
      return null;
  }
  return {
    id,
    total_episodes: Number(raw.total_episodes),
    group_label:
      raw.group_label === undefined
        ? undefined
        : readString(raw.group_label, MAX_TEXT_LENGTH),
    group_index: raw.group_index as number | undefined,
    group_total: raw.group_total as number | undefined,
  };
}

function normalizeMutedHosts(input: unknown): ReadonlySet<string> {
  if (!Array.isArray(input)) return new Set();
  return new Set(
    input.slice(0, MAX_MUTED_HOSTS).filter((id) => typeof id === 'string'),
  );
}

async function reportViewerPresence(
  user: ActiveUserInfo,
  session: PlaybackSession,
  presenceId: unknown,
  watching: boolean,
  acceptInvite: boolean,
  mutedHosts: ReadonlySet<string>,
  getProfile: () => ReturnType<typeof db.getUserProfile>,
) {
  try {
    const config = await getConfigForRead();
    const sites = await getAvailableApiSites(
      user.username,
      config,
      user.userAccess,
    );
    // 成人源不计人数，其房间也不向普通源的观众发邀请
    const sources = new Set(sites.map((site) => site.key));
    for (const source of config.SourceConfig)
      if (source.nsfw) sources.delete(source.key);
    const viewerCount = updateViewerPresence({
      username: user.username,
      sessionId:
        typeof presenceId === 'string' && SESSION_ID_PATTERN.test(presenceId)
          ? presenceId
          : session.id,
      title: session.title,
      year: session.year,
      watching: watching && sources.has(session.source),
    });
    if (viewerCount === null) return {};
    try {
      if (
        acceptInvite &&
        config.SiteConfig.EnableWatchParty &&
        partyHub.hasOpenInvite(session)
      ) {
        const profile = await getProfile();
        if (profile?.nickname) {
          const partyInvite = partyHub.claimInvite(
            profile.profile_id,
            session,
            sources,
            mutedHosts,
          );
          if (partyInvite) return { viewerCount, partyInvite };
        }
      }
    } catch (error) {
      console.warn('观影室邀请领取失败', error);
    }
    return { viewerCount };
  } catch (error) {
    // 统计已入库，人数失败不能让客户端重发并丢失升级提示
    console.warn('在看人数更新失败', error);
    return {};
  }
}

export async function POST(request: NextRequest) {
  try {
    const guardResult = await requireActiveUser(request);
    if (isGuardFailure(guardResult)) return guardResult.response;

    const body = (await request.json().catch(() => null)) as {
      session?: unknown;
      buckets?: unknown;
      history?: unknown;
      presenceId?: unknown;
      watching?: unknown;
      acceptPartyInvite?: unknown;
      mutedPartyHosts?: unknown;
      partyRoomId?: unknown;
    } | null;
    const session = normalizeSession(body?.session);
    if (!session) {
      return NextResponse.json(
        { error: 'Invalid playback session' },
        { status: 400 },
      );
    }

    const username = normalizeUsername(guardResult.username);
    let profileRequest: ReturnType<typeof db.getUserProfile> | undefined;
    const getProfile = () => (profileRequest ??= db.getUserProfile(username));
    let historyId: string | null = null;
    let levelUp: WatchLevelUp = null;
    if (body && Object.prototype.hasOwnProperty.call(body, 'buckets')) {
      const buckets = normalizeBuckets(
        body.buckets,
        session.started_at,
        session.updated_at,
      );
      const history =
        body.history === undefined ? undefined : normalizeHistory(body.history);
      if (!buckets || history === null || session.episode_index < 1) {
        return NextResponse.json(
          { error: 'Invalid playback report' },
          { status: 400 },
        );
      }
      const roomId = body.partyRoomId;
      const profile =
        typeof roomId === 'string' && /^[a-zA-Z0-9_-]{32}$/.test(roomId)
          ? await getProfile()
          : null;
      const party =
        profile && typeof roomId === 'string'
          ? partyHub.stats(profile.profile_id, roomId, session)
          : undefined;
      ({ historyId, levelUp } = await db.saveWatchSessionReport(
        username,
        session,
        buckets,
        history,
        party,
      ));
    } else if (session.watch_seconds > 0) {
      levelUp = await db.savePlaybackSession(guardResult.username, session);
    }

    const presence =
      typeof body?.watching === 'boolean'
        ? await reportViewerPresence(
            guardResult,
            session,
            body.presenceId,
            body.watching,
            body.acceptPartyInvite === true,
            normalizeMutedHosts(body.mutedPartyHosts),
            getProfile,
          )
        : {};

    return NextResponse.json(
      {
        success: true,
        historyId,
        levelUp,
        ...presence,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error('保存播放统计失败', err);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 },
    );
  }
}
