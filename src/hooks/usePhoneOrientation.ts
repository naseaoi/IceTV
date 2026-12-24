'use client';

import { useSyncExternalStore } from 'react';

// 按短边限定手机，平板转屏不触发手机专用行为
export const PHONE_LANDSCAPE_QUERY =
  '(pointer: coarse) and (orientation: landscape) and (max-height: 500px)';
const PHONE_PORTRAIT_QUERY =
  '(pointer: coarse) and (orientation: portrait) and (max-width: 500px)';

export type PhoneOrientation = 'portrait' | 'landscape' | null;

function subscribe(onChange: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const queries = [PHONE_PORTRAIT_QUERY, PHONE_LANDSCAPE_QUERY].map((query) =>
    window.matchMedia(query),
  );
  queries.forEach((query) => query.addEventListener('change', onChange));
  return () =>
    queries.forEach((query) => query.removeEventListener('change', onChange));
}

function getClientSnapshot(): PhoneOrientation {
  if (typeof window.matchMedia !== 'function') return null;
  if (window.matchMedia(PHONE_LANDSCAPE_QUERY).matches) return 'landscape';
  if (window.matchMedia(PHONE_PORTRAIT_QUERY).matches) return 'portrait';
  return null;
}

const getServerSnapshot = () => null;

/** 触屏手机的持握方向；非手机视口与服务端返回 null。 */
export function usePhoneOrientation(): PhoneOrientation {
  return useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
}
