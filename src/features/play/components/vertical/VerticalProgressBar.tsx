'use client';

import type Artplayer from 'artplayer';
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { usePlayerVideoElement } from '@/features/play/hooks/usePlayerVideoElement';
import { formatTime } from '@/lib/player-utils';

const KEY_SEEK_STEP = 5;

interface VerticalProgressBarProps {
  artRef: RefObject<HTMLDivElement | null>;
  artPlayerRef?: RefObject<Artplayer | null>;
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function readBufferedEnd(video: HTMLVideoElement): number {
  try {
    if (!video.buffered || video.buffered.length === 0) return 0;
    const current = video.currentTime || 0;
    for (let i = 0; i < video.buffered.length; i += 1) {
      const start = video.buffered.start(i);
      const end = video.buffered.end(i);
      if (current >= start - 0.5 && current <= end + 0.5) {
        return end;
      }
    }
    return video.buffered.end(video.buffered.length - 1);
  } catch {
    return 0;
  }
}

export function VerticalProgressBar({
  artRef,
  artPlayerRef,
}: VerticalProgressBarProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<{
    id: number;
    target: HTMLDivElement;
    ratio: number;
  } | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const dragging = dragRatio !== null;

  const video = usePlayerVideoElement(artRef);
  const cancelDrag = useCallback(() => {
    const activePointer = activePointerRef.current;
    // 先撤销手势，再释放捕获，避免 lostpointercapture 重入或旧事件提交到新集。
    activePointerRef.current = null;
    setDragRatio(null);
    setCurrentTime(video?.currentTime || 0);
    if (activePointer?.target.hasPointerCapture?.(activePointer.id)) {
      activePointer.target.releasePointerCapture(activePointer.id);
    }
  }, [video]);
  useEffect(() => {
    if (!video) return;
    const syncTime = () => {
      setDuration(
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : 0,
      );
      setBufferedEnd(readBufferedEnd(video));
      if (!activePointerRef.current) {
        setCurrentTime(video.currentTime || 0);
      }
    };
    const events = [
      'timeupdate',
      'durationchange',
      'progress',
      'seeked',
    ] as const;
    // switchUrl 复用 video 时也会重新加载媒体，loadedmetadata 同时兜住重载边界。
    const resetEvents = ['emptied', 'loadstart', 'loadedmetadata'] as const;
    const resetMedia = () => {
      cancelDrag();
      syncTime();
    };
    syncTime();
    events.forEach((name) => video.addEventListener(name, syncTime));
    resetEvents.forEach((name) => video.addEventListener(name, resetMedia));
    return () => {
      cancelDrag();
      events.forEach((name) => video.removeEventListener(name, syncTime));
      resetEvents.forEach((name) =>
        video.removeEventListener(name, resetMedia),
      );
    };
  }, [video, cancelDrag]);

  const resolveRatioFromClientX = (clientX: number): number => {
    const track = trackRef.current;
    if (!track) return 0;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return clampRatio((clientX - rect.left) / rect.width);
  };

  const commitSeek = useCallback(
    (targetTime: number) => {
      const player = artPlayerRef?.current;
      if (!player || duration <= 0) return;
      const clamped = Math.max(0, Math.min(duration, targetTime));
      player.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [artPlayerRef, duration],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const step =
      event.key === 'ArrowRight'
        ? KEY_SEEK_STEP
        : event.key === 'ArrowLeft'
          ? -KEY_SEEK_STEP
          : 0;
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    commitSeek(currentTime + step);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (
      duration <= 0 ||
      activePointerRef.current ||
      event.button !== 0 ||
      !event.isPrimary
    )
      return;
    const ratio = resolveRatioFromClientX(event.clientX);
    activePointerRef.current = {
      id: event.pointerId,
      target: event.currentTarget,
      ratio,
    };
    setDragRatio(ratio);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const activePointer = activePointerRef.current;
    if (!activePointer || activePointer.id !== event.pointerId) return;
    event.stopPropagation();
    activePointer.ratio = resolveRatioFromClientX(event.clientX);
    setDragRatio(activePointer.ratio);
  };

  const finishDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ) => {
    const activePointer = activePointerRef.current;
    if (!activePointer || activePointer.id !== event.pointerId) return;
    event.stopPropagation();
    const finalTime = activePointer.ratio * duration;
    cancelDrag();
    if (commit) {
      commitSeek(finalTime);
    }
  };

  const rawDisplayTime =
    dragRatio !== null ? dragRatio * duration : currentTime;
  const displayTime = Number.isFinite(rawDisplayTime)
    ? Math.max(0, Math.min(duration, rawDisplayTime))
    : 0;
  const currentLabel =
    duration > 0 ? formatTime(Math.floor(displayTime)) : '--:--';
  const durationLabel =
    duration > 0 ? formatTime(Math.floor(duration)) : '--:--';
  // 按总时长预留位数，跨分钟或小时后进度条仍保持原宽。
  const timeWidth = `${durationLabel.length}ch`;
  const playedPercent =
    duration > 0 ? clampRatio(displayTime / duration) * 100 : 0;
  const bufferedPercent =
    duration > 0 ? clampRatio(bufferedEnd / duration) * 100 : 0;

  return (
    <div
      data-vertical-ignore-gesture
      className='pointer-events-auto flex w-full items-center gap-2 px-3.5 text-[11px] tabular-nums text-white/75'
    >
      {dragging && duration > 0 && (
        <div
          role='status'
          aria-live='off'
          className='pointer-events-none fixed inset-x-0 top-[60%] z-20 flex -translate-y-1/2 justify-center phone-landscape:top-1/2'
        >
          <div className='flex items-baseline gap-2 rounded-xl bg-black/70 px-5 py-3 text-3xl font-semibold tabular-nums text-white'>
            <span>{currentLabel}</span>
            <span className='text-xl font-normal text-white/60'>/</span>
            <span className='text-xl font-normal text-white/75'>
              {durationLabel}
            </span>
          </div>
        </div>
      )}

      <span
        aria-hidden='true'
        className='shrink-0 text-right'
        style={{ width: timeWidth }}
      >
        {currentLabel}
      </span>
      <div
        ref={trackRef}
        role='slider'
        aria-label='播放进度'
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(displayTime)}
        aria-valuetext={`${currentLabel} / ${durationLabel}`}
        aria-disabled={duration <= 0}
        tabIndex={duration > 0 ? 0 : -1}
        data-vertical-progress
        className='flex h-9 min-w-0 flex-1 touch-none select-none items-center'
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event, true)}
        onPointerCancel={(event) => finishDrag(event, false)}
        onLostPointerCapture={(event) => finishDrag(event, false)}
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className={`relative w-full rounded-full bg-white/25 transition-[height] duration-150 ${
            dragging ? 'h-1.5' : 'h-[3px]'
          }`}
        >
          <div
            className='absolute inset-y-0 left-0 rounded-full bg-white/40'
            style={{ width: `${bufferedPercent}%` }}
          />
          <div
            className='absolute inset-y-0 left-0 rounded-full bg-brand-400'
            style={{ width: `${playedPercent}%` }}
          />
          <div
            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow transition-transform duration-150 ${
              dragging
                ? 'h-3.5 w-3.5 scale-100'
                : 'h-2.5 w-2.5 scale-75 opacity-90'
            }`}
            style={{ left: `${playedPercent}%` }}
          />
        </div>
      </div>
      <span
        aria-hidden='true'
        className='shrink-0'
        style={{ width: timeWidth }}
      >
        {durationLabel}
      </span>
    </div>
  );
}
