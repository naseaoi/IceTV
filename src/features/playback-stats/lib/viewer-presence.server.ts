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

const sessions = new Map<string, ViewerSession>();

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
  for (const [key, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(key);
  }

  const key = JSON.stringify([username, sessionId]);
  const normalizedTitle = normalizeWorkTitle(title);
  if (!watching || !normalizedTitle) {
    sessions.delete(key);
    return null;
  }

  const workKey = JSON.stringify([normalizedTitle, normalizeWorkYear(year)]);
  // 重新插入以保持按最近上报排序，超限时先淘汰最旧的
  sessions.delete(key);
  sessions.set(key, { workKey, username, expiresAt: now + PRESENCE_TTL_MS });

  const viewers = new Set<string>();
  const ownKeys: string[] = [];
  for (const [sessionKey, session] of sessions) {
    if (session.workKey === workKey) viewers.add(session.username);
    if (session.username === username) ownKeys.push(sessionKey);
  }
  for (const staleKey of ownKeys.slice(0, -MAX_SESSIONS_PER_USER)) {
    sessions.delete(staleKey);
  }
  return viewers.size;
}
