/** @jest-environment node */
import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import {
  getConfig,
  invalidateConfigCache,
  refineConfig,
  saveConfig,
} from '@/lib/config';
import { db } from '@/lib/db';

installWebPolyfills();
jest.mock('@/lib/api-auth', () => ({
  requireOwner: jest.fn(async () => ({ isOwner: true })),
  isGuardFailure: () => false,
}));
jest.mock('@/lib/api-config-error', () => ({
  configConflictResponse: () => null,
}));
jest.mock('@/lib/config', () => ({
  getConfig: jest.fn(),
  invalidateConfigCache: jest.fn(),
  ConfigFileValidationError:
    jest.requireActual('@/lib/config').ConfigFileValidationError,
  refineConfig: jest.fn(jest.requireActual('@/lib/config').refineConfig),
  saveConfig: jest.fn(),
}));
jest.mock('@/lib/db', () => ({ db: { getConfigSubscription: jest.fn() } }));
const { POST } = require('./route') as typeof import('./route');
const sub = {
  URL: 'https://example.com/config',
  AutoUpdate: true,
  LastCheck: '2026-11-01T00:00:00Z',
  FailureSince: '2026-11-10T00:00:00Z',
};
beforeEach(() => {
  jest.clearAllMocks();
  (getConfig as jest.Mock).mockResolvedValue({});
  (db.getConfigSubscription as jest.Mock).mockResolvedValue({
    ConfigFile: '{}',
    ConfigSubscribtion: sub,
  });
});
it.each([
  [{ lastCheckTime: sub.LastCheck }, sub.FailureSince],
  [{ autoUpdate: false }, sub.FailureSince],
  [{ subscriptionUrl: 'https://example.com/new' }, undefined],
  [{ lastCheckTime: '2026-11-11T00:00:00Z' }, undefined],
])(
  'preserves failure on simple saves and clears on changed subscription or refresh (%j)',
  async (body, expected) => {
    const request = {
      json: async () => ({ configFile: '{}', ...body }),
    } as import('next/server').NextRequest;
    expect((await POST(request)).status).toBe(200);
    expect(
      (saveConfig as jest.Mock).mock.calls[0][1].subscription.next
        .ConfigSubscribtion.FailureSince,
    ).toBe(expected);
  },
);

it.each([
  [
    { api_site: { demo: { disabled: '1' } } },
    'api_site.demo.disabled 必须为布尔值',
  ],
  [
    { api_site: { demo: { admin_only: 1 } } },
    'api_site.demo.admin_only 必须为布尔值',
  ],
  [
    { api_site: { demo: { proxy_mode: 'xxx' } } },
    'api_site.demo.proxy_mode 必须为 browser、server、relay 或 auto',
  ],
  [
    { api_site: { demo: { proxy_mode: null } } },
    'api_site.demo.proxy_mode 必须为 browser、server、relay 或 auto',
  ],
  [
    { api_site: { demo: { nsfw: 'false' } } },
    'api_site.demo.nsfw 必须为布尔值',
  ],
  [{ lives: { iptv: { disabled: null } } }, 'lives.iptv.disabled 必须为布尔值'],
  [
    { custom_category: [{ query: 'anime', type: 'tv', disabled: 'false' }] },
    'custom_category[0].disabled 必须为布尔值',
  ],
])('returns a displayable 400 for invalid states (%j)', async (file, error) => {
  const request = {
    json: async () => ({ configFile: JSON.stringify(file) }),
  } as import('next/server').NextRequest;
  const response = await POST(request);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error });
  expect(saveConfig).not.toHaveBeenCalled();
});

it.each(['browser', 'server', 'relay', 'auto'])(
  'saves %s using file-first mode on the writable config object',
  async (proxyMode) => {
    const config = {
      SourceConfig: [
        {
          key: 'demo',
          name: 'Old',
          api: 'https://old.example',
          from: 'custom',
          disabled: true,
          adminOnly: true,
          proxyMode: 'server',
        },
      ],
      LiveConfig: [],
      CustomCategories: [],
    };
    (getConfig as jest.Mock).mockResolvedValue(config);
    const configFile = JSON.stringify({
      api_site: {
        demo: {
          name: 'Demo',
          api: 'https://example.com',
          disabled: false,
          admin_only: false,
          proxy_mode: proxyMode,
        },
      },
    });
    const response = await POST({
      json: async () => ({ configFile }),
    } as import('next/server').NextRequest);
    expect(response.status).toBe(200);
    expect(refineConfig).toHaveBeenCalledWith(config, configFile, {
      mode: 'file-first',
    });
    expect(config.SourceConfig[0]).toMatchObject({
      disabled: false,
      adminOnly: false,
      proxyMode,
    });
    expect((saveConfig as jest.Mock).mock.calls[0][0]).toBe(config);
    expect(
      (invalidateConfigCache as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan((getConfig as jest.Mock).mock.invocationCallOrder[0]);
    expect((getConfig as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (saveConfig as jest.Mock).mock.invocationCallOrder[0],
    );
  },
);
