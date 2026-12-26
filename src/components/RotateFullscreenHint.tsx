'use client';

import type Artplayer from 'artplayer';
import { type RefObject, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { usePhoneOrientation } from '@/hooks/usePhoneOrientation';
import { usePresence } from '@/hooks/usePresence';
import {
  consumeRotateFullscreenHint,
  finishRotateFullscreenHint,
} from '@/lib/local-preferences';
import { supportsContainerFullscreen } from '@/lib/player-utils';

const HINT_DURATION_MS = 4_500;
const FADE_MS = 200;

interface RotateFullscreenHintProps {
  /** 播放器是否处于站内全屏（含竖屏沉浸承载的全屏） */
  fullscreen: boolean;
  artPlayerRef: RefObject<Artplayer | null>;
}

/** 网页读不到方向锁定，竖持全屏看横版视频时统一提示横持，并附解锁说明。 */
export function RotateFullscreenHint({
  fullscreen,
  artPlayerRef,
}: RotateFullscreenHintProps) {
  const orientation = usePhoneOrientation();
  const [open, setOpen] = useState(false);
  const { mounted, visible } = usePresence(open, FADE_MS);

  useEffect(() => {
    // 支持容器全屏的手机进全屏时已自动锁定横屏
    if (!fullscreen || !orientation || supportsContainerFullscreen()) return;
    if (orientation === 'landscape') {
      finishRotateFullscreenHint();
      return;
    }
    const video = artPlayerRef.current?.video;
    if (!video || video.videoWidth <= video.videoHeight) return;
    if (!consumeRotateFullscreenHint()) return;

    setOpen(true);
    const timer = window.setTimeout(() => setOpen(false), HINT_DURATION_MS);
    return () => {
      window.clearTimeout(timer);
      setOpen(false);
    };
  }, [fullscreen, orientation, artPlayerRef]);

  const close = () => setOpen(false);
  useCloseOnBack(open, close);

  if (!mounted) return null;

  return createPortal(
    // 网页全屏的播放器挂在 body 且 z-index 为 9999
    <div
      role='status'
      onClick={close}
      className={`fixed inset-0 z-[10000] flex touch-none flex-col items-center justify-center bg-black/80 px-8 text-center text-white transition-opacity duration-200 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <svg
        viewBox='0 0 96 96'
        fill='none'
        aria-hidden='true'
        className='h-28 w-28'
      >
        <g className='rotate-hint-phone'>
          <rect
            x='25'
            y='6'
            width='46'
            height='84'
            rx='9'
            stroke='currentColor'
            strokeWidth='2.5'
          />
          <path
            d='M43 12h10'
            stroke='currentColor'
            strokeWidth='2.5'
            strokeLinecap='round'
          />
        </g>
        <g className='rotate-hint-screen'>
          <rect
            x='15'
            y='29.5'
            width='66'
            height='37'
            rx='3'
            fill='currentColor'
            fillOpacity='0.22'
          />
          <path
            d='M44 41.5v13l10.5-6.5z'
            fill='currentColor'
            stroke='currentColor'
            strokeWidth='2'
            strokeLinejoin='round'
          />
        </g>
      </svg>
      <p className='mt-5 text-lg font-medium'>横持手机，全屏观看</p>
      <p className='mt-2 text-sm leading-6 text-white/70'>
        画面没有转动？请在控制中心关闭「竖排方向锁定」
      </p>
    </div>,
    document.body,
  );
}
