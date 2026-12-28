import type Artplayer from 'artplayer';

import {
  bindDanmakuSettingPersistence,
  createDanmakuPluginIfEnabled,
  ensureDanmakuLoaded,
  reloadDanmaku,
} from '@/features/play/lib/danmaku/attach';
import { setDanmakuLoadNoticeVisibility } from '@/features/play/lib/danmaku/load-notice';
import { createDanmakuPlugin } from '@/features/play/lib/danmaku/plugin';
import { loadDanmakuForEpisode } from '@/features/play/lib/danmaku/resolve';
import {
  type DanmakuItem,
  DanmakuRateLimitError,
} from '@/features/play/lib/danmaku/types';
import { showTimedArtNotice } from '@/lib/player-utils';

jest.mock('@/features/play/lib/danmaku/plugin', () => ({
  createDanmakuPlugin: jest.fn(),
  loadDanmakuPluginModule: jest.fn(),
}));
jest.mock('@/features/play/lib/danmaku/resolve', () => ({
  loadDanmakuForEpisode: jest.fn(),
}));
jest.mock('@/lib/runtime-config', () => ({
  getRuntimeConfig: () => ({ ENABLE_DANMAKU: true }),
}));
jest.mock('@/lib/player-utils', () => ({
  showTimedArtNotice: jest.fn(),
}));

const context = {
  source: 'source-a',
  videoId: 'video-a',
  episodeIndex: 0,
  matchEpisodeIndex: 0,
  searchTitle: '测试影片',
  searchYear: '2026',
};
const items: DanmakuItem[] = [
  { text: 'test', time: 1, mode: 0, color: '#ffffff' },
];
const mockLoad = loadDanmakuForEpisode as jest.MockedFunction<
  typeof loadDanmakuForEpisode
>;

async function createPlayer(enabledRef = { current: true }) {
  const handlers = new Map<string, (payload?: unknown) => unknown>();
  const option = { danmuku: async () => [] as DanmakuItem[] };
  const api = {
    option,
    reset: jest.fn(),
    load: jest.fn(async () => {
      const loaded = await option.danmuku();
      handlers.get('artplayerPluginDanmuku:loaded')?.(loaded);
    }),
  };
  const player = {
    notice: { show: '' },
    plugins: { artplayerPluginDanmuku: api },
    on: (event: string, handler: (payload?: unknown) => unknown) => {
      const previous = handlers.get(event);
      handlers.set(event, (payload) => {
        previous?.(payload);
        return handler(payload);
      });
    },
  } as unknown as Artplayer;
  let initialTask: Promise<void> | undefined;
  (createDanmakuPlugin as jest.Mock).mockImplementation(
    async ({ loadItems }) =>
      () => {
        option.danmuku = loadItems;
        initialTask = api.load();
        return api;
      },
  );
  const plugin = await createDanmakuPluginIfEnabled(context, enabledRef);
  plugin?.(player);
  return { player, api, initialTask, handlers, enabledRef };
}

describe('attached danmaku result notices', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockLoad.mockResolvedValue(items);
  });

  it.each(['initial', 'reload'] as const)(
    '%s 加载中关闭再立即开启会完整重载，旧任务不报空数据且恢复提示',
    async (stage) => {
      let finish!: () => void;
      let oldEnabled!: () => boolean;
      const pauseLoad = () =>
        mockLoad.mockImplementationOnce(async (_context, isEnabled) => {
          oldEnabled = isEnabled;
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          return isEnabled() ? items : [];
        });
      if (stage === 'initial') pauseLoad();
      const { player, initialTask, enabledRef, api, handlers } =
        await createPlayer();
      let pending = initialTask;
      if (stage === 'reload') {
        await initialTask;
        pauseLoad();
        pending = reloadDanmaku(player, context, enabledRef, {
          forcePluginReload: true,
        }).then(() => {});
        // 重载串接在首次加载 Promise 之后。
        await Promise.resolve();
        await Promise.resolve();
      }
      let reopened: Promise<void> | undefined;
      bindDanmakuSettingPersistence(player, {
        enabledRef,
        onEnable: () => {
          reopened = ensureDanmakuLoaded(player, context, enabledRef);
        },
      });
      handlers.get('artplayerPluginDanmuku:hide')?.();
      expect(oldEnabled()).toBe(false);
      handlers.get('artplayerPluginDanmuku:show')?.();
      expect(enabledRef.current).toBe(true);
      expect(oldEnabled()).toBe(false);
      setDanmakuLoadNoticeVisibility(player, true);
      expect(showTimedArtNotice).not.toHaveBeenCalled();
      finish();
      await pending;
      await reopened;
      expect(api.load).toHaveBeenCalledTimes(stage === 'initial' ? 2 : 3);
      expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
      expect(showTimedArtNotice).toHaveBeenLastCalledWith(
        player,
        '已装载1条弹幕',
        4000,
      );
      await ensureDanmakuLoaded(player, context, enabledRef);
      expect(api.load).toHaveBeenCalledTimes(stage === 'initial' ? 2 : 3);
    },
  );

  it('defers the real plugin queue count until the playback overlay is removed', async () => {
    const { player, initialTask } = await createPlayer();
    await initialTask;
    expect(showTimedArtNotice).not.toHaveBeenCalled();
    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '已装载1条弹幕',
      4000,
    );
  });

  it('returns the loaded queue count and announces a manual reload', async () => {
    const { player, initialTask, enabledRef } = await createPlayer();
    await initialTask;
    setDanmakuLoadNoticeVisibility(player, true);
    await expect(
      reloadDanmaku(player, context, enabledRef, {
        forcePluginReload: true,
        refreshData: true,
      }),
    ).resolves.toEqual({ status: 'loaded', count: 1 });
    expect(showTimedArtNotice).toHaveBeenLastCalledWith(
      player,
      '弹幕重载成功，已装载 1 条弹幕',
      4000,
    );
  });

  it.each([
    {
      label: '外部失败且站内有数据',
      errors: [new Error('external')],
      data: items,
      status: 'loaded',
      message: '已装载1条弹幕',
    },
    {
      label: '短剧站内失败',
      errors: [new Error('site')],
      data: [],
      status: 'error',
      message: '弹幕加载失败，请尝试重新加载',
    },
    {
      label: '全空无失败',
      errors: [],
      data: [],
      status: 'empty',
      message: '暂未获取到弹幕，可稍后重新加载',
    },
    {
      label: '全部失败',
      errors: [new Error('external'), new Error('site')],
      data: [],
      status: 'error',
      message: '弹幕加载失败，请尝试重新加载',
    },
    {
      label: '外部限流且站内有数据',
      errors: [new DanmakuRateLimitError(12)],
      data: items,
      status: 'loaded',
      message: '已装载1条弹幕',
    },
    {
      label: '外部限流且站内失败',
      errors: [new DanmakuRateLimitError(12), new Error('site')],
      data: [],
      status: 'rate-limited',
      message: '弹幕服务请求频繁，请 12 秒后重试',
    },
  ])(
    '$label 按最终队列决定首载与主动重载的结果',
    async ({ errors, data, status, message }) => {
      mockLoad.mockImplementation(async (_context, _enabled, options) => {
        errors.forEach((error) => options?.onError?.(error));
        return data;
      });
      const { player, initialTask, enabledRef, api } = await createPlayer();
      await initialTask;
      setDanmakuLoadNoticeVisibility(player, true);
      expect(showTimedArtNotice).toHaveBeenLastCalledWith(
        player,
        message,
        4000,
      );
      if (status === 'loaded' || status === 'empty') {
        await ensureDanmakuLoaded(player, context, enabledRef);
        expect(api.load).toHaveBeenCalledTimes(1);
      }
      const result = await reloadDanmaku(player, context, enabledRef, {
        forcePluginReload: true,
        refreshData: true,
      });
      expect(result.status).toBe(status);
      if (status === 'loaded') {
        expect(result).toEqual({ status: 'loaded', count: data.length });
        expect(showTimedArtNotice).toHaveBeenLastCalledWith(
          player,
          '弹幕重载成功，已装载 1 条弹幕',
          4000,
        );
      }
    },
  );

  it('returns resolver errors instead of reporting an empty successful reload', async () => {
    const { player, initialTask, enabledRef } = await createPlayer();
    await initialTask;
    mockLoad.mockImplementationOnce(async (_context, _enabled, options) => {
      options?.onError?.(new Error('upstream failed'));
      return [];
    });
    await expect(
      reloadDanmaku(player, context, enabledRef, {
        forcePluginReload: true,
        refreshData: true,
      }),
    ).resolves.toEqual({ status: 'error' });
  });

  it('reports disabled and unavailable reloads explicitly', async () => {
    const { player, initialTask, enabledRef } = await createPlayer();
    await initialTask;
    enabledRef.current = false;
    await expect(
      reloadDanmaku(player, context, enabledRef, {
        forcePluginReload: true,
        refreshData: true,
      }),
    ).resolves.toEqual({ status: 'disabled' });
    await expect(reloadDanmaku(null, context, enabledRef)).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('reports resolver failure rather than the empty queue emitted by the plugin', async () => {
    mockLoad.mockImplementationOnce(async (_context, _isEnabled, options) => {
      options?.onError?.();
      return [];
    });
    const { player, initialTask, enabledRef, api } = await createPlayer();
    await initialTask;
    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '弹幕加载失败，请尝试重新加载',
      4000,
    );

    await ensureDanmakuLoaded(player, context, enabledRef);
    expect(api.load).toHaveBeenCalledTimes(2);
    expect(showTimedArtNotice).toHaveBeenLastCalledWith(
      player,
      '已装载1条弹幕',
      4000,
    );
  });

  it('waits for initial plugin loading before reloading and suppresses the old episode result', async () => {
    let finishInitial: ((value: DanmakuItem[]) => void) | undefined;
    mockLoad.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishInitial = resolve;
        }),
    );
    const { player, initialTask, enabledRef, api } = await createPlayer();
    const nextLoad = reloadDanmaku(
      player,
      { ...context, episodeIndex: 1 },
      enabledRef,
    );
    setDanmakuLoadNoticeVisibility(player, true);
    await Promise.resolve();
    expect(api.load).toHaveBeenCalledTimes(1);
    finishInitial?.(items);
    await initialTask;
    await nextLoad;
    expect(api.load).toHaveBeenCalledTimes(2);
    expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
    expect(mockLoad.mock.calls[1][0].episodeIndex).toBe(1);
  });

  it('does not report disabled loading as an empty success', async () => {
    mockLoad.mockResolvedValue([]);
    const { player, initialTask } = await createPlayer({ current: false });
    await initialTask;
    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).not.toHaveBeenCalled();
  });

  it('reports plugin reload errors once and allows a retry', async () => {
    const { player, initialTask, api, handlers, enabledRef } =
      await createPlayer();
    await initialTask;
    setDanmakuLoadNoticeVisibility(player, true);
    jest.mocked(showTimedArtNotice).mockClear();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    api.load.mockImplementationOnce(async () => {
      handlers.get('artplayerPluginDanmuku:error')?.(new Error('plugin error'));
      throw new Error('plugin error');
    });
    await reloadDanmaku(player, context, enabledRef, {
      forcePluginReload: true,
    });
    expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '弹幕加载失败，请尝试重新加载',
      4000,
    );
    await ensureDanmakuLoaded(player, context, enabledRef);
    expect(showTimedArtNotice).toHaveBeenLastCalledWith(
      player,
      '已装载1条弹幕',
      4000,
    );
    warning.mockRestore();
  });

  it('ignores late results after player destruction', async () => {
    let finishInitial: ((value: DanmakuItem[]) => void) | undefined;
    mockLoad.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishInitial = resolve;
        }),
    );
    const { player, initialTask, handlers } = await createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    handlers.get('destroy')?.();
    finishInitial?.(items);
    await initialTask;
    expect(showTimedArtNotice).not.toHaveBeenCalled();
  });
});
