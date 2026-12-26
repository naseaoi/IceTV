'use client';

import {
  ArrowUp,
  ChevronDown,
  Crown,
  Link2,
  LogOut,
  Power,
  RefreshCw,
  Settings,
  UserMinus,
  UserPlus,
  UserRound,
} from 'lucide-react';
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  CardAction,
  CardActionAnchor,
} from '@/components/card-actions/actions';
import CardActionOverlay from '@/components/card-actions/CardActionOverlay';
import ConfirmModal from '@/components/modals/ConfirmModal';
import { hasOpenModalShell } from '@/components/modals/ModalShell';
import MoreMenu, { type MoreMenuItem } from '@/components/MoreMenu';
import ProfileAvatar from '@/components/ProfileAvatar';
import Spinner from '@/components/Spinner';
import {
  type ProfileCardTarget,
  ProfileCardPopover,
} from '@/features/profile/ProfileCardPopover';
import { PartyMemberList } from '@/features/watch-party/components/PartyMemberList';
import { PartyMessageList } from '@/features/watch-party/components/PartyMessageList';
import { PartySettingsDialog } from '@/features/watch-party/components/PartySettingsDialog';
import type {
  PartyUser,
  PartyUserHandler,
} from '@/features/watch-party/components/PartyUserTrigger';
import {
  selectIsHost,
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import {
  copyPartyCode,
  copyPartyInvite,
} from '@/features/watch-party/lib/copy-party-invite';
import { writePartyParam } from '@/features/watch-party/lib/party-link';
import { PARTY_MESSAGE_LENGTH } from '@/features/watch-party/types';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { usePresence } from '@/hooks/usePresence';
import { useRetainedValue } from '@/hooks/useRetainedValue';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

const AVATAR_STACK_LIMIT = 4;
const RECONNECT_DELAY_MS = 2000;
// 24px 行高加上下内边距，最多约 4 行
const MAX_TEXTAREA_HEIGHT_PX = 100;
const MEMBERS_EXIT_MS = 260;
const COUNTER_THRESHOLD = 250;
const KEYBOARD_INSET_THRESHOLD_PX = 60;
const CRAMPED_PANEL_HEIGHT_PX = 180;

type ConfirmKind = 'resetInvite' | 'close' | 'hostLeave';

function truncateCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

interface PartyChatPanelProps {
  /** 移动端内嵌面板：软键盘遮挡或空间受限时输入区固定贴合可视视口底边 */
  mobile?: boolean;
  /** 有房外的人在看同一作品时传入 */
  onInviteViewers?: () => void;
}

export function PartyChatPanel({
  mobile = false,
  onInviteViewers,
}: PartyChatPanelProps) {
  const { session } = useParty();
  const connected = usePartyState((state) => state.connected);
  const code = usePartyState((state) => state.code);
  const selfId = usePartyState((state) => state.selfId);
  const members = usePartyState((state) => state.members);
  const messages = usePartyState((state) => state.messages);
  const isHost = usePartyState(selectIsHost);

  const [membersOpen, setMembersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmKind, setConfirmKind] = useState<ConfirmKind | null>(null);
  const [kickTarget, setKickTarget] = useState<PartyUser | null>(null);
  const [transferTarget, setTransferTarget] = useState<PartyUser | null>(null);
  const [userMenu, setUserMenu] = useState<{
    user: PartyUser;
    origin: CardActionAnchor;
    anchor: CardActionAnchor;
  } | null>(null);
  const [profileCard, setProfileCard] = useState<ProfileCardTarget | null>(
    null,
  );
  const membersPresence = usePresence(membersOpen, MEMBERS_EXIT_MS);
  const retainedConfirmKind = useRetainedValue(confirmKind);
  const retainedKickTarget = useRetainedValue(kickTarget);
  const retainedTransferTarget = useRetainedValue(transferTarget);

  const [showReconnect, setShowReconnect] = useState(false);
  useEffect(() => {
    if (connected) {
      setShowReconnect(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowReconnect(true);
    }, RECONNECT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [connected]);

  useCloseOnBack(membersOpen, () => setMembersOpen(false));
  // 菜单与资料卡叠在列表之上，Esc 先关它们
  const membersOnTop = membersOpen && !userMenu && !profileCard;
  useEffect(() => {
    if (!membersOnTop) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || hasOpenModalShell()) return;
      event.stopImmediatePropagation();
      setMembersOpen(false);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [membersOnTop]);

  const copyCurrentInvite = useCallback(
    async (successMessage = '邀请链接已复制', notifyFailure = true) => {
      const copied = await copyPartyInvite(session);
      if (copied) {
        showToast(successMessage, 'success');
      } else if (notifyFailure) {
        showToast('复制失败，请手动复制地址栏链接', 'error');
      }
      return copied;
    },
    [session],
  );

  const copyCurrentCode = useCallback(async () => {
    const copied = await copyPartyCode(session);
    if (copied) {
      showToast('房间码已复制', 'success');
    } else {
      showToast('复制失败，请手动复制房间码', 'error');
    }
  }, [session]);

  const leaveRoom = useCallback(() => {
    session.leave();
    writePartyParam(null);
  }, [session]);

  const menuItems = useMemo<MoreMenuItem[]>(() => {
    const items: MoreMenuItem[] = [];
    if (isHost) {
      if (onInviteViewers)
        items.push({
          label: '邀请在看的人',
          icon: UserPlus,
          onSelect: onInviteViewers,
        });
      items.push(
        {
          label: '观影室设置',
          icon: Settings,
          onSelect: () => setSettingsOpen(true),
        },
        {
          label: '重置邀请链接',
          icon: RefreshCw,
          onSelect: () => setConfirmKind('resetInvite'),
        },
        {
          label: '关闭观影室',
          icon: Power,
          danger: true,
          onSelect: () => setConfirmKind('close'),
        },
      );
    }
    items.push({
      label: '退出观影室',
      icon: LogOut,
      danger: !isHost,
      onSelect: () => {
        if (isHost) {
          setConfirmKind('hostLeave');
        } else {
          leaveRoom();
        }
      },
    });
    return items;
  }, [isHost, leaveRoom, onInviteViewers]);

  const handleConfirmRoomAction = useCallback(async () => {
    if (confirmKind === 'hostLeave') {
      leaveRoom();
      return;
    }
    if (confirmKind === 'resetInvite') {
      try {
        await session.send({ action: 'resetInvite' });
        const copied = await copyCurrentInvite('邀请链接已重置并复制', false);
        if (!copied) showToast('邀请链接已重置', 'success');
      } catch (error) {
        showToast(getErrorMessage(error, '重置邀请链接失败'), 'error');
        throw error;
      }
      return;
    }
    if (confirmKind === 'close') {
      try {
        await session.send({ action: 'close' });
      } catch (error) {
        showToast(getErrorMessage(error, '关闭观影室失败'), 'error');
        throw error;
      }
    }
  }, [confirmKind, copyCurrentInvite, leaveRoom, session]);

  const viewUser = useCallback<PartyUserHandler>(
    (user, origin) => setProfileCard({ profileId: user.id, anchor: origin }),
    [],
  );
  const openUserMenu = useCallback<PartyUserHandler>(
    (user, origin, cursor) =>
      setUserMenu({ user, origin, anchor: cursor ?? origin }),
    [],
  );
  const closeUserMenu = useCallback(() => setUserMenu(null), []);
  const closeProfileCard = useCallback(() => setProfileCard(null), []);

  const userActions = useMemo<CardAction[]>(() => {
    if (!userMenu) return [];
    const { user, origin } = userMenu;
    const actions: CardAction[] = [
      {
        id: 'profile',
        label: '查看资料',
        icon: <UserRound />,
        onClick: () => viewUser(user, origin),
      },
    ];
    // 聊天记录里的人可能已经离开
    const targetMember = members.find((member) => member.id === user.id);
    if (isHost && user.id !== selfId && targetMember) {
      if (targetMember.online) {
        actions.push({
          id: 'transferHost',
          label: '设为房主',
          icon: <Crown />,
          onClick: () => setTransferTarget(user),
        });
      }
      actions.push({
        id: 'kick',
        label: '移出房间',
        icon: <UserMinus />,
        tone: 'danger',
        onClick: () => setKickTarget(user),
      });
    }
    return actions;
  }, [isHost, members, selfId, userMenu, viewUser]);

  const handleConfirmKick = useCallback(async () => {
    if (!kickTarget) return;
    try {
      await session.send({ action: 'kick', memberId: kickTarget.id });
    } catch (error) {
      showToast(getErrorMessage(error, '移出成员失败'), 'error');
      throw error;
    }
  }, [kickTarget, session]);

  const handleConfirmTransfer = useCallback(async () => {
    if (!transferTarget) return;
    try {
      await session.send({
        action: 'transferHost',
        memberId: transferTarget.id,
      });
    } catch (error) {
      showToast(getErrorMessage(error, '移交房主失败'), 'error');
      throw error;
    }
  }, [session, transferTarget]);

  // 输入区
  const panelRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const sendingRef = useRef(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [floatingComposer, setFloatingComposer] = useState<{
    active: boolean;
    bottom: number;
  }>({ active: false, bottom: 0 });

  const charCount = useMemo(() => Array.from(text).length, [text]);
  const canSend =
    !sending && text.trim().length > 0 && charCount <= PARTY_MESSAGE_LENGTH;

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
  }, [text]);

  // 移动端软键盘弹出时保持输入框可见：iOS 视口不缩但 visualViewport 缩小，Android 容器高度被压扁
  useEffect(() => {
    if (!mobile || !inputFocused) {
      setFloatingComposer((prev) =>
        prev.active ? { active: false, bottom: 0 } : prev,
      );
      return;
    }
    const syncViewport = () => {
      const vv = window.visualViewport;
      const keyboardInset = vv
        ? Math.max(0, window.innerHeight - (vv.offsetTop + vv.height))
        : 0;
      const panelHeight = panelRef.current?.clientHeight ?? window.innerHeight;
      const active =
        keyboardInset > KEYBOARD_INSET_THRESHOLD_PX ||
        panelHeight < CRAMPED_PANEL_HEIGHT_PX;
      setFloatingComposer({ active, bottom: keyboardInset });
    };
    syncViewport();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, [mobile, inputFocused]);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.target.value;
    setText(
      composingRef.current
        ? next
        : truncateCodePoints(next, PARTY_MESSAGE_LENGTH),
    );
  };

  const handleSend = useCallback(async () => {
    if (sendingRef.current) return;
    const trimmed = text.trim();
    if (!trimmed || Array.from(trimmed).length > PARTY_MESSAGE_LENGTH) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await session.send({ action: 'message', text: trimmed });
      // 等待期间可能已接着输入下一条，只清掉发出的部分
      setText((current) =>
        current.startsWith(text) ? current.slice(text.length) : current,
      );
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    } catch (error) {
      showToast(getErrorMessage(error, '发送失败，请稍后重试'), 'error');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [session, text]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return;
    }
    if (
      composingRef.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    event.preventDefault();
    void handleSend();
  };

  const confirmDialogConfig =
    retainedConfirmKind === 'resetInvite'
      ? {
          title: '重置邀请链接',
          message: '重置后旧邀请链接将立即失效，已在房内的成员不受影响。',
          confirmText: '重置',
          danger: false,
        }
      : retainedConfirmKind === 'close'
        ? {
            title: '关闭观影室',
            message: '关闭后所有成员将被移出，聊天记录不会保留。',
            confirmText: '关闭',
            danger: true,
          }
        : {
            title: '退出观影室',
            message:
              '退出后房主将移交给其他成员；若无其他在线成员，观影室将关闭。',
            confirmText: '退出',
            danger: true,
          };

  return (
    <div
      ref={panelRef}
      data-party-chat-panel=''
      className='flex min-h-0 flex-1 flex-col overflow-hidden'
    >
      {/* 顶栏 */}
      <div className='flex h-11 shrink-0 items-center justify-between gap-2 border-b border-gray-200/70 px-4 [container-type:inline-size] dark:border-white/[0.06]'>
        <button
          type='button'
          aria-expanded={membersOpen}
          aria-label={`观影室成员（${members.length} 人）`}
          onClick={() => setMembersOpen((open) => !open)}
          className='-ml-1.5 inline-flex min-w-0 items-center gap-1.5 rounded-full px-1.5 py-1 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-900/[0.05] hover:text-gray-900 dark:text-gray-200 dark:hover:bg-white/[0.07] dark:hover:text-white'
        >
          {members.length > 0 && (
            <span className='hidden shrink-0 -space-x-1.5 [@container_(min-width:310px)]:flex'>
              {members.slice(0, AVATAR_STACK_LIMIT).map((member) => (
                <ProfileAvatar
                  key={member.id}
                  user={{ profileId: member.id, avatarSeed: member.avatar }}
                  className='h-5 w-5 rounded-full ring-2 ring-white dark:ring-gray-900'
                />
              ))}
            </span>
          )}
          <span className='shrink-0 whitespace-nowrap tabular-nums'>
            {members.length} 人
          </span>
          <ChevronDown
            aria-hidden='true'
            className={`h-3.5 w-3.5 shrink-0 text-gray-400 transition-transform dark:text-gray-500 ${
              membersOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <div className='-mr-1 flex shrink-0 items-center gap-1'>
          {code && (
            <button
              type='button'
              aria-label={`复制房间码 ${code}`}
              title='复制房间码'
              onClick={() => void copyCurrentCode()}
              className='inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-full px-2 font-mono text-xs font-medium tabular-nums tracking-wider text-gray-600 transition-colors hover:bg-gray-900/[0.05] hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.07] dark:hover:text-white'
            >
              {code}
            </button>
          )}
          <button
            type='button'
            onClick={() => void copyCurrentInvite()}
            className='inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-gray-900/[0.05] px-2.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-900/[0.09] hover:text-gray-900 dark:bg-white/[0.07] dark:text-gray-200 dark:hover:bg-white/[0.12] dark:hover:text-white'
          >
            <Link2 aria-hidden='true' className='h-3.5 w-3.5' />
            邀请
          </button>
          <MoreMenu
            label='观影室更多操作'
            items={menuItems}
            triggerClassName='inline-flex h-7 w-7 items-center justify-center rounded-full text-gray-500 transition-colors hover:bg-gray-900/[0.05] hover:text-gray-900 aria-expanded:bg-gray-900/[0.05] aria-expanded:text-gray-900 dark:text-gray-400 dark:hover:bg-white/[0.07] dark:hover:text-white dark:aria-expanded:bg-white/[0.07] dark:aria-expanded:text-white'
          />
        </div>
      </div>

      {/* 断线重连提示 */}
      {showReconnect && (
        <div
          role='status'
          className='flex shrink-0 items-center justify-center gap-1.5 border-b border-amber-200/70 bg-amber-50 px-3 py-1 text-xs text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300'
        >
          <Spinner className='h-3 w-3 shrink-0' />
          <span>正在重新连接…</span>
        </div>
      )}

      {/* 消息流 + 展开的成员列表 */}
      <div className='relative flex min-h-0 flex-1 flex-col overflow-hidden'>
        <PartyMessageList
          messages={messages}
          members={members}
          selfId={selfId}
          onViewUser={viewUser}
          onUserMenu={openUserMenu}
        />

        {membersPresence.mounted && (
          <div
            inert={!membersOpen}
            className='absolute inset-0 z-20 flex flex-col overflow-hidden'
          >
            <button
              type='button'
              aria-label='收起成员列表'
              data-open={membersPresence.visible}
              onClick={() => setMembersOpen(false)}
              className='motion-backdrop absolute inset-0 bg-black/25 dark:bg-black/45'
            />
            <div
              data-open={membersPresence.visible}
              className='motion-drop-panel relative max-h-[80%] overflow-y-auto border-b border-gray-200/80 bg-white shadow-lg shadow-black/[0.08] dark:border-white/[0.08] dark:bg-gray-900 dark:shadow-black/40'
            >
              <PartyMemberList
                members={members}
                selfId={selfId}
                isHost={isHost}
                onViewUser={viewUser}
                onUserMenu={openUserMenu}
              />
            </div>
          </div>
        )}
      </div>

      {/* 输入区 */}
      <div
        data-party-composer=''
        style={
          floatingComposer.active
            ? { bottom: `${floatingComposer.bottom}px` }
            : undefined
        }
        className={`shrink-0 border-t border-gray-200/70 bg-white px-3 py-2 dark:border-white/[0.06] dark:bg-gray-900 ${
          floatingComposer.active
            ? 'fixed inset-x-0 z-[1100] shadow-lg shadow-black/10 dark:shadow-black/50'
            : ''
        }`}
      >
        <div className='flex items-end gap-2 rounded-2xl bg-gray-900/[0.04] px-3 py-1.5 ring-1 ring-inset ring-transparent transition-shadow focus-within:ring-brand-500/50 dark:bg-white/[0.06]'>
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            placeholder='发条消息…'
            aria-label='发送聊天消息'
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              const next = truncateCodePoints(
                event.currentTarget.value,
                PARTY_MESSAGE_LENGTH,
              );
              if (next !== event.currentTarget.value) {
                setText(next);
              }
            }}
            className='max-h-[100px] min-w-0 flex-1 resize-none border-0 bg-transparent px-0 py-0.5 text-base leading-6 text-gray-900 placeholder:text-[13px] placeholder:text-gray-400 focus:outline-none focus:ring-0 dark:text-gray-100 dark:placeholder:text-gray-500 [@media(pointer:fine)]:text-[13px]'
          />
          {charCount >= COUNTER_THRESHOLD && (
            <span
              className={`shrink-0 pb-1 text-[11px] tabular-nums ${
                charCount > PARTY_MESSAGE_LENGTH
                  ? 'text-red-500'
                  : 'text-gray-400 dark:text-gray-500'
              }`}
            >
              {charCount}/{PARTY_MESSAGE_LENGTH}
            </span>
          )}
          <button
            type='button'
            aria-label='发送'
            disabled={!canSend}
            aria-busy={sending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void handleSend()}
            className='flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white transition-colors hover:bg-brand-500 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-500 dark:bg-brand-500 dark:hover:bg-brand-400 dark:disabled:bg-white/[0.1] dark:disabled:text-gray-500'
          >
            {sending ? (
              <Spinner className='h-3.5 w-3.5' />
            ) : (
              <ArrowUp aria-hidden='true' className='h-4 w-4' />
            )}
          </button>
        </div>
      </div>

      <CardActionOverlay
        isOpen={userMenu !== null}
        title={userMenu?.user.nickname ?? ''}
        leading={
          userMenu && (
            <ProfileAvatar
              user={{
                profileId: userMenu.user.id,
                avatarSeed: userMenu.user.avatar,
              }}
              className='h-10 w-10 rounded-full'
            />
          )
        }
        actions={userActions}
        anchorRect={userMenu?.anchor}
        onClose={closeUserMenu}
      />
      <ProfileCardPopover target={profileCard} onClose={closeProfileCard} />

      <PartySettingsDialog
        isOpen={settingsOpen && isHost}
        onClose={() => setSettingsOpen(false)}
      />

      {/* 房间管理确认弹窗 */}
      <ConfirmModal
        isOpen={confirmKind !== null}
        title={confirmDialogConfig.title}
        message={confirmDialogConfig.message}
        confirmText={confirmDialogConfig.confirmText}
        danger={confirmDialogConfig.danger}
        onClose={() => setConfirmKind(null)}
        onConfirm={handleConfirmRoomAction}
      />

      {/* 移出成员确认弹窗 */}
      <ConfirmModal
        isOpen={kickTarget !== null}
        title='移出成员'
        message={
          retainedKickTarget
            ? `确定将「${retainedKickTarget.nickname}」移出观影室吗？移出后无法再次加入本房间。`
            : ''
        }
        confirmText='移出'
        danger
        onClose={() => setKickTarget(null)}
        onConfirm={handleConfirmKick}
      />

      {/* 移交房主确认弹窗 */}
      <ConfirmModal
        isOpen={transferTarget !== null && isHost}
        title='设为房主'
        message={
          retainedTransferTarget
            ? `确定将房主移交给「${retainedTransferTarget.nickname}」吗？移交后你将作为成员留在房内。`
            : ''
        }
        confirmText='移交'
        onClose={() => setTransferTarget(null)}
        onConfirm={handleConfirmTransfer}
      />
    </div>
  );
}
