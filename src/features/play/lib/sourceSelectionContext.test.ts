import { getProxyModes } from '@/lib/proxy-modes';

import {
  getSourceSelectionContext,
  peekSourceSelectionContext,
  resetSourceSelectionContextForTests,
} from './sourceSelectionContext';

jest.mock('@/lib/proxy-modes', () => ({ getProxyModes: jest.fn() }));
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});
beforeEach(() => {
  resetSourceSelectionContextForTests();
  (getProxyModes as jest.Mock).mockResolvedValue({ relay: 'server' });
});

function mockTiers(body: unknown) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => body,
  });
}

it('deduplicates inflight reads and validates external tier values', async () => {
  mockTiers({ relay: 'good', bad: 'constructor', invalid: 1 });
  const [a, b] = await Promise.all([
    getSourceSelectionContext(),
    getSourceSelectionContext(),
  ]);
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(a).toEqual({
    proxyModes: { relay: 'server' },
    healthTiers: { relay: 'good' },
  });
  expect(b).toEqual(a);
});

it('falls back to empty tiers on network failure', async () => {
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
  expect(await getSourceSelectionContext()).toEqual({
    proxyModes: { relay: 'server' },
    healthTiers: {},
  });
});

it('reuses the cached context without another request', async () => {
  mockTiers({ relay: 'good' });
  await getSourceSelectionContext();
  await getSourceSelectionContext();
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it('peeks synchronously: empty before the first load, cached afterwards', async () => {
  mockTiers({ relay: 'good' });
  expect(peekSourceSelectionContext()).toEqual({
    proxyModes: {},
    healthTiers: {},
  });
  await getSourceSelectionContext();
  expect(peekSourceSelectionContext()).toEqual({
    proxyModes: { relay: 'server' },
    healthTiers: { relay: 'good' },
  });
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it('does not wait for personal statistics and enriches the existing peek cache when ready', async () => {
  let finish!: (value: unknown) => void;
  global.fetch = jest.fn().mockImplementation((url: string) =>
    url.includes('playback-stats')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve({ ok: true, json: async () => ({ relay: 'good' }) }),
  );
  const context = await getSourceSelectionContext();
  expect(context.healthTiers.relay).toBe('good');
  expect(context.watchSeconds).toBeUndefined();
  finish({
    ok: true,
    json: async () => ({
      sources: [
        { source: 'relay', watchSeconds: 600 },
        { source: 'bad', watchSeconds: -1 },
      ],
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(peekSourceSelectionContext().watchSeconds).toEqual({ relay: 600 });
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it.each(['network', '503', 'invalid'])(
  'retries failed health loads without caching: %s',
  async (failure) => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.includes('playback-stats'))
        return Promise.resolve({
          ok: true,
          json: async () => ({ sources: [] }),
        });
      if (failure === 'network') return Promise.reject(new Error('offline'));
      return Promise.resolve({ ok: failure !== '503', json: async () => null });
    });
    await getSourceSelectionContext();
    await getSourceSelectionContext();
    expect(
      (global.fetch as jest.Mock).mock.calls.filter(
        ([url]) => url === '/api/source-selection',
      ),
    ).toHaveLength(2);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ relay: 'good' }),
    });
    expect((await getSourceSelectionContext()).healthTiers).toEqual({
      relay: 'good',
    });
    await getSourceSelectionContext();
    expect(
      (global.fetch as jest.Mock).mock.calls.filter(
        ([url]) => url === '/api/source-selection',
      ),
    ).toHaveLength(3);
  },
);
