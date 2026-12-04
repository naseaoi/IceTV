/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { requireAdmin } from '@/lib/api-auth';
import { db } from '@/lib/db';
import { flushSourcePlayFailures } from '@/lib/source-play-failures.server';
import { flushSourceProxyFailures } from '@/lib/source-proxy-failures.server';

jest.mock('@/lib/api-auth', () => ({
  requireAdmin: jest.fn(),
  isGuardFailure: (result: object) => 'response' in result,
}));
jest.mock('@/lib/db', () => ({
  db: {
    getSourceRouteStats: jest.fn(),
    getSourceProxyFailures: jest.fn(),
    getSourcePlayFailures: jest.fn(),
  },
}));
jest.mock('@/lib/source-play-failures.server', () => ({
  flushSourcePlayFailures: jest.fn(),
}));
jest.mock('@/lib/source-proxy-failures.server', () => ({
  flushSourceProxyFailures: jest.fn(),
}));
installWebPolyfills();
const { GET } = require('./route') as typeof import('./route');

beforeEach(() => {
  jest.clearAllMocks();
  (requireAdmin as jest.Mock).mockResolvedValue({ username: 'admin' });
});
afterEach(() => jest.restoreAllMocks());

it('returns the route-stat payload from current-semantics storage', async () => {
  const stats = [
    {
      source: 'a',
      routeMode: 'browser',
      phase: 'primary',
      successCount: 3,
      failureCount: 1,
    },
  ];
  (db.getSourceRouteStats as jest.Mock).mockResolvedValue(stats);
  const proxyFailures = [{ source: 'a', reason: 'http-403', failureCount: 2 }];
  (db.getSourceProxyFailures as jest.Mock).mockResolvedValue(proxyFailures);
  const playFailures = [
    {
      source: 'a',
      stage: 'detail',
      kind: 'timeout',
      probe: true,
      failureCount: 3,
    },
  ];
  (db.getSourcePlayFailures as jest.Mock).mockResolvedValue(playFailures);
  const response = await GET({
    nextUrl: new URL('http://localhost/api/admin/source-route-stats?days=7'),
  } as NextRequest);
  expect(await response.json()).toEqual({
    days: 7,
    stats,
    proxyFailures,
    playFailures,
  });
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(flushSourcePlayFailures).toHaveBeenCalledTimes(1);
  expect(flushSourceProxyFailures).toHaveBeenCalledTimes(1);
  expect(db.getSourcePlayFailures).toHaveBeenCalledWith(
    (db.getSourceRouteStats as jest.Mock).mock.calls[0][0],
  );
  expect(db.getSourceRouteStats).toHaveBeenCalledTimes(1);
  expect(db.getSourceProxyFailures).toHaveBeenCalledWith(
    (db.getSourceRouteStats as jest.Mock).mock.calls[0][0],
  );
});

it('requires an admin before reading stats', async () => {
  (requireAdmin as jest.Mock).mockResolvedValue({
    response: new Response(null, { status: 403 }),
  });
  expect((await GET({} as NextRequest)).status).toBe(403);
  expect(db.getSourceRouteStats).not.toHaveBeenCalled();
  expect(db.getSourceProxyFailures).not.toHaveBeenCalled();
  expect(db.getSourcePlayFailures).not.toHaveBeenCalled();
  expect(flushSourcePlayFailures).not.toHaveBeenCalled();
  expect(flushSourceProxyFailures).not.toHaveBeenCalled();
});

it('waits for both failure buffers before reading aggregates', async () => {
  let resolvePlay!: () => void;
  let resolveProxy!: () => void;
  (flushSourcePlayFailures as jest.Mock).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      resolvePlay = resolve;
    }),
  );
  (flushSourceProxyFailures as jest.Mock).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      resolveProxy = resolve;
    }),
  );
  const response = GET({
    nextUrl: new URL('http://localhost/api/admin/source-route-stats'),
  } as NextRequest);
  await Promise.resolve();
  resolvePlay();
  await Promise.resolve();
  expect(db.getSourcePlayFailures).not.toHaveBeenCalled();
  expect(db.getSourceRouteStats).not.toHaveBeenCalled();
  resolveProxy();
  expect((await response).status).toBe(200);
  expect(db.getSourcePlayFailures).toHaveBeenCalledTimes(1);
});
