import type { ListPlan } from '@/features/lists/lib/list-storage';
import type { PartyStatsContext, WatchPartySummary } from '@/lib/types';
import { normalizeUsername } from '@/lib/username';

type Dialect = 'sqlite' | 'mysql';

export function partyStatsSchema(dialect: Dialect) {
  const mysql = dialect === 'mysql';
  const suffix = mysql
    ? ' ENGINE=InnoDB CHARACTER SET utf8mb4 COLLATE utf8mb4_bin'
    : '';
  // 同伴表联合主键共 767 字符，utf8mb4 下不超过 InnoDB 的 3072 字节。
  const identity = `username VARCHAR(191) NOT NULL, room_id VARCHAR(32) NOT NULL,
    title_norm VARCHAR(500) NOT NULL, year VARCHAR(32) NOT NULL`;
  return [
    `CREATE TABLE IF NOT EXISTS watch_party_stats (
      ${identity}, title VARCHAR(300) NOT NULL,
      is_host INTEGER NOT NULL, max_members INTEGER NOT NULL,
      watch_ms BIGINT NOT NULL, message_count BIGINT NOT NULL,
      joined_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
      PRIMARY KEY (username, room_id, title_norm, year)
    )${suffix}`,
    `CREATE TABLE IF NOT EXISTS watch_party_companions (
      ${identity}, companion_id VARCHAR(12) NOT NULL,
      watch_ms BIGINT NOT NULL, joined_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
      PRIMARY KEY (username, room_id, title_norm, year, companion_id)
      ${mysql ? ', KEY idx_party_companion (companion_id)' : ''}
    )${suffix}`,
    ...(mysql
      ? []
      : [
          'CREATE INDEX IF NOT EXISTS idx_party_companion ON watch_party_companions (companion_id)',
        ]),
  ];
}

export function* partyStatsWrite(
  dialect: Dialect,
  username: string,
  stats: PartyStatsContext,
  increment: number | 'message',
): ListPlan<void> {
  const mysql = dialect === 'mysql';
  const incoming = (column: string) =>
    mysql ? `VALUES(${column})` : `excluded.${column}`;
  const max = mysql ? 'GREATEST' : 'MAX';
  const min = mysql ? 'LEAST' : 'MIN';
  const conflict = mysql
    ? 'ON DUPLICATE KEY UPDATE'
    : 'ON CONFLICT DO UPDATE SET';
  const addTime = `watch_ms = watch_ms + ${incoming('watch_ms')},
    joined_at = ${min}(joined_at, ${incoming('joined_at')}), last_at = ${max}(last_at, ${incoming('last_at')})`;
  const identity = [
    normalizeUsername(username),
    stats.roomId,
    stats.titleNorm,
    stats.year,
  ];
  yield {
    sql: `INSERT INTO watch_party_stats
      (username, room_id, title_norm, year, title, is_host, max_members, watch_ms, message_count, joined_at, last_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${conflict}
      is_host = ${max}(is_host, ${incoming('is_host')}), max_members = ${max}(max_members, ${incoming('max_members')}),
      message_count = message_count + ${incoming('message_count')}, ${addTime}`,
    params: [
      ...identity,
      stats.title,
      Number(stats.isHost),
      stats.maxMembers,
      increment === 'message' ? 0 : increment,
      Number(increment === 'message'),
      stats.joinedAt,
      stats.lastAt,
    ],
  };
  if (increment === 'message' || !stats.companionIds.length) return;
  // 仅写仍存在的资料，防止末次上报重建已删账号的关联。
  yield {
    sql: `INSERT INTO watch_party_companions
      (username, room_id, title_norm, year, companion_id, watch_ms, joined_at, last_at)
      SELECT ?, ?, ?, ?, profile_id, ?, ?, ? FROM user_profiles
      WHERE profile_id IN (${stats.companionIds.map(() => '?').join(',')}) ${conflict} ${addTime}`,
    params: [
      ...identity,
      increment,
      stats.joinedAt,
      stats.lastAt,
      ...stats.companionIds,
    ],
  };
}

export function* deletePartyStats(username: string): ListPlan<void> {
  for (const sql of [
    'DELETE FROM watch_party_companions WHERE companion_id = (SELECT profile_id FROM user_profiles WHERE username = ?)',
    'DELETE FROM watch_party_companions WHERE username = ?',
    'DELETE FROM watch_party_stats WHERE username = ?',
  ])
    yield { sql, params: [username] };
}

export function* partySummary(
  username: string,
  start: number,
  end: number,
): ListPlan<WatchPartySummary> {
  const params = [normalizeUsername(username), start, end];
  const range = 'username = ? AND joined_at >= ? AND joined_at < ?';
  const [total] = yield {
    sql: `SELECT COUNT(DISTINCT room_id) AS rooms,
      COUNT(DISTINCT CASE WHEN is_host = 1 THEN room_id END) AS hosted,
      SUM(watch_ms) AS duration, SUM(message_count) AS messages, MAX(max_members) AS members
      FROM watch_party_stats WHERE ${range}`,
    params,
  };
  const works = yield {
    sql: `SELECT MIN(title) AS title, year, SUM(watch_ms) AS duration
      FROM watch_party_stats WHERE ${range} AND watch_ms > 0
      GROUP BY title_norm, year ORDER BY duration DESC, title_norm, year LIMIT 5`,
    params,
  };
  const companions = yield {
    sql: `SELECT c.companion_id, p.nickname, p.avatar_seed, SUM(c.watch_ms) AS duration, COUNT(DISTINCT c.room_id) AS rooms
      FROM watch_party_companions c JOIN user_profiles p ON p.profile_id = c.companion_id
      WHERE c.${range} GROUP BY c.companion_id, p.nickname, p.avatar_seed
      ORDER BY duration DESC, c.companion_id LIMIT 5`,
    params,
  };
  return {
    roomCount: Number(total.rooms),
    hostedRoomCount: Number(total.hosted),
    watchMs: Number(total.duration),
    messageCount: Number(total.messages),
    maxMembers: Number(total.members),
    topWorks: works.map((row) => ({
      title: String(row.title),
      year: String(row.year),
      watchMs: Number(row.duration),
    })),
    topCompanions: companions.map((row) => ({
      profileId: String(row.companion_id),
      nickname: row.nickname as string | null,
      avatarSeed: row.avatar_seed as string | null,
      watchMs: Number(row.duration),
      roomCount: Number(row.rooms),
    })),
  };
}
