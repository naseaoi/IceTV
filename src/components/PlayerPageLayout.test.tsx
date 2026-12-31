import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { PlayerPageLayout } from '@/components/PlayerPageLayout';

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('@/components/PlayerShortcutsModal', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/features/season-skin/components/SeasonDecor', () => ({
  SeasonTitleGarland: () => null,
}));

jest.mock('@/hooks/useBackNavigation', () => ({
  useBackNavigation: () => jest.fn(),
}));

jest.mock('@/hooks/useCloseOnBack', () => ({
  useCloseOnBack: jest.fn(),
}));

jest.mock('@/components/user-menu/useBodyScrollLock', () => ({
  useBodyScrollLock: jest.fn(),
}));

describe('PlayerPageLayout', () => {
  const baseProps = {
    activePath: '/play',
    title: '很长的测试影片标题',
    titleFallback: '影片标题',
    isPanelCollapsed: false,
    onTogglePanel: jest.fn(),
    artRef: { current: null },
    rightPanel: <div>右侧面板</div>,
  };

  it('在桌面和窄屏标题行右端渲染 titleAside，并与 titleActions 共存', () => {
    const { container } = render(
      <PlayerPageLayout
        {...baseProps}
        titleSuffix='第1集'
        titleActions={<button type='button'>操作按钮</button>}
        titleAside={<button type='button'>3人在看</button>}
      />,
    );

    const headings = Array.from(
      container.querySelectorAll('[data-player-heading]'),
    );
    expect(headings).toHaveLength(2);

    // 桌面标题行：titleActions 与 titleAside 并排在右侧
    const [desktopHeading, mobileHeading] = headings;
    expect(desktopHeading).toContainElement(
      screen.getAllByRole('button', { name: '操作按钮' })[0],
    );
    expect(desktopHeading).toContainElement(
      screen.getAllByRole('button', { name: '3人在看' })[0],
    );

    // 窄屏标题行：titleAside 与标题同处第一行，titleActions 仍在下方独立一行
    const mobileTitleRow = mobileHeading.firstElementChild as HTMLElement;
    const mobileActionButton = screen.getAllByRole('button', {
      name: '操作按钮',
    })[1];
    const mobileAsideButton = screen.getAllByRole('button', {
      name: '3人在看',
    })[1];
    expect(mobileTitleRow).toContainElement(mobileAsideButton);
    expect(mobileTitleRow).not.toContainElement(mobileActionButton);
    expect(mobileHeading).toContainElement(mobileActionButton);
  });

  it('竖屏沉浸时隐藏标题行与 titleAside', () => {
    const { container } = render(
      <PlayerPageLayout
        {...baseProps}
        immersive
        titleAside={<button type='button'>3人在看</button>}
      />,
    );

    const headings = Array.from(
      container.querySelectorAll('[data-player-heading]'),
    );
    headings.forEach((heading) => {
      expect(heading).toHaveClass('hidden');
    });
  });
});
