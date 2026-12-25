import type Artplayer from 'artplayer';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import { resolveActivePlayTime } from '@/features/play/lib/episodeResumePolicy';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import { toDisplayText } from '@/lib/display-text';
import {
  writeAutoPlayNextEnabled,
  writeBlockAdEnabled,
} from '@/lib/local-preferences';
import {
  destroyManagedHls,
  runManagedVideoCleanup,
} from '@/lib/player-runtime';
import { OPEN_PLAYER_SHORTCUTS_EVENT } from '@/lib/player-shortcuts';
import {
  createPlayerFullscreenControls,
  destroyArtPlayer,
  formatTime,
} from '@/lib/player-utils';
import { showToast } from '@/lib/toast';
import type { SkipConfig } from '@/lib/types';
import { getErrorMessage } from '@/lib/user-facing-error';

type ArtPlayerSettingsOptions = {
  artPlayerRef: MutableRefObject<Artplayer | null>;
  blockAdEnabled: boolean;
  autoPlayNextEnabled: boolean;
  autoPlayNextEnabledRef: MutableRefObject<boolean>;
  skipConfigRef: MutableRefObject<SkipConfig>;
  resumeTimeRef: MutableRefObject<number | null>;
  resumeModeRef: MutableRefObject<ResumeMode>;
  stableCurrentTimeRef: MutableRefObject<number>;
  clearTargetEpisodeProgressRef: MutableRefObject<boolean>;
  setBlockAdEnabled: Dispatch<SetStateAction<boolean>>;
  setAutoPlayNextEnabled: Dispatch<SetStateAction<boolean>>;
  handleSkipConfigChange: (newConfig: SkipConfig) => Promise<void>;
  followerRef?: MutableRefObject<boolean>;
};

type ArtPlayerControlsOptions = {
  handleNextEpisode: () => void;
  onToggleFallbackFullscreen?: () => void;
};

const AD_BLOCK_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><text x="12" y="12" font-size="11" font-weight="bold" text-anchor="middle" dominant-baseline="central" fill="#ffffff">AD</text><path d="M4 19L20 5" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/></svg>';

// lucide ListVideo
const AUTO_PLAY_NEXT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/><path d="m16 12 5 3-5 3v-6Z"/></svg>';

const SKIP_INTRO_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 6L5 18" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>';

const SKIP_OUTRO_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><path d="M19 6L19 18" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/></svg>';

/** 销毁当前播放器并记下位置，随后变更去广告等初始化参数即会原位重建。 */
export function releasePlayerKeepingPosition({
  artPlayerRef,
  resumeTimeRef,
  resumeModeRef,
  stableCurrentTimeRef,
  clearTargetEpisodeProgressRef,
}: Pick<
  ArtPlayerSettingsOptions,
  | 'artPlayerRef'
  | 'resumeTimeRef'
  | 'resumeModeRef'
  | 'stableCurrentTimeRef'
  | 'clearTargetEpisodeProgressRef'
>): void {
  const player = artPlayerRef.current;
  if (!player) return;
  const resumeTime = resolveActivePlayTime({
    targetEpisodePending: clearTargetEpisodeProgressRef.current,
    playerCurrentTime: player.currentTime || 0,
    pendingResumeTime: resumeTimeRef.current,
    stableCurrentTime: stableCurrentTimeRef.current,
  });
  if (resumeTime > 1) {
    resumeTimeRef.current = resumeTime;
    resumeModeRef.current = 'forced';
  }
  artPlayerRef.current = null;
  const managedVideo = player.video;
  runManagedVideoCleanup(managedVideo);
  destroyManagedHls(managedVideo);
  destroyArtPlayer(player);
}

export function createArtPlayerSettings({
  artPlayerRef,
  blockAdEnabled,
  autoPlayNextEnabled,
  autoPlayNextEnabledRef,
  skipConfigRef,
  resumeTimeRef,
  resumeModeRef,
  stableCurrentTimeRef,
  clearTargetEpisodeProgressRef,
  setBlockAdEnabled,
  setAutoPlayNextEnabled,
  handleSkipConfigChange,
  followerRef,
}: ArtPlayerSettingsOptions) {
  return [
    {
      name: '去广告',
      html: toDisplayText('去广告'),
      icon: AD_BLOCK_ICON,
      switch: blockAdEnabled,
      onSwitch: function (item: { switch?: boolean }) {
        if (followerRef?.current) {
          showToast('观影室内去广告跟随房主设置');
          return Boolean(item.switch);
        }
        const newVal = !item.switch;
        try {
          if (!writeBlockAdEnabled(newVal))
            showToast('设置未能保存，刷新后会恢复', 'error', {
              key: 'local-preference-save',
            });
          releasePlayerKeepingPosition({
            artPlayerRef,
            resumeTimeRef,
            resumeModeRef,
            stableCurrentTimeRef,
            clearTargetEpisodeProgressRef,
          });
          setBlockAdEnabled(newVal);
        } catch (error) {
          writeBlockAdEnabled(Boolean(item.switch));
          setBlockAdEnabled(Boolean(item.switch));
          showToast(
            getErrorMessage(error, '去广告设置未能生效，请重试'),
            'error',
          );
          return Boolean(item.switch);
        }
        return newVal;
      },
    },
    {
      name: '自动连播',
      html: toDisplayText('自动连播'),
      icon: AUTO_PLAY_NEXT_ICON,
      switch: autoPlayNextEnabled,
      onSwitch: function (item: { switch?: boolean }) {
        const newVal = !item.switch;
        if (!writeAutoPlayNextEnabled(newVal))
          showToast('设置未能保存，刷新后会恢复', 'error', {
            key: 'local-preference-save',
          });
        autoPlayNextEnabledRef.current = newVal;
        setAutoPlayNextEnabled(newVal);
        return newVal;
      },
    },
    {
      name: '跳过片头片尾',
      html: toDisplayText('跳过片头片尾'),
      switch: skipConfigRef.current.enable,
      onSwitch: function (item: { switch?: boolean }) {
        // handleSkipConfigChange 会同步 setting.update 改写 item.switch，返回值必须先取
        const enable = !item.switch;
        handleSkipConfigChange({ ...skipConfigRef.current, enable });
        return enable;
      },
    },
    {
      html: toDisplayText('删除跳过配置'),
      onClick: function () {
        handleSkipConfigChange({
          enable: false,
          intro_time: 0,
          outro_time: 0,
        });
        return '';
      },
    },
    {
      name: '设置片头',
      html: toDisplayText('设置片头'),
      icon: SKIP_INTRO_ICON,
      tooltip:
        skipConfigRef.current.intro_time === 0
          ? toDisplayText('设置片头时间')
          : `${formatTime(skipConfigRef.current.intro_time)}`,
      onClick: function () {
        const currentTime = artPlayerRef.current?.currentTime || 0;
        if (currentTime > 0) {
          const newConfig = {
            ...skipConfigRef.current,
            intro_time: currentTime,
          };
          handleSkipConfigChange(newConfig);
          return `${formatTime(currentTime)}`;
        }
      },
    },
    {
      name: '设置片尾',
      html: toDisplayText('设置片尾'),
      icon: SKIP_OUTRO_ICON,
      tooltip:
        skipConfigRef.current.outro_time >= 0
          ? toDisplayText('设置片尾时间')
          : `-${formatTime(-skipConfigRef.current.outro_time)}`,
      onClick: function () {
        const outroTime =
          -(
            (artPlayerRef.current?.duration ?? 0) -
            (artPlayerRef.current?.currentTime ?? 0)
          ) || 0;
        if (outroTime < 0) {
          const newConfig = {
            ...skipConfigRef.current,
            outro_time: outroTime,
          };
          handleSkipConfigChange(newConfig);
          return `-${formatTime(-outroTime)}`;
        }
      },
    },
  ];
}

export const NEXT_EPISODE_CONTROL_NAME = 'nextEpisode';

// 单集与末集没有下一集，隐藏按钮而不是留一个点了没反应的入口
export function syncNextEpisodeControl(
  player: Artplayer,
  hasNextEpisode: boolean,
) {
  const control = (
    player.controls as unknown as Record<string, HTMLElement | undefined>
  )[NEXT_EPISODE_CONTROL_NAME];
  if (control) control.style.display = hasNextEpisode ? '' : 'none';
}

export function createArtPlayerControls({
  handleNextEpisode,
  onToggleFallbackFullscreen,
}: ArtPlayerControlsOptions) {
  return [
    ...createPlayerFullscreenControls(onToggleFallbackFullscreen),
    {
      name: NEXT_EPISODE_CONTROL_NAME,
      position: 'left',
      index: 13,
      html: '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg></i>',
      tooltip: toDisplayText('播放下一集'),
      click: function () {
        handleNextEpisode();
      },
    },
  ];
}

export function createArtPlayerContextmenus() {
  return [
    {
      html: toDisplayText('快捷键配置'),
      index: 30,
      click(this: Artplayer) {
        this.contextmenu.show = false;
        window.dispatchEvent(new CustomEvent(OPEN_PLAYER_SHORTCUTS_EVENT));
      },
    },
  ];
}
