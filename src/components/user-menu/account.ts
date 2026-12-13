'use client';

import { useEffect, useRef, useState } from 'react';

import { useAuthSession } from '@/components/AuthProvider';
import { showToast } from '@/lib/toast';
import {
  DisplayableError,
  getErrorMessage,
  getHttpErrorMessage,
  isAbortError,
} from '@/lib/user-facing-error';
import { checkForUnseenUpdate, RELEASE_SEEN_EVENT } from '@/lib/version-check';

export const ROLE_TEXT: Record<string, string> = {
  owner: '站长',
  admin: '管理员',
  user: '用户',
};

export async function logout(options?: { allDevices?: boolean }) {
  try {
    const response = await fetch('/api/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(options?.allDevices
        ? { body: JSON.stringify({ allDevices: true }) }
        : {}),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new DisplayableError(
        typeof data?.error === 'string'
          ? data.error
          : getHttpErrorMessage(response.status, '退出失败，请重试'),
      );
    }
    // 退出后整页重载，清空当前账号的客户端状态。
    window.location.href = new URL('/', window.location.origin).href;
  } catch (error) {
    if (!isAbortError(error))
      showToast(getErrorMessage(error, '退出失败，请重试'), 'error');
  }
}

export function useLogout() {
  const [loggingOut, setLoggingOut] = useState(false);
  const pending = useRef(false);
  const runLogout = async (options?: { allDevices?: boolean }) => {
    if (pending.current) return;
    pending.current = true;
    setLoggingOut(true);
    try {
      await logout(options);
    } finally {
      pending.current = false;
      setLoggingOut(false);
    }
  };
  const handleLogout = () => runLogout();
  const handleLogoutAllDevices = () => runLogout({ allDevices: true });
  return { loggingOut, handleLogout, handleLogoutAllDevices };
}

export function buildLoginHref(): string {
  const redirect = `${window.location.pathname}${window.location.search}`;
  return `/login?redirect=${encodeURIComponent(redirect)}`;
}

// 版本更新提醒只面向部署者（站长）
export function useHasUpdate(): boolean {
  const { session } = useAuthSession();
  const isOwner =
    session.status === 'authenticated' && session.role === 'owner';
  const [hasUpdate, setHasUpdate] = useState(false);

  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    const refresh = () => {
      checkForUnseenUpdate()
        .then((value) => {
          if (!cancelled) setHasUpdate(value);
        })
        .catch((error) => console.warn('版本检查失败:', error));
    };
    refresh();
    window.addEventListener(RELEASE_SEEN_EVENT, refresh);
    return () => {
      cancelled = true;
      window.removeEventListener(RELEASE_SEEN_EVENT, refresh);
    };
  }, [isOwner]);

  return isOwner && hasUpdate;
}
