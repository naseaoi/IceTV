import type { VideoReview } from '@/lib/types';

type Row = Record<string, any>;
export type SocialFakeState = {
  social: Record<string, Row[]>;
  lists: Row[];
  favorites: Map<string, Map<string, string>>;
  watchTotals: Map<string, number>;
  users: Map<string, string>;
  userAccess: Map<string, Row>;
  videoReviews: Map<
    string,
    { username: string; review: VideoReview; first_published_at: number | null }
  >;
};

export function executeSocial(
  sql: string,
  params: unknown[],
  state: SocialFakeState,
): number | undefined {
  if (sql.startsWith('INSERT INTO user_annual_recaps')) {
    const rows = (state.social.user_annual_recaps ??= []);
    const existing = rows.find(
      (row) => row.username === params[0] && row.year === params[1],
    );
    const row = {
      username: params[0],
      year: params[1],
      time_zone: params[2],
      hide_rhythm: params[3],
      report_json: params[4],
      published_at: existing?.published_at ?? params[5],
      updated_at: params[6],
    };
    if (existing) Object.assign(existing, row);
    else rows.push(row);
    return 1;
  }
  if (sql.startsWith('UPDATE user_annual_recaps')) {
    const row = (state.social.user_annual_recaps ?? []).find(
      (row) =>
        row.username === params[4] &&
        row.year === params[5] &&
        row.published_at === params[6] &&
        row.updated_at === params[7],
    );
    if (!row) return 0;
    Object.assign(row, {
      time_zone: params[0],
      hide_rhythm: params[1],
      report_json: params[2],
      updated_at: params[3],
    });
    return 1;
  }
  if (sql.startsWith('DELETE FROM user_annual_recaps')) {
    const rows = state.social.user_annual_recaps ?? [];
    state.social.user_annual_recaps = rows.filter(
      (row) =>
        row.username !== params[0] ||
        (params.length > 1 && row.year !== params[1]),
    );
    return rows.length - state.social.user_annual_recaps.length;
  }
  if (sql.startsWith('DELETE FROM user_profile_showcase')) {
    const rows = state.social.user_profile_showcase ?? [];
    state.social.user_profile_showcase = rows.filter(
      (row) => row.username !== params[0],
    );
    return rows.length - state.social.user_profile_showcase.length;
  }
  if (sql.startsWith('INSERT INTO user_profile_showcase')) {
    (state.social.user_profile_showcase ??= []).push({
      username: params[0],
      position: params[1],
      favorite_key: params[2],
    });
    return 1;
  }
  const table =
    /(?:INTO|UPDATE|FROM) (user_profiles|user_follows|video_review_likes|video_review_reports|video_review_replies|video_review_reply_reports)\b/.exec(
      sql,
    )?.[1];
  if (!table || sql.startsWith('SELECT')) return undefined;
  const rows = state.social[table];
  if (
    table === 'video_review_replies' ||
    table === 'video_review_reply_reports'
  ) {
    // 此 fake 仅覆盖无回复的旧契约；回复行为由 SQLite 与真实 MySQL 共用契约验证。
    if (
      rows.length === 0 &&
      (sql.startsWith('DELETE') || sql.startsWith('UPDATE'))
    )
      return 0;
  }
  if (sql.startsWith('DELETE')) {
    const before = rows.length;
    state.social[table] = rows.filter((row) => {
      if (table === 'user_profiles') return row.username !== params[0];
      if (sql.includes(' OR '))
        return (
          row[table === 'user_follows' ? 'follower' : 'author'] !== params[0] &&
          row[
            table === 'user_follows'
              ? 'followee'
              : table === 'video_review_likes'
                ? 'liker'
                : 'reporter'
          ] !== params[1]
        );
      if (table === 'user_follows')
        return row.follower !== params[0] || row.followee !== params[1];
      return (
        row.author !== params[0] ||
        row.title_norm !== params[1] ||
        row.year !== params[2] ||
        (params.length > 3 && row.liker !== params[3])
      );
    });
    return before - state.social[table].length;
  }
  if (sql.startsWith('UPDATE user_profiles')) {
    const row = rows.find((row) => row.username === params[params.length - 1]);
    if (!row) return 0;
    let index = 0;
    for (const column of [
      'nickname',
      'nickname_norm',
      'avatar_seed',
      'favorites_public',
      'bio',
      'watch_time_public',
      'guest_visible',
      'updated_at',
    ]) {
      if (sql.includes(`${column} = ?`)) {
        const value = params[index++];
        if (
          column === 'nickname_norm' &&
          rows.some((other) => other !== row && other.nickname_norm === value)
        )
          throw Object.assign(new Error('duplicate nickname'), {
            code: 'ER_DUP_ENTRY',
          });
        row[column] = value;
      }
    }
    return 1;
  }
  if (sql.startsWith('INSERT')) {
    let row: Row;
    if (table === 'user_profiles') {
      row = {
        username: params[0],
        profile_id: params[1],
        nickname: null,
        nickname_norm: null,
        avatar_seed: null,
        favorites_public: 0,
        bio: null,
        watch_time_public: 0,
        guest_visible: 0,
        updated_at: params[params.length - 1],
      };
      if (
        rows.some(
          (other) =>
            other.username === row.username ||
            other.profile_id === row.profile_id,
        )
      )
        return 0;
    } else if (table === 'user_follows') {
      row = { follower: params[0], followee: params[2], created_at: params[1] };
      if (!state.social.user_profiles.some((p) => p.username === row.followee))
        return 0;
    } else {
      const report = table === 'video_review_reports';
      const offset = report ? 4 : 2;
      const target = params.slice(offset, offset + 3);
      if (!state.videoReviews.get(JSON.stringify(target))?.review.is_public)
        return 0;
      row = {
        author: target[0],
        title_norm: target[1],
        year: target[2],
        [report ? 'reporter' : 'liker']: params[0],
        created_at: params[offset - 1],
      };
      if (report) {
        row.reason = params[1];
        row.detail = params[2];
      }
    }
    const keys =
      table === 'user_profiles'
        ? ['username']
        : table === 'user_follows'
          ? ['follower', 'followee']
          : [
              'author',
              'title_norm',
              'year',
              table === 'video_review_likes' ? 'liker' : 'reporter',
            ];
    const existing = rows.find((other) =>
      keys.every((key) => row[key] === other[key]),
    );
    if (existing) {
      if (table === 'video_review_reports') Object.assign(existing, row);
      return 1;
    }
    rows.push(row);
    return 1;
  }
  return undefined;
}

function compareTuple(a: string[], b: string[]): number {
  for (let i = 0; i < a.length; i++) {
    const compared = Buffer.compare(Buffer.from(a[i]), Buffer.from(b[i]));
    if (compared) return compared;
  }
  return 0;
}

export function querySocial(
  sql: string,
  params: unknown[],
  state: SocialFakeState,
): Row[] | undefined {
  // 口味相合度的简化模拟：只按作品身份配对，不复现年份回退与观看状态排除
  if (sql.includes('FROM video_reviews peer')) {
    const reviews = [...state.videoReviews.values()];
    const sameWork = (a: VideoReview, b: VideoReview) =>
      a.title_norm === b.title_norm &&
      (a.year === b.year || a.year === '' || b.year === '');
    if (sql.includes('JOIN video_reviews own')) {
      const [viewer, peer] = params;
      const pairs = reviews.flatMap(({ username, review }) => {
        if (username !== peer || !review.is_public || review.rating == null)
          return [];
        const own = reviews.find(
          (row) =>
            row.username === viewer &&
            row.review.rating != null &&
            sameWork(row.review, review),
        );
        return own ? [Math.abs(review.rating - (own.review.rating ?? 0))] : [];
      });
      return [
        {
          count: pairs.length,
          difference: pairs.length ? pairs.reduce((a, b) => a + b, 0) : null,
        },
      ];
    }
    const [peer, viewer] = params;
    return reviews
      .filter(
        ({ username, review }) =>
          username === peer &&
          review.is_public &&
          (review.rating ?? 0) >= 8 &&
          !reviews.some(
            (row) => row.username === viewer && sameWork(row.review, review),
          ),
      )
      .slice(0, 12)
      .map(({ username, review }) => ({
        username,
        review_json: JSON.stringify(review),
      }));
  }
  if (sql.includes('FROM user_profile_showcase s')) {
    return (state.social.user_profile_showcase ?? [])
      .filter((row) => row.username === params[0])
      .sort((a, b) => a.position - b.position)
      .flatMap((row) => {
        const json = state.favorites
          .get(String(params[0]))
          ?.get(row.favorite_key);
        return json && JSON.parse(json).origin !== 'live'
          ? [{ favorite_key: row.favorite_key, favorite_json: json }]
          : [];
      });
  }
  if (
    sql.startsWith(
      'SELECT favorite_key FROM favorites WHERE username = ? AND BINARY favorite_key IN',
    )
  ) {
    return [...(state.favorites.get(String(params[0])) ?? [])]
      .filter(
        ([key, json]) =>
          params.slice(1).includes(key) && JSON.parse(json).origin !== 'live',
      )
      .map(([key]) => ({ favorite_key: key }));
  }
  if (sql.includes('FROM user_annual_recaps WHERE')) {
    return (state.social.user_annual_recaps ?? [])
      .filter(
        (row) =>
          row.username === params[0] &&
          (params.length === 1 || row.year === params[1]),
      )
      .sort((a, b) => b.year - a.year);
  }
  if (
    sql.startsWith('SHOW INDEX FROM user_follows') ||
    sql.startsWith('SHOW INDEX FROM video_review_replies') ||
    sql.startsWith('SHOW INDEX FROM video_reviews') ||
    sql.startsWith('SHOW INDEX FROM video_review_likes')
  )
    return [
      { Key_name: 'idx_follow_notifications' },
      { Key_name: 'idx_reply_author_recipient' },
      { Key_name: 'idx_review_author_public_time' },
      { Key_name: 'idx_like_notifications' },
    ];
  if (sql.startsWith('SHOW COLUMNS FROM user_profiles'))
    return [{ Field: 'avatar_seed' }];
  if (
    sql.startsWith('SELECT username, role FROM user_access WHERE username IN')
  )
    return params.flatMap((username) => {
      const row = state.userAccess.get(String(username));
      return row ? [{ username: row.username, role: row.role }] : [];
    });
  const profiles = state.social.user_profiles;
  if (
    sql.startsWith(
      'SELECT v.username, v.review_json FROM video_reviews v JOIN user_profiles p',
    )
  )
    return [...state.videoReviews.values()]
      .filter(
        ({ username, review }) =>
          profiles.some(
            (profile) =>
              profile.username === username && profile.profile_id === params[0],
          ) &&
          review.title_norm === params[1] &&
          review.year === params[2] &&
          review.is_public,
      )
      .map(({ username, review }) => ({
        username,
        review_json: JSON.stringify(review),
      }));
  const follows = state.social.user_follows;
  const likes = state.social.video_review_likes;
  const reports = state.social.video_review_reports;
  const identity = (row: Row): string[] => [
    row.author,
    row.title_norm,
    row.year,
  ];
  const targetMatches = (row: Row) => {
    for (let i = 0; i < params.length; i += 3)
      if (compareTuple(identity(row), params.slice(i, i + 3).map(String)) === 0)
        return true;
    return false;
  };
  if (sql.includes('latest_reported_at') || sql.includes(') pending')) {
    const grouped = new Map<string, Row>();
    for (const report of reports) {
      const review = state.videoReviews.get(JSON.stringify(identity(report)));
      if (!review?.review.is_public) continue;
      const key = JSON.stringify(identity(report));
      let row = grouped.get(key);
      if (!row) {
        row = {
          ...report,
          kind: 'review',
          reply_id: '',
          username: review.username,
          review_json: JSON.stringify(review.review),
          ...profiles.find((profile) => profile.username === review.username),
          report_count: 0,
          latest_reported_at: 0,
          spoiler: 0,
          abuse: 0,
          spam: 0,
          illegal: 0,
          other: 0,
        };
        grouped.set(key, row);
      }
      row.report_count++;
      row[report.reason]++;
      row.latest_reported_at = Math.max(
        row.latest_reported_at,
        report.created_at,
      );
    }
    if (sql.includes(') pending')) return [{ count: grouped.size }];
    return [...grouped.values()]
      .filter(
        (row) =>
          !params.length ||
          row.latest_reported_at < Number(params[0]) ||
          (row.latest_reported_at === Number(params[0]) &&
            compareTuple(
              ['review', ...identity(row), ''],
              params.slice(2).map(String),
            ) < 0),
      )
      .sort(
        (a, b) =>
          b.latest_reported_at - a.latest_reported_at ||
          -compareTuple(identity(a), identity(b)),
      )
      .slice(0, 31);
  }
  if (
    sql.startsWith(
      'SELECT r.*, p.profile_id, p.nickname, p.avatar_seed, wt.counted_ms FROM video_review_reports',
    )
  ) {
    return reports
      .filter(targetMatches)
      .sort(
        (a, b) =>
          b.created_at - a.created_at ||
          -compareTuple([a.reporter], [b.reporter]),
      )
      .slice(0, 5)
      .map((row) => ({
        ...row,
        ...profiles.find((profile) => profile.username === row.reporter),
      }));
  }
  if (sql.includes('FROM video_review_replies') && !sql.includes('UNION ALL')) {
    if (state.social.video_review_replies.length === 0)
      return sql.startsWith('SELECT COUNT') ? [{ count: 0 }] : [];
  }
  if (
    sql.includes('FROM video_review_reply_reports') &&
    !sql.includes('UNION ALL')
  ) {
    if (state.social.video_review_reply_reports.length === 0) return [];
  }
  if (sql.includes('ROW_NUMBER()')) {
    const counts = new Map<string, number>();
    return reports
      .filter(targetMatches)
      .sort(
        (a, b) =>
          b.created_at - a.created_at ||
          -compareTuple([a.reporter], [b.reporter]),
      )
      .filter((row) => {
        const key = JSON.stringify(identity(row));
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return count <= 5;
      })
      .map((row) => ({
        ...row,
        ...profiles.find((profile) => profile.username === row.reporter),
      }));
  }
  if (
    sql.includes('FROM video_review_likes') &&
    sql.includes('GROUP BY author')
  ) {
    const counts = new Map<string, Row>();
    for (const row of likes.filter(targetMatches)) {
      const key = JSON.stringify(identity(row));
      const group = counts.get(key) ?? { ...row, count: 0 };
      group.count++;
      counts.set(key, group);
    }
    return [...counts.values()];
  }
  if (sql.includes('LEFT JOIN user_profiles'))
    return [...state.users.keys()]
      .filter((username) => !profiles.some((row) => row.username === username))
      .map((username) => ({ username }));
  if (sql.includes('AS followers'))
    return [
      {
        lists: state.lists.filter(
          (row) =>
            row.username === params[0] &&
            Number(row.is_public) >=
              Number(/AND is_public >= (\d)/.exec(sql)?.[1] ?? 0),
        ).length,
        followers: follows.filter((row) => row.followee === params[1]).length,
        following: follows.filter((row) => row.follower === params[2]).length,
        reviews: [...state.videoReviews.values()].filter(
          (row) => row.username === params[3] && row.review.is_public,
        ).length,
        followed: follows.filter(
          (row) => row.follower === params[4] && row.followee === params[5],
        ).length,
      },
    ];
  if (sql.includes('FROM user_profiles')) {
    if (sql.includes('nickname_norm = ?'))
      return profiles.filter(
        (row) =>
          row.nickname_norm === params[0] &&
          (params.length < 2 || row.username !== params[1]),
      );
    return profiles
      .filter(
        (row) =>
          row[sql.includes('profile_id = ?') ? 'profile_id' : 'username'] ===
          params[0],
      )
      .map((row) => ({
        ...row,
        counted_ms: state.watchTotals.get(row.username) ?? 0,
      }));
  }
  if (sql.includes('FROM user_follows f JOIN video_reviews')) {
    let rows = follows
      .filter((row) => row.follower === params[0])
      .flatMap((f) =>
        [...state.videoReviews.values()]
          .filter(
            (row) =>
              row.username === f.followee &&
              row.review.is_public &&
              (row.first_published_at ?? 0) > f.created_at &&
              (row.first_published_at ?? 0) > Number(params[1]),
          )
          .flatMap((row) => {
            const p = profiles.find((p) => p.username === row.username);
            return p
              ? [
                  {
                    ...row.review,
                    first_published_at: row.first_published_at ?? 0,
                    username: row.username,
                    review_json: JSON.stringify(row.review),
                    profile_id: p.profile_id,
                    nickname: p.nickname,
                    avatar_seed: p.avatar_seed,
                  },
                ]
              : [];
          }),
      );
    let offset = 2;
    for (let i = 0; i < (sql.match(/AND NOT/g) ?? []).length; i++) {
      const target = params.slice(offset, offset + 4);
      rows = rows.filter(
        (row) =>
          ![
            row.profile_id,
            row.title_norm,
            row.year,
            row.first_published_at,
          ].every((part, index) => part === target[index]),
      );
      offset += 4;
    }
    if (sql.includes(' AND p.profile_id = ?')) {
      const target = params.slice(offset, offset + 4);
      rows = rows.filter((row) =>
        [
          row.profile_id,
          row.title_norm,
          row.year,
          row.first_published_at,
        ].every((part, index) => part === target[index]),
      );
      offset += 4;
    }
    if (sql.includes('AND (v.first_published_at < ?')) {
      const time = Number(params[offset]);
      const target = params.slice(offset + 2, offset + 5).map(String);
      rows = rows.filter(
        (row) =>
          row.first_published_at < time ||
          (row.first_published_at === time &&
            compareTuple([row.profile_id, row.title_norm, row.year], target) <
              0),
      );
    } else if (sql.includes(' AND v.first_published_at <= ?'))
      rows = rows.filter(
        (row) => row.first_published_at <= Number(params[offset]),
      );
    else if (sql.includes(' AND v.first_published_at < ?'))
      rows = rows.filter(
        (row) => row.first_published_at < Number(params[offset]),
      );
    if (sql.startsWith('SELECT COUNT(*)')) return [{ count: rows.length }];
    return rows
      .sort(
        (a, b) =>
          b.first_published_at - a.first_published_at ||
          -compareTuple(
            [a.profile_id, a.title_norm, a.year],
            [b.profile_id, b.title_norm, b.year],
          ),
      )
      .slice(0, Number(params.at(-1)));
  }
  if (sql.includes('FROM user_follows')) {
    if (sql.includes('JOIN user_profiles')) {
      const followers = sql.includes('f.followee = ?');
      return follows
        .filter((row) => row[followers ? 'followee' : 'follower'] === params[0])
        .flatMap((row): Row[] => {
          const p = profiles.find(
            (p) => p.username === row[followers ? 'follower' : 'followee'],
          );
          return p ? [{ ...p, created_at: row.created_at }] : [];
        })
        .filter(
          (row) =>
            params.length === 2 ||
            row.created_at < Number(params[1]) ||
            (row.created_at === Number(params[1]) &&
              row.profile_id < String(params[3])),
        )
        .sort(
          (a, b) =>
            b.created_at - a.created_at ||
            (a.profile_id < b.profile_id ? 1 : -1),
        )
        .slice(0, Number(params.at(-1)));
    }
    const rows = follows.filter(
      (row) =>
        row[sql.includes('WHERE followee') ? 'followee' : 'follower'] ===
        params[0],
    );
    return sql.includes('COUNT(*)')
      ? [{ count: rows.length }]
      : rows.map(({ followee, created_at }) => ({ followee, created_at }));
  }
  if (sql.includes('FROM video_review_likes')) {
    if (sql.includes('WHERE liker'))
      return likes
        .filter((row) => row.liker === params[0])
        .map(({ author, title_norm, year, created_at }) => ({
          author,
          title_norm,
          year,
          created_at,
        }));
    const offset = sql.includes('SUM(') ? 1 : 0;
    const rows = likes.filter(
      (row) =>
        row.author === params[offset] &&
        row.title_norm === params[offset + 1] &&
        row.year === params[offset + 2],
    );
    return [
      {
        count: rows.length,
        liked: rows.filter((row) => row.liker === params[0]).length,
      },
    ];
  }
  if (sql.includes('FROM video_review_reports')) {
    if (sql.includes('JOIN video_reviews'))
      return reports
        .flatMap<Row>((row) => {
          const v = state.videoReviews.get(
            JSON.stringify([row.author, row.title_norm, row.year]),
          );
          return v?.review.is_public
            ? [
                {
                  ...row,
                  username: v.username,
                  review_json: JSON.stringify(v.review),
                },
              ]
            : [];
        })
        .sort((a, b) => b.created_at - a.created_at);
    return reports
      .filter((row) => row.reporter === params[0])
      .map(({ author, title_norm, year, reason, detail, created_at }) => ({
        author,
        title_norm,
        year,
        reason,
        detail,
        created_at,
      }));
  }
  return undefined;
}
