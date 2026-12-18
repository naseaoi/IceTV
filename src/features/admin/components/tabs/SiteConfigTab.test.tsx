import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import Select from '@/components/Select';
import { adminPost } from '@/features/admin/lib/api';
import { ADMIN_CONTROL_HEIGHT_CLASS } from '@/features/admin/lib/buttonStyles';
import { localPreferenceToggleDefinitions } from '@/lib/local-preference-toggles';
import type { AdminConfig } from '@/types/admin';

import SiteConfigTab from './SiteConfigTab';

jest.mock('@/features/admin/lib/api', () => ({
  adminPost: jest.fn(),
}));

const config = {
  SiteConfig: {
    SiteName: 'IceTV',
    SiteIcon: '',
    Announcement: '',
    FooterText: '',
    EnableLiveEntry: false,
    EnableDanmaku: false,
    DisableYellowFilter: false,
  },
} as AdminConfig;

const switchNames = [
  '切换直播入口显示',
  '切换NSFW模式',
  '切换播放器弹幕',
  '切换视频下载',
  ...localPreferenceToggleDefinitions.map(({ title }) => `切换${title}`),
];

beforeEach(() => {
  jest.clearAllMocks();
});

it('保留字段标签并由外层提供保存按钮', () => {
  render(<SiteConfigTab config={config} refreshConfig={jest.fn()} />);

  for (const name of ['站点名称', '站点图标', '站点须知', '底部声明']) {
    expect(screen.getByRole('textbox', { name })).toBeInTheDocument();
  }
  expect(
    screen.queryByRole('button', { name: /保存/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(/PNG\/JPEG|需同时配置|这里的设置会作为|开启后，允许/),
  ).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText('留空使用默认文案')).toBeInTheDocument();
});

it('仅开启视频下载时启用代理下载开关', () => {
  render(<SiteConfigTab config={config} refreshConfig={jest.fn()} />);
  const master = screen.getByRole('switch', { name: '切换视频下载' });
  const proxy = screen.getByRole('switch', { name: '切换代理下载' });
  expect(proxy).toBeDisabled();
  fireEvent.click(master);
  expect(proxy).toBeEnabled();
  fireEvent.click(proxy);
  expect(proxy).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(master);
  expect(proxy).toBeDisabled();
  expect(proxy).toHaveAttribute('aria-checked', 'false');
});

it.each(switchNames)('%s 使用 checked 状态并同步未保存状态', (name) => {
  const onDirtyChange = jest.fn();
  render(
    <SiteConfigTab
      config={config}
      refreshConfig={jest.fn()}
      onDirtyChange={onDirtyChange}
    />,
  );
  const toggle = screen.getByRole('switch', { name });
  const initialChecked = toggle.getAttribute('aria-checked') === 'true';
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);

  fireEvent.click(toggle);
  expect(screen.getByRole('switch', { name, checked: !initialChecked })).toBe(
    toggle,
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  fireEvent.click(toggle);
  expect(screen.getByRole('switch', { name, checked: initialChecked })).toBe(
    toggle,
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(adminPost).not.toHaveBeenCalled();
});

it.each([
  { success: true, message: '弹幕服务连接正常，测试搜索返回 2 条结果' },
  {
    success: false,
    details: '请检查环境变量 DANMAKU_API_BASE_URL 是否已正确设置',
  },
])('展示弹幕连接结果 $success，测试连接不提交表单', async (result) => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn().mockResolvedValue({
    json: async () => result,
  });
  global.fetch = fetchMock;
  try {
    render(<SiteConfigTab config={config} refreshConfig={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '测试弹幕连接' }));
    expect(screen.getByRole('button', { name: '测试中' })).toBeDisabled();
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        result.message || result.details || '',
      );
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/danmaku/test', {
      method: 'POST',
    });
    expect(screen.getByRole('button', { name: '测试弹幕连接' })).toBeEnabled();
    expect(adminPost).not.toHaveBeenCalled();
  } finally {
    global.fetch = originalFetch;
  }
});

it('仅在服务端配置代理池时显示分片走代理池开关，默认关闭', () => {
  const { unmount } = render(
    <SiteConfigTab config={config} refreshConfig={jest.fn()} />,
  );
  expect(
    screen.queryByRole('switch', { name: '切换视频分片走代理池' }),
  ).not.toBeInTheDocument();
  unmount();

  const onDirtyChange = jest.fn();
  render(
    <SiteConfigTab
      config={
        {
          ...config,
          SiteConfig: {
            ...config.SiteConfig,
            UpstreamProxyPoolConfigured: true,
          },
        } as AdminConfig
      }
      refreshConfig={jest.fn()}
      onDirtyChange={onDirtyChange}
    />,
  );
  const toggle = screen.getByRole('switch', {
    name: '切换视频分片走代理池',
    checked: false,
  });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
});

it('配置未就绪时保持空内容', () => {
  const { container } = render(
    <SiteConfigTab config={null} refreshConfig={jest.fn()} />,
  );
  expect(container).toBeEmptyDOMElement();
});

it('站点设置中的下拉控件采用后台 36px 紧凑高度且不影响默认 Select', () => {
  render(
    <>
      <SiteConfigTab
        config={
          {
            ...config,
            SiteConfig: { ...config.SiteConfig, EnableLiveEntry: true },
          } as AdminConfig
        }
        refreshConfig={jest.fn()}
      />
      <Select
        ariaLabel='默认下拉'
        value='a'
        onChange={jest.fn()}
        options={[{ value: 'a', label: 'A' }]}
      />
    </>,
  );

  for (const label of [
    '豆瓣数据代理',
    '豆瓣图片代理',
    '源站封面加载',
    '直播观看范围',
  ]) {
    const trigger = screen.getByLabelText(label);
    expect(trigger).toHaveClass(ADMIN_CONTROL_HEIGHT_CLASS, 'py-0');
    expect(trigger).not.toHaveClass('py-2.5');
  }

  const defaultSelect = screen.getByRole('button', { name: '默认下拉' });
  expect(defaultSelect).toHaveClass('py-2.5');
  expect(defaultSelect).not.toHaveClass(ADMIN_CONTROL_HEIGHT_CLASS);
});
