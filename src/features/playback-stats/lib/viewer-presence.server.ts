import 'server-only';

import { normalizeWorkTitle, normalizeWorkYear } from '@/lib/work-identity';

// 上报间隔为 60 秒，容忍一次丢失
const PRESENCE_TTL_MS = 150_000;
// 会话 ID 由客户端生成，限制单账号条数以防占满内存
const MAX_SESSIONS_PER_USER = 5;

type ViewerSession = {
  workKey: string;
  username: string;
  expiresAt: number;
};

type Listener = (viewers: ReadonlySet<string>) => void;
type Subscription = {
  listeners: Set<Listener>;
  timer?: NodeJS.Timeout;
};

// 上报与 SSE 属于不同路由 bundle，记录与订阅都须跨模块共享。
const shared = globalThis as typeof globalThis & {
  viewerPresence?: {
    sessions: Map<string, ViewerSession>;
    subscriptions: Map<string, Subscription>;
  };
};
const { sessions, subscriptions } = (shared.viewerPresence ??= {
  sessions: new Map<string, ViewerSession>(),
  subscriptions: new Map<string, Subscription>(),
});

export function viewerWorkKey({
  title,
  year,
}: {
  title: string;
  year: string;
}) {
  const normalized = normalizeWorkTitle(title);
  return normalized
    ? JSON.stringify([normalized, normalizeWorkYear(year)])
    : '';
}

function refresh(workKey: string, now: number) {
  const viewers = new Set<string>();
  let expires = Infinity;
  for (const [key, session] of sessions) {
    if (session.workKey !== workKey) continue;
    if (session.expiresAt <= now) sessions.delete(key);
    else {
      viewers.add(session.username);
      expires = Math.min(expires, session.expiresAt);
    }
  }
  const group = subscriptions.get(workKey);
  if (group) {
    clearTimeout(group.timer);
    if (expires !== Infinity) {
      group.timer = setTimeout(
        () => refresh(workKey, Date.now()),
        expires - now,
      );
      group.timer.unref?.();
    }
    for (const listener of group.listeners) listener(viewers);
  }
  return viewers.size;
}

export function subscribeViewers(workKey: string, listener: Listener) {
  let group = subscriptions.get(workKey);
  if (!group) {
    group = { listeners: new Set() };
    subscriptions.set(workKey, group);
  }
  group.listeners.add(listener);
  refresh(workKey, Date.now());
  return () => {
    group.listeners.delete(listener);
    if (!group.listeners.size) {
      clearTimeout(group.timer);
      subscriptions.delete(workKey);
    }
  };
}

export function updateViewerPresence({
  username,
  sessionId,
  title,
  year,
  watching,
  now = Date.now(),
}: {
  username: string;
  sessionId: string;
  title: string;
  year: string;
  watching: boolean;
  now?: number;
}): number | null {
  const reported = viewerWorkKey({ title, year });
  const changed = new Set<string>();
  const key = JSON.stringify([username, sessionId]);
  const ownKeys: string[] = [];
  for (const [id, session] of sessions) {
    // 迟到的撤下只针对它上报的作品，不影响同一页面已换看的作品
    if (
      session.expiresAt <= now ||
      (id === key && (watching || session.workKey === reported))
    ) {
      sessions.delete(id);
      changed.add(session.workKey);
    } else if (session.username === username) ownKeys.push(id);
  }
  const workKey = watching && reported;
  if (workKey) {
    // Map 按最近上报排序，超限先淘汰最旧的。
    if (ownKeys.length >= MAX_SESSIONS_PER_USER) {
      changed.add(sessions.get(ownKeys[0])!.workKey);
      sessions.delete(ownKeys[0]);
    }
    sessions.set(key, { workKey, username, expiresAt: now + PRESENCE_TTL_MS });
    changed.delete(workKey);
  }
  for (const old of changed) if (subscriptions.has(old)) refresh(old, now);
  return workKey ? refresh(workKey, now) : null;
}
