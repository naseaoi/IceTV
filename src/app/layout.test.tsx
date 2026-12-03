import { generateMetadata } from '@/app/layout';
import { getConfigForRead } from '@/lib/config';

jest.mock('next/font/local', () => ({
  __esModule: true,
  default: () => ({ className: 'font' }),
}));
jest.mock('next/headers', () => ({ cookies: jest.fn() }));
jest.mock('@/components/AuthProvider', () => ({ AuthProvider: jest.fn() }));
jest.mock('@/components/CardInteractionProvider', () => ({
  CardInteractionProvider: jest.fn(),
}));
jest.mock('@/components/ClientErrorReporter', () => ({
  ClientErrorReporter: jest.fn(),
}));
jest.mock('@/components/LinuxDoBindNotifier', () => ({
  LinuxDoBindNotifier: jest.fn(),
}));
jest.mock('@/components/messages/MessageCenterProvider', () => ({
  MessageCenterProvider: jest.fn(),
}));
jest.mock('@/components/PageScrollRestorer', () => ({
  PageScrollRestorer: jest.fn(),
}));
jest.mock('@/components/ReleaseNotifier', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('@/components/RuntimeConfigProvider', () => ({
  RuntimeConfigProvider: jest.fn(),
}));
jest.mock('@/components/SiteChrome', () => ({
  SiteChromeHostProvider: jest.fn(),
}));
jest.mock('@/components/SiteProvider', () => ({ SiteProvider: jest.fn() }));
jest.mock('@/components/SWRegister', () => ({ SWRegister: jest.fn() }));
jest.mock('@/components/ThemeProvider', () => ({ ThemeProvider: jest.fn() }));
jest.mock('@/components/ToastViewport', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('@/features/admin/components/AdminAlertsProvider', () => ({
  AdminAlertsProvider: jest.fn(),
}));
jest.mock('@/features/lists/components/ListPickerProvider', () => ({
  ListPickerProvider: jest.fn(),
}));
jest.mock('@/features/watch-record/WatchRecordProvider', () => ({
  WatchRecordProvider: jest.fn(),
}));
jest.mock('@/lib/auth-session.server', () => ({
  getServerAuthSession: jest.fn(),
}));
jest.mock('@/lib/config', () => ({
  getConfigForRead: jest.fn(),
  getPublicConfig: jest.fn(),
  getAvailableApiSites: jest.fn(),
}));
jest.mock('@/lib/display-text/server', () => ({
  getRequestDisplayLanguage: () => 'zh-CN',
}));
jest.mock('@/lib/live-access.server', () => ({ canUserWatchLive: jest.fn() }));

it('根 metadata 的默认名与模板来自同一配置站点名', async () => {
  jest
    .mocked(getConfigForRead)
    .mockResolvedValue({ SiteConfig: { SiteName: '配置站点' } } as Awaited<
      ReturnType<typeof getConfigForRead>
    >);
  expect(await generateMetadata()).toEqual({
    title: { default: '配置站点', template: '%s - 配置站点' },
    description: '影视聚合',
    manifest: '/manifest.json',
  });
});

it.each(['环境默认站点', ''])(
  '配置站点名为空时沿用环境兜底（%s）',
  async (environmentName) => {
    const originalName = process.env.NEXT_PUBLIC_SITE_NAME;
    process.env.NEXT_PUBLIC_SITE_NAME = environmentName;
    try {
      jest
        .mocked(getConfigForRead)
        .mockResolvedValue({ SiteConfig: { SiteName: '' } } as Awaited<
          ReturnType<typeof getConfigForRead>
        >);
      const name = environmentName || 'IceTV';
      expect((await generateMetadata()).title).toEqual({
        default: name,
        template: `%s - ${name}`,
      });
    } finally {
      if (originalName === undefined) delete process.env.NEXT_PUBLIC_SITE_NAME;
      else process.env.NEXT_PUBLIC_SITE_NAME = originalName;
    }
  },
);

it('配置读取错误显式暴露', async () => {
  const error = new Error('config unavailable');
  jest.mocked(getConfigForRead).mockRejectedValue(error);
  await expect(generateMetadata()).rejects.toBe(error);
});
