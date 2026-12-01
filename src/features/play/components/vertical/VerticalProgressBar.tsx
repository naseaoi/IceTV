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
  const draggingRef = useRef(false);
  const dragTimeRef = useRef(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dragTime, setDragTime] = useState(0);

  const video = usePlayerVideoElement(artRef);
  useEffect(() => {
    if (!video) return;
    const syncTime = () => {
      setDuration(
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : 0,
      );
      setBufferedEnd(readBufferedEnd(video));
      if (!draggingRef.current) {
        setCurrentTime(video.currentTime || 0);
      }
    };
    const events = [
      'timeupdate',
      'loadedmetadata',
      'durationchange',
      'progress',
      'seeked',
    ] as const;
    syncTime();
    events.forEach((name) => video.addEventListener(name, syncTime));
    return () =>
      events.forEach((name) => video.removeEventListener(name, syncTime));
  }, [video]);

  const resolveTimeFromClientX = useCallback(
    (clientX: number): number => {
      const track = trackRef.current;
      if (!track || duration <= 0) return 0;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = clampRatio((clientX - rect.left) / rect.width);
      return ratio * duration;
    },
    [duration],
  );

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
    const step =
      event.key === 'ArrowRight'
        ? KEY_SEEK_STEP
        : event.key === 'ArrowLeft'
          ? -KEY_SEEK_STEP
          : 0;
    if (!step) return;
    event.preventDefault();
    commitSeek(currentTime + step);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (duration <= 0) return;
    draggingRef.current = true;
    setDragging(true);
    const nextTime = resolveTimeFromClientX(event.clientX);
    dragTimeRef.current = nextTime;
    setDragTime(nextTime);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    event.stopPropagation();
    const nextTime = resolveTimeFromClientX(event.clientX);
    dragTimeRef.current = nextTime;
    setDragTime(nextTime);
  };

  const finishDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ) => {
    if (!draggingRef.current) return;
    event.stopPropagation();
    const finalTime = resolveTimeFromClientX(event.clientX);
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (commit) {
      commitSeek(finalTime);
    }
  };

  const displayTime = dragging ? dragTime : currentTime;
  const playedPercent =
    duration > 0 ? clampRatio(displayTime / duration) * 100 : 0;
  const bufferedPercent =
    duration > 0 ? clampRatio(bufferedEnd / duration) * 100 : 0;

  return (
    <div
      data-vertical-ignore-gesture
      className='pointer-events-auto relative w-full px-3.5'
    >
      {dragging && duration > 0 && (
        <div
          role='status'
          aria-live='off'
          className='pointer-events-none absolute inset-x-0 bottom-full mb-3 flex items-baseline justify-center gap-1.5 text-lg font-semibold tabular-nums text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]'
        >
          <span>{formatTime(dragTime)}</span>
          <span className='text-sm font-normal text-white/60'>/</span>
          <span className='text-sm font-normal text-white/75'>
            {formatTime(duration)}
          </span>
        </div>
      )}

      <div
        ref={trackRef}
        role='slider'
        aria-label='播放进度'
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(displayTime)}
        aria-valuetext={`${formatTime(displayTime)} / ${formatTime(duration)}`}
        tabIndex={0}
        data-vertical-progress
        className='flex h-7 w-full touch-none select-none items-center'
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event, true)}
        onPointerCancel={(event) => finishDrag(event, false)}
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
    </div>
  );
}
