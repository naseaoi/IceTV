import 'server-only';

import { unstable_rethrow } from 'next/navigation';
import { type NextRequest, NextResponse } from 'next/server';

import {
  type ActiveUserInfo,
  isGuardFailure,
  requireActiveUser,
  requireAdmin,
} from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';
import { NO_STORE_HEADERS } from '@/lib/http-cache';
import { normalizeUsername } from '@/lib/username';

import { invalid, PartyError, partyHub, partyObject } from './party-hub.server';

// 广场、在看人数与邀请都不涉及成人源
async function listableSources(
  user: ActiveUserInfo,
  config: Awaited<ReturnType<typeof getConfigForRead>>,
) {
  const sites = await getAvailableApiSites(
    user.username,
    config,
    user.userAccess,
  );
  const sources = new Set(sites.map((site) => site.key));
  for (const site of config.SourceConfig)
    if (site.nsfw) sources.delete(site.key);
  return sources;
}

function stream(
  request: NextRequest,
  id: string,
  username: string,
  watching?: {
    sources: ReadonlySet<string>;
    nickname: string | null;
  },
) {
  const params = new URL(request.url).searchParams;
  const encoder = new TextEncoder();
  let cancel: () => void;
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        let stopped = false;
        let disconnect: ((reason?: 'unauthorized') => void) | undefined;
        let timer: NodeJS.Timeout;
        let checking = false;
        let ticks = 0;
        // 流可能已由运行时关闭，重复关闭会抛错
        const settle = (close: () => void) => {
          try {
            close();
          } catch {
            // 已关闭
          }
        };
        function finish() {
          if (stopped) return;
          stopped = true;
          clearInterval(timer);
          request.signal.removeEventListener('abort', abort);
          disconnect?.();
        }
        function abort() {
          if (stopped) return;
          finish();
          settle(() => controller.close());
        }
        function send(event: string, data: unknown) {
          if (stopped || request.signal.aborted) return false;
          if ((controller.desiredSize ?? 0) <= 0) {
            finish();
            settle(() => controller.error(new Error('观影室连接积压')));
            return false;
          }
          const frame = encoder.encode(
            `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
          );
          try {
            controller.enqueue(frame);
          } catch {
            // 连接已断但 abort 尚未送达；抛出会中断对同房其他成员的广播
            abort();
            return false;
          }
          if (event === 'closed') abort();
          return true;
        }
        if (watching && !watching.nickname) params.delete('accept');
        const channel = watching
          ? partyHub.watch(id, username, params, watching.sources, send, abort)
          : undefined;
        disconnect =
          channel?.disconnect ??
          partyHub.connect(id, params.get('room'), params.get('session'), send);
        cancel = finish;
        // 首包可能在连接登记返回清理函数前就写入失败。
        if (stopped) return disconnect();
        timer = setInterval(async () => {
          if (channel) channel.heartbeat();
          else send('ping', { serverNow: Date.now() });
          if (stopped || ++ticks % 3 || checking) return;
          checking = true;
          try {
            const guard = await requireActiveUser(request);
            if (stopped) return;
            if (isGuardFailure(guard) || guard.username !== username) {
              if (channel) abort();
              else disconnect?.('unauthorized');
              return;
            }
            const config = await getConfigForRead();
            if (stopped) return;
            if (!config.SiteConfig.EnableWatchParty) partyHub.disable();
            else if (channel) {
              const sources = await listableSources(guard, config);
              if (!stopped) channel.refresh(sources);
            }
          } catch (error) {
            unstable_rethrow(error);
            if (channel) abort();
            else disconnect?.('unauthorized');
          } finally {
            checking = false;
          }
        }, 20_000);
        timer.unref?.();
        request.signal.addEventListener('abort', abort, { once: true });
        if (request.signal.aborted) abort();
      },
      cancel() {
        cancel();
      },
    },
    { highWaterMark: 64 },
  );
  return new Response(body, {
    headers: {
      ...NO_STORE_HEADERS,
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function handleParty(
  request: NextRequest,
  operation:
    | 'create'
    | 'join'
    | 'action'
    | 'events'
    | 'watching'
    | 'rooms'
    | 'close',
) {
  try {
    const guard = await (operation === 'close'
      ? requireAdmin(request)
      : requireActiveUser(request));
    if (isGuardFailure(guard)) {
      if (operation === 'close' && guard.response.status === 403)
        throw new PartyError(403, 'FORBIDDEN', '权限不足');
      throw new PartyError(guard.response.status, 'UNAUTHORIZED', '请重新登录');
    }
    const config = await getConfigForRead();
    if (!config.SiteConfig.EnableWatchParty) {
      partyHub.disable();
      throw new PartyError(403, 'PARTY_DISABLED', '观影室未开启');
    }
    const profile = await db.ensureUserProfile(
      normalizeUsername(guard.username),
    );
    if (operation === 'watching') {
      return stream(request, profile.profile_id, guard.username, {
        sources: await listableSources(guard, config),
        nickname: profile.nickname,
      });
    }
    if (operation === 'rooms') {
      const sources = await listableSources(guard, config);
      return NextResponse.json(
        { rooms: partyHub.list(profile.profile_id, sources) },
        { headers: NO_STORE_HEADERS },
      );
    }
    if (!profile.nickname)
      throw new PartyError(403, 'NICKNAME_REQUIRED', '请先设置昵称');
    const user = {
      id: profile.profile_id,
      nickname: profile.nickname,
      avatar: profile.avatar_seed,
    };
    if (operation === 'events') return stream(request, user.id, guard.username);
    const body = partyObject(await request.json().catch(invalid));
    if (operation === 'close') {
      const title = partyHub.closeByCode(body.code);
      console.warn('管理员关闭观影室', { operator: guard.username, title });
      return NextResponse.json(
        { success: true },
        { headers: NO_STORE_HEADERS },
      );
    }
    const sources = new Set<string>();
    if (operation !== 'action' || body.action === 'playback') {
      for (const site of await getAvailableApiSites(
        guard.username,
        config,
        guard.userAccess,
      ))
        sources.add(site.key);
    }
    const result =
      operation === 'create'
        ? partyHub.create(user, body.playback, sources)
        : operation === 'join'
          ? partyHub.join(user, body.code, body.password, sources)
          : partyHub.action(user.id, body, sources);
    if (
      operation === 'action' &&
      body.action === 'message' &&
      typeof body.roomId === 'string'
    ) {
      const stats = partyHub.stats(user.id, body.roomId);
      if (stats) {
        try {
          await db.recordPartyMessage(normalizeUsername(guard.username), stats);
        } catch (error) {
          unstable_rethrow(error);
          console.warn('观影室消息统计失败', error);
        }
      }
    }
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    unstable_rethrow(error);
    // 全局 hub 抛出的错误可能来自另一条路由的 bundle。
    const known =
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === 'PartyError';
    if (!known) console.error('观影室请求失败', { operation, error });
    const failure = known
      ? (error as PartyError)
      : new PartyError(500, 'INTERNAL_ERROR', '观影室操作失败，请稍后重试');
    return NextResponse.json(
      {
        error: failure.message,
        code: failure.code,
        ...(operation === 'action' ? { serverNow: Date.now() } : {}),
      },
      { status: failure.status, headers: NO_STORE_HEADERS },
    );
  }
}
