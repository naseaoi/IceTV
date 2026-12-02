import { render } from '@testing-library/react';
import { Converter } from 'opencc-js/cn2t';
import { type ReactNode, Activity, Component } from 'react';
import { renderToString } from 'react-dom/server';

import {
  DocumentTitleProvider,
  useDocumentTitle,
} from '@/components/DocumentTitle';
import type { DisplayTextGlobals } from '@/lib/display-text';

let mockSiteName = '站点';
jest.mock('@/components/SiteProvider', () => ({
  useSite: () => ({ siteName: mockSiteName }),
}));

function Page({ title }: { title: string | null }) {
  useDocumentTitle(title);
  return <p>{title}</p>;
}

function titleNodes() {
  return document.querySelectorAll('title');
}

beforeEach(() => {
  mockSiteName = '站点';
});

afterEach(() => {
  document.documentElement.lang = '';
  delete (globalThis as DisplayTextGlobals).__ICETV_DISPLAY_CONVERTER__;
});

it('SSR 首屏已有唯一站点兜底', () => {
  const html = renderToString(
    <DocumentTitleProvider>
      <Page title='作品' />
    </DocumentTitleProvider>,
  );
  expect(html.match(/<title>/g)).toHaveLength(1);
  expect(html).toContain('<title>站点</title>');
});

it('只追加一次站点名，改名即时重算，卸载后清除节点', () => {
  const view = render(
    <DocumentTitleProvider>
      <Page title='作品 & <特别篇> - 第2集' />
    </DocumentTitleProvider>,
  );
  expect(document.title).toBe('作品 & <特别篇> - 第2集 - 站点');
  expect(titleNodes()).toHaveLength(1);
  mockSiteName = '新站点';
  view.rerender(
    <DocumentTitleProvider>
      <Page title='作品 & <特别篇> - 第2集' />
    </DocumentTitleProvider>,
  );
  expect(document.title).toBe('作品 & <特别篇> - 第2集 - 新站点');
  expect(titleNodes()).toHaveLength(1);
  view.unmount();
  expect(titleNodes()).toHaveLength(0);
});

it.each([null, ''])('空语义 %s 回到站点名', (title) => {
  render(
    <DocumentTitleProvider>
      <Page title={title} />
    </DocumentTitleProvider>,
  );
  expect(document.title).toBe('站点');
  expect(titleNodes()).toHaveLength(1);
});

it('A 被 B 替换后，A 的迟到清理保留 B', () => {
  const view = render(
    <DocumentTitleProvider>
      <Page key='a' title='A' />
    </DocumentTitleProvider>,
  );
  view.rerender(
    <DocumentTitleProvider>
      <Page key='a' title='A' />
      <Page key='b' title='B' />
    </DocumentTitleProvider>,
  );
  expect(document.title).toBe('B - 站点');
  view.rerender(
    <DocumentTitleProvider>
      <Page key='b' title='B' />
    </DocumentTitleProvider>,
  );
  expect(document.title).toBe('B - 站点');
  expect(titleNodes()).toHaveLength(1);
});

it('Activity 隐藏撤销，恢复重新登记', () => {
  const tree = (mode: 'visible' | 'hidden') => (
    <DocumentTitleProvider>
      <Activity mode={mode}>
        <Page title='作品' />
      </Activity>
    </DocumentTitleProvider>
  );
  const view = render(tree('visible'));
  expect(document.title).toBe('作品 - 站点');
  view.rerender(tree('hidden'));
  expect(document.title).toBe('站点');
  view.rerender(tree('visible'));
  expect(document.title).toBe('作品 - 站点');
  expect(titleNodes()).toHaveLength(1);
});

it('繁体转换只影响显示，登记的原文保持不变', () => {
  document.documentElement.lang = 'zh-TW';
  (globalThis as DisplayTextGlobals).__ICETV_DISPLAY_CONVERTER__ = Converter({
    from: 'cn',
    to: 'twp',
  });
  mockSiteName = '影视';
  const props = { title: '视频软件' };
  render(
    <DocumentTitleProvider>
      <Page {...props} />
    </DocumentTitleProvider>,
  );
  expect(document.title).toBe('影片軟體 - 影視');
  expect(props.title).toBe('视频软件');
  expect(mockSiteName).toBe('影视');
});

class PageErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p>加载失败</p> : this.props.children;
  }
}

function FailingPage({ fail }: { fail: boolean }) {
  useDocumentTitle('作品');
  if (fail) throw new Error('测试页面错误');
  return null;
}

it('页面错误边界内崩溃时撤销登记，外层 Provider 保留兜底', () => {
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});
  try {
    const tree = (fail: boolean) => (
      <DocumentTitleProvider>
        <PageErrorBoundary>
          <FailingPage fail={fail} />
        </PageErrorBoundary>
      </DocumentTitleProvider>
    );
    const view = render(tree(false));
    expect(document.title).toBe('作品 - 站点');
    view.rerender(tree(true));
    expect(document.title).toBe('站点');
    expect(titleNodes()).toHaveLength(1);
  } finally {
    consoleError.mockRestore();
  }
});
