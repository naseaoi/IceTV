'use client';

import { type RefObject, useCallback, useEffect, useState } from 'react';

import { usePlayerVideoElement } from '@/features/play/hooks/usePlayerVideoElement';
import {
  canReenterVerticalImmersive,
  getVerticalImmersiveWorkKey,
  shouldEnterVerticalImmersive,
  VERTICAL_IMMERSIVE_MEDIA_QUERY,
} from '@/features/play/lib/verticalImmersive';

interface UseVerticalImmersiveOptions {
  artRef: RefObject<HTMLDivElement | null>;
  source: string;
  id: string;
}

export interface UseVerticalImmersiveResult {
  immersive: boolean;
  canReenter: boolean;
  exitManually: () => void;
  reenter: () => void;
}

interface VideoDimensions {
  width: number;
  height: number;
}

function readViewportState() {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return { coarsePortraitMatches: false, viewportWidth: 0 };
  }
  return {
    coarsePortraitMatches: window.matchMedia(VERTICAL_IMMERSIVE_MEDIA_QUERY)
      .matches,
    viewportWidth: window.innerWidth,
  };
}

export function useVerticalImmersive({
  artRef,
  source,
  id,
}: UseVerticalImmersiveOptions): UseVerticalImmersiveResult {
  const workKey = getVerticalImmersiveWorkKey(source, id);
  const [viewport, setViewport] = useState(readViewportState);
  const [dimensions, setDimensions] = useState<VideoDimensions | null>(null);
  const [dismissedWorkKeys, setDismissedWorkKeys] = useState<Set<string>>(
    () => new Set(),
  );

  // 监听触屏竖屏媒体查询与视口宽度变化
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }

    const mediaQuery = window.matchMedia(VERTICAL_IMMERSIVE_MEDIA_QUERY);
    const syncViewport = () => {
      const next = {
        coarsePortraitMatches: mediaQuery.matches,
        viewportWidth: window.innerWidth,
      };
      setViewport((prev) =>
        prev.coarsePortraitMatches === next.coarsePortraitMatches &&
        prev.viewportWidth === next.viewportWidth
          ? prev
          : next,
      );
    };

    syncViewport();
    mediaQuery.addEventListener('change', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      mediaQuery.removeEventListener('change', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, []);

  // 换源后清空旧视频尺寸，等新源元数据落定再重新判断
  useEffect(() => {
    setDimensions(null);
  }, [workKey]);

  // 在 loadedmetadata / resize 时同步视频真实宽高
  const video = usePlayerVideoElement(artRef);
  useEffect(() => {
    if (!video) return;
    const readVideoDimensions = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (width > 0 && height > 0) {
        setDimensions((prev) =>
          prev?.width === width && prev?.height === height
            ? prev
            : { width, height },
        );
      }
    };
    readVideoDimensions();
    video.addEventListener('loadedmetadata', readVideoDimensions);
    video.addEventListener('resize', readVideoDimensions);
    return () => {
      video.removeEventListener('loadedmetadata', readVideoDimensions);
      video.removeEventListener('resize', readVideoDimensions);
    };
  }, [video]);

  const conditionInput = {
    coarsePortraitMatches: viewport.coarsePortraitMatches,
    viewportWidth: viewport.viewportWidth,
    videoWidth: dimensions?.width ?? 0,
    videoHeight: dimensions?.height ?? 0,
    workKey,
    dismissedWorkKeys,
  };

  const immersive = shouldEnterVerticalImmersive(conditionInput);
  const canReenter = !immersive && canReenterVerticalImmersive(conditionInput);

  const exitManually = useCallback(() => {
    if (!workKey) return;
    setDismissedWorkKeys((prev) => {
      if (prev.has(workKey)) return prev;
      const next = new Set(prev);
      next.add(workKey);
      return next;
    });
  }, [workKey, setDismissedWorkKeys]);

  const reenter = useCallback(() => {
    if (!workKey) return;
    setDismissedWorkKeys((prev) => {
      if (!prev.has(workKey)) return prev;
      const next = new Set(prev);
      next.delete(workKey);
      return next;
    });
  }, [workKey, setDismissedWorkKeys]);

  return {
    immersive,
    canReenter,
    exitManually,
    reenter,
  };
}
