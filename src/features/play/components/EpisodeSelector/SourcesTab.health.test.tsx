import { act, fireEvent, render, screen, within } from '@testing-library/react';

import {
  getSourceHealthChip,
  SourceHealthModal,
} from '@/features/play/components/EpisodeSelector/SourceHealthModal';
import { SourcesTab } from '@/features/play/components/EpisodeSelector/SourcesTab';
import type { SourceHealthSummary } from '@/features/play/lib/sourceHealthSummary';
import { removeStorage } from '@/lib/browser-storage';
import type { SourceHealthPublicTier } from '@/lib/source-quality-policy';
import {
  recordSourceWorkFailure,
  recordSourceWorkSuccess,
  SOURCE_WORK_FAILURES_STORAGE_KEY,
} from '@/lib/source-work-failures';
import type { SearchResult } from '@/lib/types';

const daily = Array.from({ length: 7 }, (_, index) => ({
  date: `2026-11-${String(20 + index).padStart(2, '0')}`,
  status: 'ok' as const,
}));

const mockProbeSnapshot = new Map();

jest.mock('@/features/play/lib/sourceProbeStore', () => ({
  ...jest.requireActual('@/features/play/lib/sourceProbeStore'),
  getSnapshot: () => mockProbeSnapshot,
  subscribe: () => () => {},
  getOrProbe: jest.fn(),
}));

const mockSummary: SourceHealthSummary = {
  stable: {
    tier: 'good',
    playAvailability: 0.96,
    smoothRate: 0.9,
    searchAvailability: 0.99,
    lastOkDate: '2026-11-26',
    daily,
  },
  stuttering: {
    tier: 'normal',
    playAvailability: 0.96,
    smoothRate: 0.8,
    searchAvailability: 0.99,
    lastOkDate: '2026-11-26',
    daily,
  },
  plain: {
    tier: 'normal',
    playAvailability: 0.7,
    smoothRate: null,
    searchAvailability: 0.98,
    lastOkDate: '2026-11-26',
    daily,
  },
};

jest.mock('@/features/play/lib/sourceHealthSummary', () => ({
  useSourceHealthSummary: () => ({
    summary: mockSummary,
    status: 'ready',
    retry: jest.fn(),
  }),
}));
jest.mock('@/features/play/lib/sourceSelectionContext', () => ({
  peekSourceSelectionContext: () => ({ proxyModes: {}, healthTiers: {} }),
}));

function createSource(source: string, name: string): SearchResult {
  return {
    id: source,
    title: 'test',
    poster: '',
    episodes: ['ep1'],
    episodes_titles: ['1'],
    source,
    source_name: name,
    year: '2026',
  };
}

describe('SourcesTab source health', () => {
  beforeEach(() => removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY));
  it.each<SourceHealthPublicTier>(['offline', 'poor', 'normal', 'good'])(
    '%s 等级与流畅率组合遵循单徽标优先级，弹窗独立标记卡顿',
    (tier) => {
      for (const smoothRate of [null, 0, 0.8499, 0.85, 1]) {
        const item = { ...mockSummary.plain, tier, smoothRate };
        const stuttering = smoothRate !== null && smoothRate < 0.85;
        const expected =
          tier === 'offline'
            ? '失联'
            : tier === 'poor'
              ? '不稳'
              : stuttering
                ? '卡顿多'
                : tier === 'good' && smoothRate !== null
                  ? '稳定'
                  : null;
        const chip = getSourceHealthChip(item);
        expect(chip?.label ?? null).toBe(expected);
        if (expected === '卡顿多') {
          expect(chip?.className).toBe(
            getSourceHealthChip({ ...item, tier: 'poor' })?.className,
          );
        }

        const view = render(
          <SourceHealthModal
            isOpen
            onClose={jest.fn()}
            onRetry={jest.fn()}
            sources={[{ key: 'sample', name: '测试源' }]}
            summary={{ sample: item }}
            focusSource={null}
          />,
        );
        const row = screen.getByText('测试源').closest('li')!;
        expect(within(row).queryByText('· 卡顿多') !== null).toBe(stuttering);
        expect(row).toHaveTextContent(
          {
            offline: '失联',
            poor: '不稳',
            normal: '一般',
            good: smoothRate !== null && !stuttering ? '稳定' : '一般',
          }[tier],
        );
        view.unmount();
      }
    },
  );

  it('缺少健康数据时省略徽标', () => {
    expect(getSourceHealthChip(undefined)).toBeNull();
  });

  it.each([
    ['stable', '稳定源', '稳定'],
    ['stuttering', '卡顿源', '卡顿多'],
  ])('点击 %s 的徽标查看近况且不换源', (key, name, label) => {
    const onSourceChange = jest.fn();
    const scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(
      <SourcesTab
        availableSources={[
          createSource(key, name),
          createSource('plain', '普通源'),
          createSource('unknown', '新源'),
        ]}
        currentSource='playing'
        currentId='other'
        videoTitle='test'
        sourceSearchLoading={false}
        sourceSearchError={null}
        onSourceChange={onSourceChange}
      />,
    );

    expect(
      screen.getAllByRole('button', {
        name: /^(稳定|一般|不稳|失联|卡顿多)$/,
      }),
    ).toHaveLength(1);
    const badge = screen.getByRole('button', { name: label });
    expect(badge).toHaveAttribute('title', '全站近期参考，点击查看源站近况');
    fireEvent.click(badge);

    expect(onSourceChange).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/全站近 7 天参考/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        `播放可用 96% · 流畅 ${key === 'stable' ? 90 : 80}% · 搜索可用 99%`,
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('样本不足')).toBeInTheDocument();
    expect(scrollIntoView.mock.instances).toEqual([
      within(dialog).getByText(name).closest('li'),
    ]);
  });
});

it.each<SourceHealthPublicTier>(['offline', 'poor', 'normal', 'good'])(
  '本机作品失败优先于 %s 和卡顿徽标',
  (tier) => {
    expect(
      getSourceHealthChip(
        { ...mockSummary.stable, tier, smoothRate: 0.5 },
        true,
      )?.label,
    ).toBe('近期失败');
    expect(getSourceHealthChip(undefined, true)?.label).toBe('近期失败');
  },
);

it('近期失败仅匹配有效的源与作品，新增和清除即时更新且点击不换源', () => {
  removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY);
  const onSourceChange = jest.fn();
  Element.prototype.scrollIntoView = jest.fn();
  recordSourceWorkFailure('stable', 'another-work');
  const props = {
    availableSources: [createSource('stable', '稳定源')],
    sourceSearchLoading: false,
    sourceSearchError: null,
    onSourceChange,
  };
  const view = render(<SourcesTab {...props} />);
  expect(
    screen.queryByRole('button', { name: '近期失败' }),
  ).not.toBeInTheDocument();
  act(() => recordSourceWorkFailure('stable', 'stable'));
  const chip = screen.getByRole('button', { name: '近期失败' });
  expect(chip).toHaveAttribute('title', '这部作品在本机 24 小时内播放失败过');
  expect(
    screen.queryByRole('button', { name: '稳定' }),
  ).not.toBeInTheDocument();
  fireEvent.click(chip);
  expect(onSourceChange).not.toHaveBeenCalled();
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  act(() => recordSourceWorkSuccess('stable', 'stable'));
  expect(
    screen.queryByRole('button', { name: '近期失败' }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '稳定' })).toBeInTheDocument();
  view.unmount();
  removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY);
});

it('过期的本机作品失败保持无徽标', () => {
  removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY);
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now - 24 * 60 * 60_000);
  recordSourceWorkFailure('unknown', 'unknown');
  clock.mockReturnValue(now);
  render(
    <SourcesTab
      availableSources={[createSource('unknown', '新源')]}
      sourceSearchLoading={false}
      sourceSearchError={null}
    />,
  );
  expect(
    screen.queryByRole('button', { name: '近期失败' }),
  ).not.toBeInTheDocument();
  clock.mockRestore();
  removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY);
});

it('固定近况入口打开多源视图并保持无聚焦源', () => {
  Element.prototype.scrollIntoView = jest.fn();
  render(
    <SourcesTab
      availableSources={[createSource('stable', '稳定源')]}
      sourceSearchLoading={false}
      sourceSearchError={null}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '源站近况' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
});

it('当前源标记跟随加载、已起播和失败，换源加载重新显示加载中', () => {
  const props = {
    availableSources: [
      createSource('stable', '稳定源'),
      createSource('plain', '普通源'),
    ],
    currentSource: 'stable',
    currentId: 'stable',
    sourceSearchLoading: false,
    sourceSearchError: null,
  };
  const { rerender } = render(
    <SourcesTab
      {...props}
      sourcePlaybackDisplay={{
        source: 'stable',
        id: 'stable',
        status: 'loading',
      }}
    />,
  );
  expect(screen.getByText('加载中')).toBeInTheDocument();
  rerender(
    <SourcesTab
      {...props}
      sourcePlaybackDisplay={{
        source: 'stable',
        id: 'stable',
        status: 'playing',
      }}
    />,
  );
  expect(screen.getByText('播放中')).toBeInTheDocument();
  for (const [status, label] of [
    ['loading', '加载中'],
    ['failed', '播放失败'],
    ['timeout', '加载超时'],
    ['deferred', '等待重试'],
  ] as const) {
    rerender(
      <SourcesTab
        {...props}
        sourcePlaybackDisplay={{ source: 'plain', id: 'plain', status }}
      />,
    );
    const oldRow = screen.getByText('稳定源').closest('button')!;
    const targetRow = screen.getByText('普通源').closest('button')!;
    expect(within(oldRow).queryByText(label)).not.toBeInTheDocument();
    expect(within(targetRow).getByText(label)).toBeInTheDocument();
    expect(oldRow).toHaveAttribute('aria-current', 'true');
  }
});

it('近况弹窗区分加载、无旧数据的错误重试和公开样本不足', () => {
  const props = {
    isOpen: true,
    onClose: jest.fn(),
    sources: [{ key: 'new', name: '新源' }],
    summary: {},
    focusSource: null,
    onRetry: jest.fn(),
  };
  const { rerender } = render(
    <SourceHealthModal {...props} status='loading' />,
  );
  expect(
    screen.getByRole('status', { name: '正在加载源站近况' }),
  ).toBeInTheDocument();
  expect(screen.queryByText('样本不足')).not.toBeInTheDocument();
  rerender(<SourceHealthModal {...props} status='error' />);
  expect(screen.getByRole('alert')).toHaveTextContent('源站近况加载失败');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(props.onRetry).toHaveBeenCalledTimes(1);
  rerender(<SourceHealthModal {...props} status='ready' />);
  expect(screen.getByText('样本不足')).toBeInTheDocument();
});
