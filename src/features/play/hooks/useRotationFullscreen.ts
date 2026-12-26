'use client';

import type Artplayer from 'artplayer';
import { type RefObject, useEffect, useRef } from 'react';

import { PHONE_LANDSCAPE_QUERY } from '@/hooks/usePhoneOrientation';
import { supportsContainerFullscreen } from '@/lib/player-utils';

/** auto 表示由转屏带入，转回竖屏时随之退出；manual 由用户点按钮进入。 */
export type PlayerFullscreenMode = 'none' | 'manual' | 'auto';

interface UseRotationFullscreenOptions {
  artPlayerRef: RefObject<Artplayer | null>;
  mode: PlayerFullscreenMode;
  /** 起播、换集或换源加载中，此时视频暂停不代表用户主动暂停 */
  loading: boolean;
  onEnter: () => void;
  onExit: () => void;
}

// 全屏会盖住面板、并让输入框失焦，正在操作时不打断
function isUserBusy(): boolean {
  return (
    document.querySelector('[role="dialog"][aria-modal="true"]') !== null ||
    Boolean(document.activeElement?.matches('input, textarea'))
  );
}

/** 无容器全屏的手机（iPhone）播放横版视频时，转横进入网页全屏，转回竖屏退出。 */
export function useRotationFullscreen(options: UseRotationFullscreenOptions) {
  const latestRef = useRef(options);
  latestRef.current = options;

  useEffect(() => {
    if (
      typeof window.matchMedia !== 'function' ||
      supportsContainerFullscreen()
    ) {
      return;
    }
    const landscape = window.matchMedia(PHONE_LANDSCAPE_QUERY);
    // 加载期间已转横，等真正开始播放再进全屏
    let pending = false;

    const enter = (video: HTMLVideoElement) => {
      const { mode, onEnter } = latestRef.current;
      if (
        mode === 'none' &&
        video.videoWidth > video.videoHeight &&
        !isUserBusy()
      ) {
        onEnter();
      }
    };
    const handleRotate = () => {
      pending = false;
      const { artPlayerRef, mode, loading, onExit } = latestRef.current;
      if (!landscape.matches) {
        if (mode === 'auto') onExit();
        return;
      }
      const video = artPlayerRef.current?.video;
      if (video && !video.paused && video.videoWidth > 0) enter(video);
      else if (loading) pending = true;
    };
    const handlePlaying = (event: Event) => {
      const video = latestRef.current.artPlayerRef.current?.video;
      if (!pending || !video || event.target !== video) return;
      pending = false;
      enter(video);
    };

    landscape.addEventListener('change', handleRotate);
    // 媒体事件不冒泡，播放器会随换集重建，统一在 document 捕获
    document.addEventListener('playing', handlePlaying, true);
    return () => {
      landscape.removeEventListener('change', handleRotate);
      document.removeEventListener('playing', handlePlaying, true);
    };
  }, []);
}
