import { act, fireEvent, render, screen } from '@testing-library/react';

import { DanmakuDisplaySettings } from '@/features/play/components/EpisodeSelector/DanmakuDisplaySettings';
import type { PlayerWithPlugins } from '@/features/play/lib/danmaku/attach';
import {
  type DanmakuDisplayPluginOption,
  DANMAKU_CONFIG_EVENT,
  DANMAKU_PLUGIN_NAME,
} from '@/features/play/lib/danmaku/display-settings';

function createMockPlayer(
  initialOption: Partial<DanmakuDisplayPluginOption> & {
    visible?: boolean;
  } = {},
) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let option: DanmakuDisplayPluginOption & { visible?: boolean } = {
    modes: [0, 1, 2],
    antiOverlap: true,
    synchronousPlayback: true,
    opacity: 0.7,
    margin: [10, '25%'],
    fontSize: 18,
    speed: 7.5,
    mount: document.createElement('div'),
    visible: true,
    OPACITY: {},
    FONT_SIZE: { min: 14, max: 40 },
    MARGIN: {
      steps: [
        { name: '1/4', value: [10, '75%'] },
        { name: '半屏', value: [10, '50%'] },
        { name: '3/4', value: [10, '25%'] },
        { name: '满屏', value: [10, 10] },
      ],
    },
    SPEED: {
      steps: [
        { name: '极慢', value: 10 },
        { name: '较慢', value: 7.5 },
        { name: '适中', value: 5 },
        { name: '较快', value: 2.5 },
        { name: '极快', value: 1 },
      ],
    },
    ...initialOption,
  };

  const config = jest.fn((patch: Record<string, unknown>) => {
    option = { ...option, ...patch };
    for (const fn of listeners.get(DANMAKU_CONFIG_EVENT) ?? []) {
      fn(option);
    }
  });

  const player: PlayerWithPlugins & {
    emitConfig: (nextPatch: Record<string, unknown>) => void;
    listenerCount: () => number;
  } = {
    plugins: {
      [DANMAKU_PLUGIN_NAME]: {
        get option() {
          return option;
        },
        config,
      },
    },
    on(event: never, handler: (...args: never[]) => unknown) {
      const set = listeners.get(event) ?? new Set();
      set.add(handler as unknown as (...args: unknown[]) => void);
      listeners.set(event, set);
    },
    off(event: never, handler?: (...args: never[]) => unknown) {
      if (!handler) {
        listeners.delete(event);
        return;
      }
      listeners
        .get(event)
        ?.delete(handler as unknown as (...args: unknown[]) => void);
    },
    emitConfig(nextPatch: Record<string, unknown>) {
      option = { ...option, ...nextPatch };
      for (const fn of listeners.get(DANMAKU_CONFIG_EVENT) ?? []) {
        fn(option);
      }
    },
    listenerCount() {
      return listeners.get(DANMAKU_CONFIG_EVENT)?.size ?? 0;
    },
  };

  return { player, config };
}

describe('DanmakuDisplaySettings', () => {
  it('renders nothing when player is null or plugin is not ready', () => {
    const { container, rerender } = render(
      <DanmakuDisplaySettings player={null} />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(<DanmakuDisplaySettings player={{ plugins: {} }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('reads current plugin options and writes expected config payloads', () => {
    const { player, config } = createMockPlayer({
      opacity: 1,
      fontSize: 18,
      margin: [10, '25%'],
      speed: 7.5,
      visible: false,
    });

    render(<DanmakuDisplaySettings player={player} />);

    expect(
      screen.getByRole('heading', { name: '显示', level: 3 }),
    ).toBeInTheDocument();

    // 初始状态校验（弹幕关闭时照常可调）
    expect(screen.getByRole('button', { name: '滚动' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: '顶部' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: '底部' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(
      screen.getByRole('switch', { name: '防止弹幕重叠' }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      screen.getByRole('switch', { name: '同步视频速度' }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('不透明度')).toHaveValue('100');
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3/4' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const fontSizeSlider = screen.getByLabelText('弹幕字号');
    expect(fontSizeSlider).toHaveAttribute('min', '14');
    expect(fontSizeSlider).toHaveAttribute('max', '40');
    expect(fontSizeSlider).toHaveValue('18');
    expect(screen.getByText('18px')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '较慢' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 按类型屏蔽：屏蔽顶部再取消
    fireEvent.click(screen.getByRole('button', { name: '顶部' }));
    expect(config).toHaveBeenLastCalledWith({ modes: [0, 2] });
    expect(screen.getByRole('button', { name: '顶部' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: '顶部' }));
    expect(config).toHaveBeenLastCalledWith({ modes: [0, 2, 1] });
    expect(screen.getByRole('button', { name: '顶部' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // 布尔开关
    fireEvent.click(screen.getByRole('switch', { name: '防止弹幕重叠' }));
    expect(config).toHaveBeenLastCalledWith({ antiOverlap: false });

    fireEvent.click(screen.getByRole('switch', { name: '同步视频速度' }));
    expect(config).toHaveBeenLastCalledWith({ synchronousPlayback: false });

    // 不透明度滑块
    fireEvent.change(screen.getByLabelText('不透明度'), {
      target: { value: '55' },
    });
    expect(config).toHaveBeenLastCalledWith({ opacity: 0.55 });
    expect(screen.getByText('55%')).toBeInTheDocument();

    // 显示区域
    fireEvent.click(screen.getByRole('button', { name: '半屏' }));
    expect(config).toHaveBeenLastCalledWith({ margin: [10, '50%'] });
    expect(screen.getByRole('button', { name: '半屏' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: '满屏' }));
    expect(config).toHaveBeenLastCalledWith({ margin: [10, 10] });

    // 弹幕字号滑块
    fireEvent.change(fontSizeSlider, { target: { value: '26' } });
    expect(config).toHaveBeenLastCalledWith({ fontSize: 26 });
    expect(screen.getByText('26px')).toBeInTheDocument();

    // 弹幕速度
    fireEvent.click(screen.getByRole('button', { name: '极快' }));
    expect(config).toHaveBeenLastCalledWith({ speed: 1 });
    expect(screen.getByRole('button', { name: '极快' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('syncs UI on external config events and cleans up on player switch or unmount', () => {
    const first = createMockPlayer({ opacity: 0.7, fontSize: 18 });
    const second = createMockPlayer({
      opacity: 0.4,
      fontSize: 30,
      margin: [10, '75%'],
      speed: 5,
      modes: [0],
    });

    const { rerender, unmount } = render(
      <DanmakuDisplaySettings player={first.player} />,
    );
    expect(first.player.listenerCount()).toBe(1);

    act(() => {
      first.player.emitConfig({
        opacity: 0.85,
        fontSize: 24,
        antiOverlap: false,
        margin: [10, 10],
        speed: 2.5,
        modes: [1, 2],
      });
    });

    expect(screen.getByText('85%')).toBeInTheDocument();
    expect(screen.getByText('24px')).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: '防止弹幕重叠' }),
    ).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: '满屏' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '较快' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '滚动' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 切换播放器实例
    rerender(<DanmakuDisplaySettings player={second.player} />);
    expect(first.player.listenerCount()).toBe(0);
    expect(second.player.listenerCount()).toBe(1);
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByText('30px')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1/4' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '适中' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    unmount();
    expect(second.player.listenerCount()).toBe(0);
  });
});
