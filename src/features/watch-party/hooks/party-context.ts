'use client';

import { createContext, useContext, useSyncExternalStore } from 'react';

import type { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import type {
  PartySession,
  PartyState,
} from '@/features/watch-party/lib/party-session';
import type { PartyPlayback } from '@/features/watch-party/types';

export type PartyPageTarget = {
  source: string;
  id: string;
  blockAd: boolean;
};

export function matchesPartyTarget(
  page: PartyPageTarget | null,
  playback: PartyPlayback,
): boolean {
  return (
    page?.source === playback.source &&
    page.id === playback.videoId &&
    page.blockAd === playback.blockAd
  );
}

export type PartyChatDraft = {
  roomId: string;
  text: string;
};

export type DetachReason = 'paused' | 'seeked' | 'independent';

type PartyContextValue = {
  detachedRef: { current: DetachReason | null };
  session: PartySession;
  progressGuard: PartyProgressGuard;
  // 播放页上报当前实际播放目标，供判断跟随房主时是否需要重新挂载
  pageTargetRef: { current: PartyPageTarget | null };
  // 按房主的源重新进入播放页
  remount: () => void;
  // 跨标签、断点与换源重挂时保留未发送草稿，不触发重渲染
  chatDraftRef: { current: PartyChatDraft };
};

export const PartyContext = createContext<PartyContextValue | null>(null);

export function useParty(): PartyContextValue {
  const context = useContext(PartyContext);
  if (!context) throw new Error('useParty 必须在 WatchPartyProvider 内使用');
  return context;
}

// 选择器须返回 state 上的原始值或引用，返回新对象会造成无限重渲染
export function usePartyState<T>(select: (state: PartyState) => T): T {
  const { session } = useParty();
  const getSnapshot = () => select(session.getState());
  return useSyncExternalStore(session.subscribe, getSnapshot, getSnapshot);
}

export const selectIsHost = (state: PartyState): boolean =>
  state.status === 'joined' && state.selfId === state.hostId;

export const selectIsFollower = (state: PartyState): boolean =>
  state.status === 'joined' && state.selfId !== state.hostId;
