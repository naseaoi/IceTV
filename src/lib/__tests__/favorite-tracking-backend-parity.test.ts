/** @jest-environment node */

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import {
  buildFavoriteUpdateMessage,
  favoriteMessageQueries,
} from '@/features/favorites/lib/favorite-tracking';
import { CATALOG_BIND_SNAPSHOT } from '@/features/favorites/lib/library-mutations';
import { assertTrackingCalendar } from '@/lib/__tests__/__fixtures__/tracking-calendar-contract';
import {
  buildRefreshedFavorite,
  buildRefreshedPlayRecord,
} from '@/lib/cron/metadata-refresh';
import { MySqlStorage } from '@/lib/mysql.db';
import { LocalSqliteStorage } from '@/lib/sqlite.db';
import type { Favorite, SearchResult } from '@/lib/types';

installCryptoPolyfill();
const liveUrl = process.env.MYSQL_TEST_URL;
const base: Favorite = {
  title: '收藏剧集',
  year: '2026',
  source_name: '源',
  cover: '',
  total_episodes: 10,
  save_time: 1,
  origin: 'vod',
};

function lines(first: number, second: number): SearchResult {
  return {
    id: '1',
    source: 'giri',
    source_name: '源',
    title: base.title,
    year: base.year,
    poster: '',
    episodes_titles: [],
    episodes: Array.from({ length: first + second }, (_, i) => `ep-${i}`),
    episode_group_kind: 'lines',
    episode_groups: [
      { label: '繁中', count: first },
      { label: '简中', count: second },
    ],
  };
}

it('分季收藏按总集数刷新，空详情保留原集数', () => {
  const detail = lines(12, 11);
  expect(
    buildRefreshedFavorite(
      base,
      { ...detail, episode_group_kind: 'seasons' },
      100,
    ).total_episodes,
  ).toBe(23);
  expect(
    buildRefreshedFavorite(
      base,
      { ...detail, episodes: [], episodes_titles: ['1'] },
      100,
    ).total_episodes,
  ).toBe(10);
});

for (const backend of ['sqlite', 'mysql'] as const) {
  (backend === 'mysql' && !liveUrl ? describe.skip : describe)(
    `${backend} 收藏追更契约`,
    () => {
      let storage: LocalSqliteStorage | MySqlStorage;
      let user: string;
      beforeAll(() => {
        storage =
          backend === 'sqlite'
            ? new LocalSqliteStorage(':memory:')
            : new MySqlStorage(liveUrl!);
      });
      beforeEach(() => {
        user = `favorite-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      });
      afterAll(async () => {
        if (backend === 'mysql')
          await (
            storage as unknown as { pool: { end(): Promise<void> } }
          ).pool.end();
      });

      it('未知集数立即入选，首次有效刷新静默建立基线，之后增长才提醒', async () => {
        const key = 'giri+1';
        await storage.saveMergedFavorite(user, key, {
          ...base,
          total_episodes: 0,
          metadata_checked_at: Date.now(),
        });
        const unknown = (await storage.getFavorite(user, key))!;
        expect(unknown.metadata_checked_at).toBeUndefined();
        expect(
          (await storage.getStaleFavoritePage(user, Date.now(), 3600000, 10))
            .items,
        ).toHaveLength(1);
        const empty = buildRefreshedFavorite(unknown, lines(0, 0), 100);
        expect(empty.total_episodes).toBe(0);
        const first = buildRefreshedFavorite(
          { ...empty, update_message_read_episodes: 0 },
          lines(12, 11),
          200,
        );
        expect(first).toMatchObject({
          total_episodes: 12,
          update_baseline_episodes: 12,
        });
        expect(first.update_message_read_episodes).toBeUndefined();
        expect(first.update_detected_at).toBeUndefined();
        await storage.setFavorite(user, key, first);
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
        ).toBe(0);
        await storage.setFavorite(
          user,
          key,
          buildRefreshedFavorite(first, lines(13, 12), 300),
        );
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).items[0],
        ).toMatchObject({ fromEpisodes: 12, toEpisodes: 13 });
      });

      it('未知收藏重存单集时同步初始化基线，单集增长仍提醒', async () => {
        const key = 'giri+1';
        await storage.saveMergedFavorite(user, key, {
          ...base,
          total_episodes: 0,
        });
        await storage.saveMergedFavorite(user, key, {
          ...base,
          total_episodes: 1,
        });
        const first = (await storage.getFavorite(user, key))!;
        expect(first).toMatchObject({
          total_episodes: 1,
          update_baseline_episodes: 1,
        });
        await storage.setFavorite(
          user,
          key,
          buildRefreshedFavorite(first, lines(2, 1), 100),
        );
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).items[0],
        ).toMatchObject({ fromEpisodes: 1, toEpisodes: 2 });
      });

      it.each([
        [11, 12, 12],
        [12, 11, 12],
        [0, 11, 0],
        [12, 15.5, 23],
        [12, null, 23],
      ])(
        '删除记录时收藏 %i、组内总数 %s，接管总数为 %i',
        async (favoriteTotal, groupTotal, expected) => {
          const key = 'giri+1';
          await storage.setFavorite(user, key, {
            ...base,
            total_episodes: favoriteTotal,
            update_baseline_episodes: 8,
            update_message_read_episodes: 9,
            metadata_checked_at: 50,
          });
          await storage.setPlayRecord(user, key, {
            ...base,
            index: 15,
            group_index: 3,
            group_total: groupTotal as number,
            total_episodes: 23,
            play_time: 0,
            total_time: 100,
          });
          await storage.deletePlayRecord(user, key);
          const reset = (await storage.getFavorite(user, key))!;
          expect(reset).toMatchObject({
            total_episodes: expected,
            update_baseline_episodes: expected,
            metadata_checked_at: 50,
          });
          expect(reset.update_message_read_episodes).toBeUndefined();
          const same = buildRefreshedFavorite(reset, lines(12, 11), 100);
          await storage.setFavorite(user, key, same);
          expect(
            (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
          ).toBe(0);
          await storage.setFavorite(
            user,
            key,
            buildRefreshedFavorite(same, lines(13, 11), 200),
          );
          expect(
            (await storage.getFavoriteUpdateMessagePage(user, 10)).items[0],
          ).toMatchObject({ fromEpisodes: 12, toEpisodes: 13 });
        },
      );

      if (backend === 'mysql') {
        it('同用户批量修改收藏状态与删除播放记录并发执行时保留双方写入', async () => {
          const key = 'giri+1';
          await storage.saveMergedFavorite(user, key, base);
          for (let i = 0; i < 8; i++) {
            const total = 11 + i;
            const watchStatus = i % 2 ? 'watching' : 'planned';
            await storage.setPlayRecord(user, key, {
              ...base,
              total_episodes: total,
              index: 1,
              play_time: 0,
              total_time: 100,
            });
            await Promise.all([
              storage.batchFavorites(user, {
                action: 'set-status',
                target: { keys: [key] },
                watchStatus,
              }),
              storage.deletePlayRecord(user, key),
            ]);
            expect(await storage.getFavorite(user, key)).toMatchObject({
              watch_status: watchStatus,
              total_episodes: total,
              update_baseline_episodes: total,
            });
            expect(await storage.getPlayRecord(user, key)).toBeNull();
          }
        });
      }

      it('跨源去重删除旧键时也按播放记录进度重建收藏基线', async () => {
        const record = {
          ...base,
          index: 2,
          total_episodes: 12,
          play_time: 0,
          total_time: 100,
        };
        await storage.setFavorite(user, 'old+1', {
          ...base,
          update_baseline_episodes: 8,
        });
        await storage.setPlayRecord(user, 'old+1', record);
        await storage.setPlayRecord(user, 'new+2', record);
        expect(await storage.deduplicatePlayRecords(user, 'new+2')).toEqual([
          'old+1',
        ]);
        expect(await storage.getFavorite(user, 'old+1')).toMatchObject({
          total_episodes: 12,
          update_baseline_episodes: 12,
        });
      });

      it('历史合计按最长线路收敛，短线路追平后仅新集触发提醒', async () => {
        let favorite: Favorite = {
          ...base,
          total_episodes: 23,
          update_baseline_episodes: 19,
          update_message_read_episodes: 23,
          update_detected_at: 50,
        };
        for (const second of [11, 12]) {
          favorite = buildRefreshedFavorite(
            favorite,
            lines(12, second),
            100 + second,
          );
          expect(favorite).toMatchObject({
            total_episodes: 12,
            update_baseline_episodes: 12,
            update_message_read_episodes: 12,
          });
          await storage.setFavorite(user, 'giri+1', favorite);
          expect(
            (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
          ).toBe(0);
        }
        await storage.setFavorite(
          user,
          'giri+1',
          buildRefreshedFavorite(favorite, lines(13, 12), 200),
        );
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).items,
        ).toEqual([
          expect.objectContaining({ fromEpisodes: 12, toEpisodes: 13 }),
        ]);
      });

      it.each(['单条', '批量', '全部'])(
        '%s删除仅重置实际删除记录对应的源站点播收藏',
        async (mode) => {
          const unread = {
            ...base,
            update_baseline_episodes: 8,
            update_message_read_episodes: 9,
            update_detected_at: 100,
          };
          const record = { ...base, index: 1, play_time: 0, total_time: 100 };
          const key = 'giri+1';
          const missing = 'giri+missing';
          for (const id of [key, 'giri+2', 'douban+3', 'live+4', missing]) {
            await storage.setFavorite(
              user,
              id,
              id === 'live+4' ? { ...unread, origin: 'live' } : unread,
            );
            if (id !== missing) await storage.setPlayRecord(user, id, record);
          }
          await storage.setPlayRecord(`${user}-other`, missing, record);
          if (mode === '单条') {
            await storage.deletePlayRecord(user, missing);
            await storage.deletePlayRecord(user, key);
          } else if (mode === '批量') {
            await storage.deletePlayRecords(user, [
              key,
              key,
              'giri+2',
              missing,
              'douban+3',
              'live+4',
            ]);
          } else {
            await storage.deleteAllPlayRecords(user);
          }
          expect(await storage.getPlayRecord(user, key)).toBeNull();
          const favorite = (await storage.getFavorite(user, key))!;
          expect(favorite.update_baseline_episodes).toBe(10);
          expect(favorite.update_message_read_episodes).toBeUndefined();
          expect(
            (await storage.getFavorite(user, 'giri+2'))
              ?.update_baseline_episodes,
          ).toBe(mode === '单条' ? 8 : 10);
          for (const id of ['douban+3', 'live+4', missing]) {
            expect(await storage.getFavorite(user, id)).toMatchObject({
              update_baseline_episodes: 8,
              update_message_read_episodes: 9,
            });
          }
          expect(
            (await storage.getFavoriteUpdateMessagePage(user, 10)).items,
          ).toEqual([expect.objectContaining({ recordKey: missing })]);
          await storage.setFavorite(
            user,
            key,
            buildRefreshedFavorite(favorite, lines(11, 10), 200),
          );
          expect(
            (await storage.getFavoriteUpdateMessagePage(user, 10)).items[0],
          ).toMatchObject({ recordKey: key, fromEpisodes: 10, toEpisodes: 11 });
        },
      );

      it('删线路后收藏与播放记录已读语义保持一致，后续新增再次提醒', async () => {
        const detail: SearchResult = {
          id: '1',
          source: 'source',
          source_name: '源',
          title: base.title,
          year: base.year,
          poster: '',
          episodes_titles: [],
          episodes: Array.from({ length: 12 }, (_, i) => `ep-${i}`),
          episode_groups: [{ label: '保留线路', count: 12 }],
        };
        const favorite = buildRefreshedFavorite(
          {
            ...base,
            total_episodes: 24,
            update_baseline_episodes: 24,
            update_message_read_episodes: 24,
          },
          detail,
          100,
        );
        const record = buildRefreshedPlayRecord(
          {
            ...base,
            index: 15,
            total_episodes: 24,
            group_index: 3,
            group_total: 12,
            group_label: '保留线路',
            update_baseline_group_total: 10,
            update_message_read_group_total: 12,
            play_time: 600,
            total_time: 1500,
          },
          detail,
          100,
        );
        await storage.setFavorite(user, 'source+favorite', favorite);
        await storage.setPlayRecord(user, 'source+played', record);
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
        ).toBe(0);
        expect(
          (await storage.getUnreadTrackingPlayRecordPage(user, 10)).total,
        ).toBe(0);
        const grown = {
          ...detail,
          episodes: [...detail.episodes, 'ep-13'],
          episode_groups: [{ label: '保留线路', count: 13 }],
        };
        await storage.setFavorite(
          user,
          'source+favorite',
          buildRefreshedFavorite(favorite, grown, 200),
        );
        await storage.setPlayRecord(
          user,
          'source+played',
          buildRefreshedPlayRecord(record, grown, 200),
        );
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).items,
        ).toEqual([
          expect.objectContaining({ fromEpisodes: 12, toEpisodes: 13 }),
        ]);
        const page = await storage.getUnreadTrackingPlayRecordPage(user, 10);
        expect(page.total).toBe(1);
        expect(page.items['source+played']).toMatchObject({
          index: 3,
          group_total: 13,
        });
      });

      it('收藏追更开关与周历、消息计数及已读共用契约', async () => {
        await assertTrackingCalendar(storage);
      });

      it('追更设置在重存、状态修改、目录合并与绑定时保留', async () => {
        await storage.setFavorite(user, 'source+1', {
          ...base,
          tracking_enabled: false,
          update_message_read_episodes: 11,
          total_episodes: 12,
          update_baseline_episodes: 10,
          update_detected_at: 100,
        });
        const snapshot = (
          await storage.getStaleFavoritePage(user, Date.now(), 1, 10)
        ).items[0].snapshot;
        await storage.saveMergedFavorite(user, 'source+1', {
          ...base,
          tracking_enabled: true,
          watch_status: 'watching',
        });
        await storage.saveMergedFavorite(user, 'douban+2', {
          ...base,
          tracking_enabled: true,
        });
        await storage.batchFavorites(user, {
          action: 'set-status',
          target: { keys: ['source+1'] },
          watchStatus: 'completed',
        });
        expect(await storage.getFavorite(user, 'source+1')).toMatchObject({
          tracking_enabled: false,
          watch_status: 'completed',
          update_message_read_episodes: 11,
          update_baseline_episodes: 10,
        });
        await storage.setFavoriteTracking(user, 'source+1', true);
        expect(
          await storage.setFavoriteIfUnchanged(
            user,
            'source+1',
            { ...base, tracking_enabled: false },
            snapshot,
          ),
        ).toBe(false);
        expect(
          (await storage.getFavorite(user, 'source+1'))?.tracking_enabled,
        ).toBe(true);
        const catalog = { ...base, title: '目录作品', tracking_enabled: false };
        await storage.setFavorite(user, 'douban+3', catalog);
        await storage.saveMergedFavorite(user, 'source+bound', {
          ...catalog,
          tracking_enabled: undefined,
          total_episodes: 3,
          [CATALOG_BIND_SNAPSHOT]: { key: 'douban+3', snapshot: catalog },
        } as Favorite);
        expect(await storage.getFavorite(user, 'source+bound')).toMatchObject({
          tracking_enabled: false,
          update_baseline_episodes: 3,
        });
        expect(await storage.getFavorite(user, 'douban+3')).toBeNull();
      });

      it('新增收藏建立基线，重存与目录合并保留基线，缺基线旧收藏不回灌', async () => {
        await storage.saveMergedFavorite(user, 'source+1', {
          ...base,
          update_baseline_episodes: 0,
          update_detected_at: 123,
        });
        expect(await storage.getFavorite(user, 'source+1')).toMatchObject({
          update_baseline_episodes: 10,
        });
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
        ).toBe(0);
        await storage.setFavorite(user, 'source+1', {
          ...base,
          total_episodes: 12,
          metadata_checked_at: 88,
          update_baseline_episodes: 10,
          update_detected_at: 100,
        });
        await storage.saveMergedFavorite(user, 'source+1', {
          ...base,
          total_episodes: 23,
          metadata_checked_at: 999,
          update_baseline_episodes: 12,
        });
        await storage.saveMergedFavorite(user, 'douban+2', base);
        expect(await storage.getFavorite(user, 'source+1')).toMatchObject({
          total_episodes: 12,
          metadata_checked_at: 88,
        });
        expect(await storage.getFavorite(user, 'source+1')).toMatchObject({
          update_baseline_episodes: 10,
          update_detected_at: 100,
        });
        await storage.setFavorite(user, 'source+old', {
          ...base,
          title: '旧收藏',
          update_detected_at: 200,
        });
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
        ).toBe(1);
      });

      it('分页、计数、源站范围与同键播放排除一致', async () => {
        const unread = {
          ...base,
          update_baseline_episodes: 8,
          update_detected_at: 100,
        };
        for (const [key, value] of Object.entries({
          'source+a': unread,
          'source+b': unread,
          'source+legacy-vod': { ...unread, origin: undefined },
          'source+read': { ...unread, update_baseline_episodes: 10 },
          'source+missing': { ...unread, update_baseline_episodes: undefined },
          'source+null': {
            ...unread,
            update_baseline_episodes: null as unknown as number,
          },
          'source+string': {
            ...unread,
            update_baseline_episodes: 'bad' as unknown as number,
          },
          'source+fraction': { ...unread, total_episodes: 10.5 },
          'source+zero-time': { ...unread, update_detected_at: 0 },
          'douban+1': unread,
          'bangumi+2': unread,
          'source+live': { ...unread, origin: 'live' as const },
          'source+played': unread,
          'source+disabled': { ...unread, tracking_enabled: false },
        }))
          await storage.setFavorite(user, key, value);
        await storage.setPlayRecord(user, 'source+played', {
          ...base,
          index: 1,
          play_time: 0,
          total_time: 100,
          tracking_enabled: false,
        });
        const first = await storage.getFavoriteUpdateMessagePage(user, 2);
        expect(first.total).toBe(3);
        expect(first.items.map((item) => item.recordKey)).toEqual([
          'source+legacy-vod',
          'source+b',
        ]);
        const second = await storage.getFavoriteUpdateMessagePage(user, 2, {
          createdAt: 100,
          key: 'favorite-tracking:source+b',
        });
        expect(second.items.map((item) => item.recordKey)).toEqual([
          'source+a',
        ]);
        expect(second.total).toBe(3);
        expect(
          (
            await storage.getFavoriteUpdateMessagePage(user, 20, {
              createdAt: 100,
              key: 'tracking:source+a',
            })
          ).items,
        ).toHaveLength(3);
        expect(
          (
            await storage.getFavoriteUpdateMessagePage(user, 20, {
              createdAt: 100,
              key: 'announcement:a',
            })
          ).items,
        ).toHaveLength(0);
      });

      it('千条收藏摘要只扫描当前用户并以主键关联播放记录', async () => {
        for (let i = 0; i < 1000; i++)
          await storage.setFavorite(user, `source+${i}`, {
            ...base,
            update_baseline_episodes: 8,
            update_detected_at: 100,
          });
        const sql = favoriteMessageQueries(backend, user, 1);
        if (backend === 'sqlite') {
          const raw = (
            storage as unknown as { db: import('better-sqlite3').Database }
          ).db;
          const plan = raw
            .prepare(`EXPLAIN QUERY PLAN ${sql.page}`)
            .all(...sql.params);
          expect(JSON.stringify(plan)).toMatch(/SEARCH f USING INDEX/);
          expect(JSON.stringify(plan)).toMatch(/SEARCH p USING/);
        } else {
          const pool = (
            storage as unknown as { pool: import('mysql2/promise').Pool }
          ).pool;
          const [plan] = await pool.query(`EXPLAIN ${sql.page}`, sql.params);
          expect(JSON.stringify(plan)).toContain('PRIMARY');
        }
        const start = performance.now();
        const page = await storage.getFavoriteUpdateMessagePage(user, 1);
        console.log(
          `${backend} 1000 favorites summary: ${(performance.now() - start).toFixed(1)}ms`,
        );
        expect(page.total).toBe(1000);
        expect(page.items).toHaveLength(1);
      }, 60000);

      it('已读单调推进且保留刷新后的新增集数、观看状态与取消收藏', async () => {
        const unread = {
          ...base,
          total_episodes: 12,
          update_baseline_episodes: 8,
          update_detected_at: 200,
          watch_status: 'planned' as const,
        };
        await storage.setFavorite(user, 'source+1', unread);
        const snapshot = (
          await storage.getStaleFavoritePage(user, Date.now(), 1, 10)
        ).items[0].snapshot;
        await storage.readFavoriteUpdate(user, 'source+1', 10);
        await storage.readFavoriteUpdate(user, 'source+1', 9);
        expect(await storage.getFavorite(user, 'source+1')).toMatchObject({
          total_episodes: 12,
          update_baseline_episodes: 8,
          update_message_read_episodes: 10,
          watch_status: 'planned',
        });
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).items[0],
        ).toMatchObject({ fromEpisodes: 10, toEpisodes: 12 });
        expect(
          await storage.setFavoriteIfUnchanged(
            user,
            'source+1',
            { ...unread, total_episodes: 13 },
            snapshot,
          ),
        ).toBe(false);
        await storage.readFavoriteUpdate(user, 'source+1', 12);
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).total,
        ).toBe(0);
        expect(
          (await storage.getTrackingCalendarItems(user)).find(
            (item) => item.key === 'source+1',
          )?.hasUpdate,
        ).toBe(true);
        const read = (await storage.getFavorite(user, 'source+1'))!;
        await storage.setFavorite(user, 'source+1', {
          ...read,
          total_episodes: 13,
        });
        expect(
          (await storage.getFavoriteUpdateMessagePage(user, 10)).items[0],
        ).toMatchObject({ fromEpisodes: 12, toEpisodes: 13 });
        await storage.readFavoriteUpdate(user, 'source+1', 99);
        expect(await storage.getFavorite(user, 'source+1')).toMatchObject({
          update_baseline_episodes: 8,
          update_message_read_episodes: 13,
        });
        await storage.deleteFavorite(user, 'source+1');
        await storage.readFavoriteUpdate(user, 'source+1', 12);
        expect(await storage.getFavorite(user, 'source+1')).toBeNull();
      });
    },
  );
}

it('收藏消息复用追更展示且保留独立标识', () => {
  expect(
    buildFavoriteUpdateMessage('source+1', {
      ...base,
      update_baseline_episodes: 8,
      update_detected_at: 200,
      tracking_enabled: false,
    }),
  ).toBeNull();
  expect(
    buildFavoriteUpdateMessage('source+1', {
      ...base,
      update_baseline_episodes: 8,
      update_detected_at: 200,
    }),
  ).toMatchObject({
    type: 'tracking-update',
    id: 'favorite-tracking:source%2B1:8:10',
    fromEpisodes: 8,
    toEpisodes: 10,
    createdAt: 200,
  });
});
