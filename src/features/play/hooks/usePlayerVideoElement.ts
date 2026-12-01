'use client';

import { type RefObject, useEffect, useState } from 'react';

// 播放器重建时会替换容器里的 <video>，消费方按返回值重新绑定媒体事件
export function usePlayerVideoElement(
  artRef: RefObject<HTMLDivElement | null>,
): HTMLVideoElement | null {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);

  useEffect(() => {
    const container = artRef.current;
    if (!container) return;
    const sync = () => setVideo(container.querySelector('video'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [artRef]);

  return video;
}
