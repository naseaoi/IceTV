'use client';

import { useCallback, useState } from 'react';

import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import type { PartyInviteViewersTarget } from '@/features/watch-party/components/PartyInviteViewersDialog';
import {
  selectIsHost,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import { useCreateParty } from '@/features/watch-party/hooks/useCreateParty';
import type { PartyPlaybackInput } from '@/features/watch-party/types';

export interface PlayWatchPartyActions {
  canCreateParty: boolean;
  creatingParty: boolean;
  createParty: () => Promise<boolean>;
  inviteTarget: PartyInviteViewersTarget | null;
  inviteViewers: (() => void) | undefined;
  closeInviteDialog: () => void;
}

export function usePlayWatchPartyActions({
  ready,
  viewerCount,
  samplePlayback,
}: {
  ready: boolean;
  viewerCount: number;
  samplePlayback?: () => Omit<PartyPlaybackInput, 'seq'> | null;
}): PlayWatchPartyActions {
  const watchPartyEnabled = useRuntimeConfig().ENABLE_WATCH_PARTY;
  // 选择器只返回原始值，避免他人发消息触发播放页主体重渲染
  const inParty = usePartyState((state) => state.status === 'joined');
  const hostedMemberCount = usePartyState((state) =>
    selectIsHost(state) ? state.members.length : 0,
  );
  const canCreateParty = watchPartyEnabled && ready && !inParty;
  const { creating: creatingParty, createParty } =
    useCreateParty(samplePlayback);
  const [inviteTarget, setInviteTarget] =
    useState<PartyInviteViewersTarget | null>(null);

  const openInviteDialog = useCallback(() => {
    setInviteTarget(inParty ? 'room' : 'new');
  }, [inParty]);
  const closeInviteDialog = useCallback(() => setInviteTarget(null), []);

  // 在看人数含本人与同房成员，房外还有人时才能邀请
  const canInviteViewers =
    viewerCount > Math.max(1, hostedMemberCount) &&
    (canCreateParty || hostedMemberCount > 0);

  return {
    canCreateParty,
    creatingParty,
    createParty,
    inviteTarget,
    inviteViewers: canInviteViewers ? openInviteDialog : undefined,
    closeInviteDialog,
  };
}
