import { SPINNER_MARKUP } from '@/components/Spinner';
import { getDanmakuReloadFeedback } from '@/features/play/lib/danmaku/reload-feedback';
import {
  type DanmakuLoadResult,
  DanmakuRateLimitError,
} from '@/features/play/lib/danmaku/types';
import { toDisplayText } from '@/lib/display-text';
import { showTimedArtNotice } from '@/lib/player-utils';

export type { DanmakuLoadResult } from '@/features/play/lib/danmaku/types';

type NoticePlayer = NonNullable<Parameters<typeof showTimedArtNotice>[0]> & {
  template?: { $noticeInner?: HTMLElement; $player?: HTMLElement };
};

interface DanmakuNoticeState {
  visible: boolean;
  isEnabled: () => boolean;
  loadId: symbol;
  reload: boolean;
  loading: boolean;
  delayElapsed: boolean;
  delayTimer?: ReturnType<typeof setTimeout>;
  loadingElement?: HTMLElement;
  pending: DanmakuLoadResult | null;
  displayedMessage: string | null;
  switchTasks: Set<Promise<unknown>>;
  latestSwitchTask: Promise<unknown> | null;
}

const noticeStates = new WeakMap<object, DanmakuNoticeState>();
const DANMAKU_NOTICE_DURATION_MS = 4000;
const DANMAKU_LOADING_DELAY_MS = 300;

function getNoticeState(player: NoticePlayer): DanmakuNoticeState {
  let state = noticeStates.get(player);
  if (!state) {
    state = {
      visible: false,
      isEnabled: () => true,
      loadId: Symbol(),
      reload: false,
      loading: false,
      delayElapsed: false,
      pending: null,
      displayedMessage: null,
      switchTasks: new Set(),
      latestSwitchTask: null,
    };
    noticeStates.set(player, state);
  }
  return state;
}

function hideDisplayedNotice(player: NoticePlayer, state: DanmakuNoticeState) {
  if (
    state.displayedMessage &&
    player.notice &&
    player.template?.$noticeInner?.textContent === state.displayedMessage
  ) {
    player.notice.show = '';
  }
  state.displayedMessage = null;
}

function updateLoadingNotice(player: NoticePlayer, state: DanmakuNoticeState) {
  const show =
    state.loading &&
    state.delayElapsed &&
    state.visible &&
    state.switchTasks.size === 0 &&
    state.isEnabled();
  if (!show) {
    state.loadingElement?.remove();
    state.loadingElement = undefined;
    return;
  }
  const container = player.template?.$player;
  if (!container || state.loadingElement) return;
  const element = document.createElement('div');
  element.className = 'ice-danmaku-loading-notice';
  element.setAttribute('role', 'status');
  const inner = document.createElement('div');
  inner.className = 'ice-danmaku-loading-notice-inner';
  inner.innerHTML = SPINNER_MARKUP;
  inner.append(document.createTextNode(toDisplayText('弹幕加载中…')));
  element.append(inner);
  container.append(element);
  state.loadingElement = element;
}

function finishLoadingNotice(state: DanmakuNoticeState) {
  state.loading = false;
  clearTimeout(state.delayTimer);
  state.delayTimer = undefined;
  state.loadingElement?.remove();
  state.loadingElement = undefined;
}

function flushNotice(player: NoticePlayer, state: DanmakuNoticeState) {
  updateLoadingNotice(player, state);
  if (!state.isEnabled()) state.pending = null;
  if (!state.visible || state.switchTasks.size > 0 || !state.pending) return;

  const result = state.pending;
  const message = state.reload
    ? getDanmakuReloadFeedback(result).message
    : result.status === 'loaded'
      ? `已装载${result.count}条弹幕`
      : result.status === 'empty'
        ? '暂未获取到弹幕，可稍后重新加载'
        : result.status === 'rate-limited'
          ? new DanmakuRateLimitError(result.retryAfterSeconds).message
          : '弹幕加载失败，请尝试重新加载';
  state.pending = null;
  state.displayedMessage = toDisplayText(message);
  showTimedArtNotice(player, message, DANMAKU_NOTICE_DURATION_MS);
}

export function clearDanmakuLoadNotice(player: NoticePlayer): void {
  const state = getNoticeState(player);
  state.loadId = Symbol();
  state.pending = null;
  finishLoadingNotice(state);
  hideDisplayedNotice(player, state);
}

export function beginDanmakuLoadNotice(
  player: NoticePlayer,
  isEnabled: () => boolean = () => true,
  reload = false,
): (result: DanmakuLoadResult) => void {
  const state = getNoticeState(player);
  clearDanmakuLoadNotice(player);
  const loadId = Symbol();
  state.loadId = loadId;
  state.isEnabled = isEnabled;
  state.reload = reload;
  state.loading = isEnabled();
  state.delayElapsed = false;
  if (state.loading) {
    state.delayTimer = setTimeout(() => {
      state.delayTimer = undefined;
      state.delayElapsed = true;
      updateLoadingNotice(player, state);
    }, DANMAKU_LOADING_DELAY_MS);
  }

  return (result) => {
    if (state.loadId !== loadId || !state.loading) return;
    finishLoadingNotice(state);
    state.pending = result;
    flushNotice(player, state);
  };
}

export function setDanmakuLoadNoticeVisibility(
  player: NoticePlayer | null,
  visible: boolean,
): void {
  if (!player) return;
  const state = getNoticeState(player);
  state.visible = visible;
  updateLoadingNotice(player, state);
  if (!visible) {
    hideDisplayedNotice(player, state);
    return;
  }
  flushNotice(player, state);
}

export function waitForDanmakuPlayerSwitch(
  player: NoticePlayer,
  task: Promise<unknown>,
): void {
  const state = getNoticeState(player);
  state.switchTasks.add(task);
  state.latestSwitchTask = task;
  updateLoadingNotice(player, state);
  hideDisplayedNotice(player, state);
  void task.then(
    () => {
      state.switchTasks.delete(task);
      flushNotice(player, state);
    },
    () => {
      state.switchTasks.delete(task);
      if (state.latestSwitchTask === task) {
        clearDanmakuLoadNotice(player);
      } else {
        flushNotice(player, state);
      }
    },
  );
}
