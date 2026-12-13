import type { IStorage } from '@/lib/types';

export async function assertUserSessionAccess(storage: IStorage) {
  await storage.registerUser('alice', 'first-password', undefined, ['members']);
  const initial = (await storage.getUserSessionAccess('ALICE'))!;
  expect(initial.sessionKey).toMatch(/^[a-f0-9]{32}$/);
  expect(initial.access.tags).toEqual(['members']);
  expect(await storage.getUserAccess('alice')).not.toHaveProperty('sessionKey');
  expect(await storage.getUserSessionAccess('missing')).toBeNull();

  await storage.updateUserAccess(['alice'], {
    role: 'admin',
    enabledApis: ['one'],
  });
  expect((await storage.getUserSessionAccess('alice'))?.sessionKey).toBe(
    initial.sessionKey,
  );
  await expect(storage.rotateUserSessionKey('alice', 'user')).resolves.toBe(
    false,
  );
  await expect(storage.rotateUserSessionKey('missing', 'user')).resolves.toBe(
    false,
  );
  expect(await storage.getUserSessionAccess('missing')).toBeNull();
  expect((await storage.getUserSessionAccess('alice'))?.sessionKey).toBe(
    initial.sessionKey,
  );
  await storage.rotateUserSessionKey(' ALICE ');
  const rotated = (await storage.getUserSessionAccess('alice'))!;
  expect(rotated.sessionKey).toMatch(/^[a-f0-9]{32}$/);
  expect(rotated.sessionKey).not.toBe(initial.sessionKey);
  expect(rotated.access).toMatchObject({
    role: 'admin',
    enabledApis: ['one'],
    tags: ['members'],
  });

  expect(
    await storage.changePassword(
      'alice',
      'second-password',
      false,
      'wrong-password',
    ),
  ).toBe(false);
  expect((await storage.getUserSessionAccess('alice'))?.sessionKey).toBe(
    rotated.sessionKey,
  );
  expect(
    await storage.changePassword(
      'alice',
      'second-password',
      false,
      'first-password',
    ),
  ).toBe(true);
  const changed = (await storage.getUserSessionAccess('alice'))!.sessionKey;
  expect(changed).not.toBe(rotated.sessionKey);
  expect(await storage.changePassword('alice', 'third-password', true)).toBe(
    true,
  );
  const reset = (await storage.getUserSessionAccess('alice'))!.sessionKey;
  expect(reset).not.toBe(changed);
  expect(await storage.changePassword('alice', 'third-password', true)).toBe(
    true,
  );
  expect((await storage.getUserSessionAccess('alice'))?.sessionKey).toBe(reset);

  await storage.deleteUser('alice');
  await storage.registerUser('alice', 'new-password');
  expect((await storage.getUserSessionAccess('alice'))?.sessionKey).not.toBe(
    reset,
  );

  await storage.registerUser(
    'linux_user',
    'random-password',
    undefined,
    undefined,
    {
      provider: 'linuxdo',
      providerUserId: 'session-test',
      providerUsername: 'linux',
      username: 'linux_user',
      autoCreated: true,
      createdAt: Date.now(),
    },
  );
  const oauthKey = (await storage.getUserSessionAccess('linux_user'))!
    .sessionKey;
  expect(oauthKey).toMatch(/^[a-f0-9]{32}$/);
  expect(
    await storage.changePassword(
      'linux_user',
      'first-real-password',
      false,
      null,
    ),
  ).toBe(true);
  expect(
    (await storage.getUserSessionAccess('linux_user'))?.sessionKey,
  ).not.toBe(oauthKey);

  const previousOwner = process.env.ICETV_USERNAME;
  process.env.ICETV_USERNAME = 'session-owner';
  try {
    expect(await storage.getUserSessionAccess('session-owner')).toMatchObject({
      access: { role: 'owner', banned: false },
      sessionKey: '',
    });
    await storage.updateUserAccess(['session-owner'], { enabledApis: ['x'] });
    expect(await storage.getUserSessionAccess('session-owner')).toMatchObject({
      access: { role: 'owner', enabledApis: ['x'] },
      sessionKey: '',
    });
    await storage.rotateUserSessionKey('session-owner');
    const owner = (await storage.getUserSessionAccess('session-owner'))!;
    expect(owner.sessionKey).toMatch(/^[a-f0-9]{32}$/);
    expect(owner.access).toMatchObject({ role: 'owner', banned: false });
    await storage.rotateUserSessionKey('session-owner');
    expect(
      (await storage.getUserSessionAccess('session-owner'))?.sessionKey,
    ).not.toBe(owner.sessionKey);
  } finally {
    if (previousOwner === undefined) delete process.env.ICETV_USERNAME;
    else process.env.ICETV_USERNAME = previousOwner;
  }
}
