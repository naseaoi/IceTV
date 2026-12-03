import { readFileSync } from 'fs';
import { Converter } from 'opencc-js/cn2t';
import { resolve } from 'path';

import {
  beginDanmakuLoadNotice,
  clearDanmakuLoadNotice,
  setDanmakuLoadNoticeVisibility,
  waitForDanmakuPlayerSwitch,
} from '@/features/play/lib/danmaku/load-notice';
import { type DisplayTextGlobals, toDisplayText } from '@/lib/display-text';
import { showTimedArtNotice } from '@/lib/player-utils';

jest.mock('@/lib/player-utils', () => ({
  showTimedArtNotice: jest.fn(),
}));

function createPlayer() {
  const $player = document.createElement('div');
  $player.className = 'art-video-player';
  document.body.append($player);
  return {
    notice: { show: '' },
    template: { $noticeInner: document.createElement('div'), $player },
  };
}

const loadingNotice = (player: ReturnType<typeof createPlayer>) =>
  player.template.$player.querySelector('.ice-danmaku-loading-notice');

describe('danmaku load notices', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    document.body.replaceChildren();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('延迟 300ms 显示加载胶囊，完成时先撤销胶囊再显示结果', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    const finish = beginDanmakuLoadNotice(player);
    jest.advanceTimersByTime(299);
    expect(loadingNotice(player)).toBeNull();
    jest.advanceTimersByTime(1);
    expect(loadingNotice(player)?.textContent).toBe('弹幕加载中…');
    expect(loadingNotice(player)?.querySelector('.ice-spinner')).not.toBeNull();
    jest.mocked(showTimedArtNotice).mockImplementationOnce(() => {
      expect(loadingNotice(player)).toBeNull();
    });
    finish({ status: 'loaded', count: 5 });
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '已装载5条弹幕',
      4000,
    );
    jest.advanceTimersByTime(1000);
    expect(loadingNotice(player)).toBeNull();
  });

  it('快速完成的任务不闪现加载胶囊', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    const finish = beginDanmakuLoadNotice(player);
    jest.advanceTimersByTime(200);
    finish({ status: 'empty' });
    jest.advanceTimersByTime(1000);
    expect(loadingNotice(player)).toBeNull();
    expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
  });

  it('视频可见前不显示胶囊，遮罩再次出现时收起', () => {
    const player = createPlayer();
    beginDanmakuLoadNotice(player);
    jest.advanceTimersByTime(1000);
    expect(loadingNotice(player)).toBeNull();
    setDanmakuLoadNoticeVisibility(player, true);
    expect(loadingNotice(player)).not.toBeNull();
    setDanmakuLoadNoticeVisibility(player, false);
    expect(loadingNotice(player)).toBeNull();
    clearDanmakuLoadNotice(player);
  });

  it('被替代任务与关闭后的迟到结果均不能复活状态', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    const oldFinish = beginDanmakuLoadNotice(player);
    jest.advanceTimersByTime(300);
    expect(loadingNotice(player)).not.toBeNull();
    const finish = beginDanmakuLoadNotice(player);
    expect(loadingNotice(player)).toBeNull();
    oldFinish({ status: 'error' });
    jest.advanceTimersByTime(300);
    expect(loadingNotice(player)).not.toBeNull();
    clearDanmakuLoadNotice(player);
    expect(loadingNotice(player)).toBeNull();
    finish({ status: 'loaded', count: 10 });
    setDanmakuLoadNoticeVisibility(player, true);
    jest.advanceTimersByTime(1000);
    expect(loadingNotice(player)).toBeNull();
    expect(showTimedArtNotice).not.toHaveBeenCalled();
  });

  it('关闭期间不创建胶囊，关闭早于延迟计时也会撤销', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    beginDanmakuLoadNotice(player, () => false);
    jest.advanceTimersByTime(300);
    expect(loadingNotice(player)).toBeNull();
    beginDanmakuLoadNotice(player);
    clearDanmakuLoadNotice(player);
    jest.advanceTimersByTime(300);
    expect(loadingNotice(player)).toBeNull();
  });

  it('加载胶囊向普通 notice 与长按倍速让位，结束后自动恢复', () => {
    // 直接运行生产样式，验证让位行为而非复制样式或断言布局快照。
    const css = readFileSync(
      resolve(process.cwd(), 'src/app/globals.css'),
      'utf8',
    );
    const style = document.createElement('style');
    style.textContent = css.slice(
      css.indexOf('/* --- 持续状态提示'),
      css.indexOf('/* --- 播放器内操作提示'),
    );
    document.body.append(style);
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    beginDanmakuLoadNotice(player);
    jest.advanceTimersByTime(300);
    const element = loadingNotice(player)!;
    expect(getComputedStyle(element).display).toBe('flex');
    player.template.$player.classList.add('art-notice-show');
    expect(getComputedStyle(element).display).toBe('none');
    player.template.$player.classList.remove('art-notice-show');
    expect(getComputedStyle(element).display).toBe('flex');
    const speed = document.createElement('div');
    speed.className = 'ice-fast-forward-notice';
    player.template.$player.append(speed);
    expect(getComputedStyle(element).display).toBe('none');
    speed.remove();
    expect(getComputedStyle(element).display).toBe('flex');
    expect(showTimedArtNotice).not.toHaveBeenCalled();
    clearDanmakuLoadNotice(player);
  });

  it('waits for the overlay to disappear before starting the full notice duration', () => {
    const player = createPlayer();
    beginDanmakuLoadNotice(player)({ status: 'loaded', count: 100 });
    jest.advanceTimersByTime(30_000);
    expect(showTimedArtNotice).not.toHaveBeenCalled();

    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '已装载100条弹幕',
      4000,
    );
    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ status: 'empty' } as const, '暂未获取到弹幕，可稍后重新加载'],
    [{ status: 'error' } as const, '弹幕加载失败，请尝试重新加载'],
    [
      { status: 'rate-limited', retryAfterSeconds: 23 } as const,
      '弹幕服务请求频繁，请 23 秒后重试',
    ],
  ])(
    'shows the outcome when loading finishes after playback starts',
    (result, message) => {
      const player = createPlayer();
      setDanmakuLoadNoticeVisibility(player, true);
      beginDanmakuLoadNotice(player)(result);
      expect(showTimedArtNotice).toHaveBeenCalledWith(player, message, 4000);
    },
  );

  it('discards both queued and late results from the previous episode', () => {
    const player = createPlayer();
    const previousResult = beginDanmakuLoadNotice(player);
    previousResult({ status: 'loaded', count: 10 });
    const currentResult = beginDanmakuLoadNotice(player);
    setDanmakuLoadNoticeVisibility(player, true);
    previousResult({ status: 'error' });
    expect(showTimedArtNotice).not.toHaveBeenCalled();

    currentResult({ status: 'loaded', count: 20 });
    expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '已装载20条弹幕',
      4000,
    );
  });

  it('does not show queued results after danmaku is turned off', () => {
    const player = createPlayer();
    const enabledRef = { current: true };
    beginDanmakuLoadNotice(
      player,
      () => enabledRef.current,
    )({ status: 'empty' });
    enabledRef.current = false;
    setDanmakuLoadNoticeVisibility(player, true);
    enabledRef.current = true;
    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).not.toHaveBeenCalled();
  });

  it('hides its displayed message when another loading overlay appears', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    beginDanmakuLoadNotice(player)({ status: 'empty' });
    player.template.$noticeInner.textContent = '暂未获取到弹幕，可稍后重新加载';
    player.notice.show = '暂未获取到弹幕，可稍后重新加载';
    setDanmakuLoadNoticeVisibility(player, false);
    expect(player.notice.show).toBe('');
  });

  it('does not clear an unrelated player notice', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    beginDanmakuLoadNotice(player)({ status: 'empty' });
    player.template.$noticeInner.textContent = '已切换到新源';
    player.notice.show = '已切换到新源';
    clearDanmakuLoadNotice(player);
    expect(player.notice.show).toBe('已切换到新源');
  });

  it('waits for player switch cleanup even after the overlay disappears', async () => {
    const player = createPlayer();
    let finishSwitch: (() => void) | undefined;
    const switching = new Promise<void>((resolve) => {
      finishSwitch = resolve;
    });
    waitForDanmakuPlayerSwitch(player, switching);
    beginDanmakuLoadNotice(player)({ status: 'loaded', count: 10 });
    setDanmakuLoadNoticeVisibility(player, true);
    expect(showTimedArtNotice).not.toHaveBeenCalled();
    finishSwitch?.();
    await switching;
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '已装载10条弹幕',
      4000,
    );
  });

  it('does not flush when an earlier switch finishes during a newer switch', async () => {
    const player = createPlayer();
    let finishFirst: (() => void) | undefined;
    let finishSecond: (() => void) | undefined;
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    waitForDanmakuPlayerSwitch(player, first);
    waitForDanmakuPlayerSwitch(player, second);
    beginDanmakuLoadNotice(player)({ status: 'empty' });
    setDanmakuLoadNoticeVisibility(player, true);
    finishFirst?.();
    await first;
    expect(showTimedArtNotice).not.toHaveBeenCalled();
    finishSecond?.();
    await second;
    expect(showTimedArtNotice).toHaveBeenCalledTimes(1);
  });

  it('waits for an older switch that resumes playback after the latest switch finishes', async () => {
    const player = createPlayer();
    let finishFirst: (() => void) | undefined;
    let finishSecond: (() => void) | undefined;
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    waitForDanmakuPlayerSwitch(player, first);
    waitForDanmakuPlayerSwitch(player, second);
    beginDanmakuLoadNotice(player)({ status: 'loaded', count: 819 });
    setDanmakuLoadNoticeVisibility(player, true);
    finishSecond?.();
    await second;
    expect(showTimedArtNotice).not.toHaveBeenCalled();
    finishFirst?.();
    await first;
    expect(showTimedArtNotice).toHaveBeenCalledWith(
      player,
      '已装载819条弹幕',
      4000,
    );
  });
});

describe('繁体 notice 的显示文本比较', () => {
  const globals = globalThis as DisplayTextGlobals;
  beforeEach(() => {
    document.documentElement.lang = 'zh-TW';
    globals.__ICETV_DISPLAY_CONVERTER__ = Converter({ from: 'cn', to: 'twp' });
    (showTimedArtNotice as jest.Mock).mockImplementation((player, message) => {
      const displayed = toDisplayText(message);
      player.notice.show = displayed;
      player.template.$noticeInner.textContent = displayed;
    });
  });
  afterEach(() => {
    document.documentElement.lang = '';
    delete globals.__ICETV_DISPLAY_CONVERTER__;
    (showTimedArtNotice as jest.Mock).mockReset();
  });

  it('隐藏自己的已转换提示，保留其他来源覆盖的提示', () => {
    const player = createPlayer();
    setDanmakuLoadNoticeVisibility(player, true);
    beginDanmakuLoadNotice(player)({ status: 'loaded', count: 10 });
    expect(player.notice.show).toBe('已裝載10條彈幕');
    clearDanmakuLoadNotice(player);
    expect(player.notice.show).toBe('');

    beginDanmakuLoadNotice(player)({ status: 'empty' });
    player.notice.show = '其他提示';
    player.template.$noticeInner.textContent = '其他提示';
    clearDanmakuLoadNotice(player);
    expect(player.notice.show).toBe('其他提示');
  });
});
