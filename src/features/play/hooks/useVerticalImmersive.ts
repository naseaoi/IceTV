'use client';

import type Artplayer from 'artplayer';
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { usePlayerVideoElement } from '@/features/play/hooks/usePlayerVideoElement';
import { readDetailSnapshot } from '@/features/play/lib/detailSnapshot';
import {
  canReenterVerticalImmersive,
  getVerticalImmersiveWorkKey,
  isPortraitVideo,
  isVerticalImmersiveViewport,
  resolveImmersiveExitAction,
  resolveVideoOrientation,
  shouldEnterVerticalImmersive,
  shouldUseWebFullscreen,
  VERTICAL_IMMERSIVE_MEDIA_QUERY,
} from '@/features/play/lib/verticalImmersive';
import {
  type VideoOrientation,
  readVideoOrientation,
  rememberVideoOrientation,
} from '@/features/play/lib/videoOrientationMemory';
import { getContentKind } from '@/lib/content-kind';
import { supportsContainerFullscreen } from '@/lib/player-utils';

interface UseVerticalImmersiveOptions {
  artRef: RefObject<HTMLDivElement | null>;
  artPlayerRef?: RefObject<Artplayer | null>;
  artPlayer?: Artplayer | null;
  source: string;
  id: string;
  /** 作品标题，同一作品换源后沿用手动切换与方向 */
  title: string;
  detail: Parameters<typeof getContentKind>[0];
  portraitHint: boolean;
  fullscreenIntent?: boolean;
  rotationFullscreen?: boolean;
  onClearFullscreenIntent?: () => void;
}

export interface UseVerticalImmersiveResult {
  immersive: boolean;
  canReenter: boolean;
  exitManually: () => void;
  switchToNormal: () => void;
  reenter: () => void;
}

interface Measurement {
  workKey: string;
  orientation: VideoOrientation;
}

function subscribeViewport(onChange: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const mediaQuery = window.matchMedia(VERTICAL_IMMERSIVE_MEDIA_QUERY);
  mediaQuery.addEventListener('change', onChange);
  return () => mediaQuery.removeEventListener('change', onChange);
}

// 服务端与水合首帧按非竖屏渲染，避免外层容器类不一致
const readServerViewportMatches = () => false;

export function useVerticalImmersive({
  artRef,
  artPlayerRef,
  artPlayer,
  source,
  id,
  title,
  detail,
  portraitHint,
  fullscreenIntent = false,
  rotationFullscreen = false,
  onClearFullscreenIntent,
}: UseVerticalImmersiveOptions): UseVerticalImmersiveResult {
  const workKey = getVerticalImmersiveWorkKey(source, id);
  const viewportMatches = useSyncExternalStore(
    subscribeViewport,
    isVerticalImmersiveViewport,
    readServerViewportMatches,
  );
  // 当前源的实测方向；换源后保留为上一源的实测，作为新源元数据到达前的沿用值
  const [measurement, setMeasurement] = useState<
    (Measurement & { title: string }) | null
  >(null);
  const [dismissed, setDismissed] = useState<{
    workKeys: ReadonlySet<string>;
    title: string;
  }>(() => ({ workKeys: new Set(), title: '' }));

  // 视口不符时不读本地记录：水合首帧与服务端一致，且横持时无需预判
  const remembered = useMemo(
    () => (viewportMatches ? readVideoOrientation(source, id) : null),
    [viewportMatches, source, id],
  );
  // 详情尚未由初始化副作用提交时，先同步读本地快照的分类，避免首帧落入普通布局
  const snapshotDetail = useMemo(
    () =>
      viewportMatches && !detail && !remembered && !portraitHint
        ? readDetailSnapshot(source, id)
        : null,
    [viewportMatches, detail, remembered, portraitHint, source, id],
  );

  // 只在元数据事件或换了视频元素时读取：换源时 workKey 先变，旧元素上残留的宽高不能记到新源名下
  const latestRef = useRef({ workKey, source, id, title });
  latestRef.current = { workKey, source, id, title };
  const video = usePlayerVideoElement(artRef);
  useEffect(() => {
    if (!video) return;
    const readVideoDimensions = () => {
      const {
        workKey: key,
        source: src,
        id: vid,
        title: name,
      } = latestRef.current;
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!key || !(width > 0 && height > 0)) return;
      const orientation: VideoOrientation = isPortraitVideo(width, height)
        ? 'portrait'
        : 'landscape';
      rememberVideoOrientation(src, vid, orientation);
      setMeasurement((prev) =>
        prev?.workKey === key &&
        prev.orientation === orientation &&
        prev.title === name
          ? prev
          : { workKey: key, orientation, title: name },
      );
    };
    readVideoDimensions();
    video.addEventListener('loadedmetadata', readVideoDimensions);
    video.addEventListener('resize', readVideoDimensions);
    return () => {
      video.removeEventListener('loadedmetadata', readVideoDimensions);
      video.removeEventListener('resize', readVideoDimensions);
    };
  }, [video]);

  const measured =
    measurement?.workKey === workKey ? measurement.orientation : null;
  const carriedOver =
    measurement && measurement.workKey !== workKey && title
      ? measurement.title === title
        ? measurement.orientation
        : null
      : null;
  const classificationDetail = detail ?? snapshotDetail;
  const orientation = resolveVideoOrientation({
    measured,
    remembered,
    carriedOver,
    portraitHinted:
      portraitHint ||
      (Boolean(classificationDetail) &&
        getContentKind(classificationDetail) !== 'film'),
  });

  // 详情返回前就切回普通页时标题为空，标题到达后补记，换源后仍按标题保持
  if (title && dismissed.workKeys.has(workKey) && dismissed.title !== title) {
    setDismissed({ workKeys: dismissed.workKeys, title });
  }
  const isDismissed =
    dismissed.workKeys.has(workKey) ||
    (Boolean(title) && dismissed.title === title);
  const conditionInput = {
    viewportMatches,
    orientation,
    dismissed: isDismissed,
    fullscreenIntent,
  };
  const immersive = shouldEnterVerticalImmersive(conditionInput);
  const canReenter = canReenterVerticalImmersive(conditionInput);
  const targetWebFullscreen = shouldUseWebFullscreen({
    viewportMatches,
    fullscreenIntent,
    rotationFullscreen,
  });

  const activePlayer = artPlayer ?? artPlayerRef?.current ?? null;
  const syncingWebFullscreenRef = useRef(false);
  const onClearFullscreenIntentRef = useRef(onClearFullscreenIntent);
  onClearFullscreenIntentRef.current = onClearFullscreenIntent;
  const hasFullscreenIntentHandler = Boolean(onClearFullscreenIntent);

  // 无容器全屏环境下，由全屏意图统一驱动横屏网页全屏；转屏与销毁同步不清除意图
  useLayoutEffect(() => {
    if (
      !activePlayer ||
      activePlayer.isDestroy ||
      !hasFullscreenIntentHandler ||
      supportsContainerFullscreen()
    ) {
      return;
    }
    if (activePlayer.fullscreenWeb === targetWebFullscreen) return;
    syncingWebFullscreenRef.current = true;
    try {
      activePlayer.fullscreenWeb = targetWebFullscreen;
    } finally {
      syncingWebFullscreenRef.current = false;
    }
  }, [activePlayer, hasFullscreenIntentHandler, targetWebFullscreen]);

  useEffect(() => {
    if (
      !activePlayer ||
      activePlayer.isDestroy ||
      !hasFullscreenIntentHandler ||
      supportsContainerFullscreen()
    ) {
      return;
    }
    const handleFullscreenWeb = (active: boolean) => {
      if (active || syncingWebFullscreenRef.current) return;
      if (
        (artPlayerRef && artPlayerRef.current !== activePlayer) ||
        activePlayer.isDestroy
      ) {
        return;
      }
      onClearFullscreenIntentRef.current?.();
    };
    activePlayer.on('fullscreenWeb', handleFullscreenWeb);
    return () => {
      activePlayer.off('fullscreenWeb', handleFullscreenWeb);
    };
  }, [activePlayer, artPlayerRef, hasFullscreenIntentHandler]);

  const exitManually = () => {
    setDismissed((prev) => {
      const workKeys = new Set(prev.workKeys);
      if (workKey) workKeys.add(workKey);
      return { workKeys, title };
    });
  };

  const switchToNormal = () => {
    const action = resolveImmersiveExitAction(conditionInput);
    if (action.clearFullscreenIntent) {
      onClearFullscreenIntent?.();
    }
    if (action.dismissAutoImmersive) {
      exitManually();
    }
  };

  const reenter = () => {
    setDismissed({ workKeys: new Set(), title: '' });
  };

  return {
    immersive,
    canReenter,
    exitManually,
    switchToNormal,
    reenter,
  };
}
