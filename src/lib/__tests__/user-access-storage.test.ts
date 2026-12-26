/** @jest-environment node */

import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import { LocalSqliteStorage } from '@/lib/sqlite.db';
import { SqliteUserAccessStore } from '@/lib/sqlite-user-access';
import { userAccessSchema } from '@/lib/user-access';
import type { AdminConfig } from '@/types/admin';

const config = {
  SourceConfig: [{ key: 'one' }, { key: 'two' }],
  UserConfig: { Tags: [{ name: 'first' }, { name: 'second' }] },
} as AdminConfig;

describe('user access invariants and transactional updates', () => {
  let storage: LocalSqliteStorage;
  let raw: Database.Database;
  beforeEach(() => {
    storage = new LocalSqliteStorage(':memory:');
    raw = (storage as unknown as { db: Database.Database }).db;
  });
  afterEach(() => raw.close());

  it('preserves permissions and group order while repairing missing rows', async () => {
    await storage.registerUser('Alice', 'password');
    await storage.registerUser('bob', 'password');
    await storage.updateUserAccess(['alice'], {
      role: 'admin',
      banned: true,
      tags: ['second', 'first'],
      enabledApis: ['one'],
    });
    const access = new SqliteUserAccessStore(raw);
    access.backfill();
    expect(await storage.getUserAccess('ALICE')).toMatchObject({
      role: 'admin',
      banned: true,
      tags: ['second', 'first'],
      enabledApis: ['one'],
    });
    await storage.updateUserAccess(['alice'], { role: 'user', banned: false });
    raw.prepare('DELETE FROM user_access WHERE username = ?').run('bob');
    access.backfill();
    expect(await storage.getUserAccess('alice')).toMatchObject({
      role: 'user',
      banned: false,
    });
    expect(await storage.getUserAccess('bob')).toMatchObject({
      role: 'user',
      banned: false,
    });
  });

  it('writes initial groups in the registration transaction', async () => {
    await storage.registerUser('carol', 'password', undefined, ['second']);
    expect(await storage.getUserAccess('carol')).toMatchObject({
      role: 'user',
      tags: ['second'],
    });
  });

  it('does not authenticate stale metadata without a users row', () => {
    new SqliteUserAccessStore(raw).put({ username: 'deleted', role: 'admin' });
    expect(new SqliteUserAccessStore(raw).get('deleted')).toBeNull();
  });

  it('cleans deleted groups and sources only with successful config CAS', async () => {
    await storage.registerUser('alice', 'password');
    await storage.updateUserAccess(['alice'], {
      tags: ['second', 'first'],
      enabledApis: ['one', 'two'],
    });
    await storage.setAdminConfig(config);
    const next = {
      ...config,
      SourceConfig: [config.SourceConfig[1]],
      UserConfig: { Tags: [config.UserConfig.Tags![1]] },
    };
    expect(
      await storage.compareAndSetAdminConfig(
        { ...config, ConfigFile: 'stale' },
        next,
      ),
    ).toBe(false);
    expect((await storage.getUserAccess('alice'))?.tags).toEqual([
      'second',
      'first',
    ]);
    expect(await storage.compareAndSetAdminConfig(config, next)).toBe(true);
    expect(await storage.getUserAccess('alice')).toMatchObject({
      tags: ['second'],
      enabledApis: ['two'],
    });
  });

  it('rechecks role exemptions inside updates and deletion', async () => {
    await storage.registerUser('alice', 'password');
    await storage.registerUser('bob', 'password');
    await storage.updateUserAccess(['alice'], { role: 'admin' });
    const guard = {
      operatorUsername: 'bob',
      operatorRole: 'admin' as const,
      excludeSelf: true,
    };
    expect(
      await storage.updateUserAccess(['alice', 'bob'], { banned: true }, guard),
    ).toBe(0);
    await expect(storage.deleteUser('alice', guard)).rejects.toThrow(
      '用户权限已变化',
    );
    expect(await storage.deleteUserIfInactive('alice', Date.now(), 'bob')).toBe(
      false,
    );
    await storage.updateUserAccess(['alice'], { role: 'user' });
    expect(await storage.deleteUserIfInactive('alice', Date.now(), 'bob')).toBe(
      true,
    );
    expect(await storage.getUserAccess('alice')).toBeNull();
  });

  it('creates binary indexed tables in both dialects', () => {
    expect(userAccessSchema('mysql').join('\n')).toContain('utf8mb4_bin');
    expect(
      raw
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_user_%'",
        )
        .all(),
    ).toEqual(
      expect.arrayContaining([
        { name: 'idx_user_access_role' },
        { name: 'idx_user_access_banned' },
        { name: 'idx_user_group_members_group' },
      ]),
    );
  });
});

it('SQLite 已有表加列幂等，保留存量与回填行的空密钥', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icetv-session-migration-'));
  const filename = path.join(dir, 'legacy.db');
  let storage = new LocalSqliteStorage(filename);
  let sql = (storage as unknown as { db: Database.Database }).db;
  try {
    await storage.registerUser('legacy', 'password');
    await storage.registerUser('backfill', 'password');
    sql.prepare("DELETE FROM user_access WHERE username = 'backfill'").run();
    sql.exec('ALTER TABLE user_access DROP COLUMN session_key');
    sql.close();
    storage = new LocalSqliteStorage(filename);
    sql = (storage as unknown as { db: Database.Database }).db;
    expect((await storage.getUserSessionAccess('legacy'))?.sessionKey).toBe('');
    expect((await storage.getUserSessionAccess('backfill'))?.sessionKey).toBe(
      '',
    );
    expect(sql.pragma('table_info(user_access)')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'session_key',
          type: 'TEXT',
          notnull: 1,
          dflt_value: "''",
        }),
      ]),
    );
    await storage.rotateUserSessionKey('legacy');
    const key = (await storage.getUserSessionAccess('legacy'))!.sessionKey;
    sql.close();
    storage = new LocalSqliteStorage(filename);
    sql = (storage as unknown as { db: Database.Database }).db;
    expect((await storage.getUserSessionAccess('legacy'))?.sessionKey).toBe(
      key,
    );
  } finally {
    if (sql.open) sql.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('SQLite 旧资料表补游客可见列，存量用户默认仅登录可见，重复初始化保留选择', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icetv-guest-visible-'));
  const filename = path.join(dir, 'legacy.db');
  let storage = new LocalSqliteStorage(filename);
  let sql = (storage as unknown as { db: Database.Database }).db;
  const reopen = () => {
    sql.close();
    storage = new LocalSqliteStorage(filename);
    sql = (storage as unknown as { db: Database.Database }).db;
  };
  try {
    await storage.registerUser('legacy', 'password');
    sql.exec('ALTER TABLE user_profiles DROP COLUMN guest_visible');
    reopen();
    expect((await storage.getUserProfile('legacy'))?.guest_visible).toBe(false);
    await storage.updateUserProfile('legacy', { guestVisible: true });
    reopen();
    expect((await storage.getUserProfile('legacy'))?.guest_visible).toBe(true);
  } finally {
    if (sql.open) sql.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
