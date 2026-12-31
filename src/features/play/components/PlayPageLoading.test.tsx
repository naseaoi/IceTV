import { render, screen } from '@testing-library/react';
import type { ReactNode, RefObject } from 'react';

import { RuntimeConfigProvider } from '@/components/RuntimeConfigProvider';
import PlayPageLoading from '@/features/play/components/PlayPageLoading';
import {
  type RuntimeConfig,
  DEFAULT_RUNTIME_CONFIG,
} from '@/lib/runtime-config';

jest.mock('next/navigation', () => ({
  usePathname: () => '/play/giri/25524',
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/components/PlayerPageLayout', () => ({
  PlayerPageLayout: ({
    artRef,
    playerOverlay,
    rightPanel,
  }: {
    artRef: RefObject<HTMLDivElement | null>;
    playerOverlay: ReactNode;
    rightPanel: ReactNode;
  }) => (
    <>
      <div ref={artRef} />
      {playerOverlay}
      {rightPanel}
    </>
  ),
}));

function renderLoading(runtimeConfig?: Partial<RuntimeConfig>) {
  return render(
    <RuntimeConfigProvider
      initialConfig={{ ...DEFAULT_RUNTIME_CONFIG, ...runtimeConfig }}
    >
      <PlayPageLoading />
    </RuntimeConfigProvider>,
  );
}

describe('PlayPageLoading', () => {
  it('移动端骨架操作行同步移除收藏与评价按钮，只保留换源与弹幕', () => {
    const getActionLabels = (container: HTMLElement) => {
      const actionRow = container.querySelector(
        '.md\\:hidden > .overflow-x-auto',
      );
      expect(actionRow).not.toBeNull();
      return Array.from(actionRow!.querySelectorAll('button')).map(
        (btn) => btn.getAttribute('aria-label') || btn.textContent?.trim(),
      );
    };

    const withDanmaku = renderLoading({ ENABLE_DANMAKU: true });
    expect(getActionLabels(withDanmaku.container)).toEqual(['换源', '弹幕']);
    expect(
      screen.queryByRole('button', { name: '正在读取收藏状态' }),
    ).toBeNull();
    withDanmaku.unmount();

    const withoutDanmaku = renderLoading({ ENABLE_DANMAKU: false });
    expect(getActionLabels(withoutDanmaku.container)).toEqual(['换源']);
  });
});
