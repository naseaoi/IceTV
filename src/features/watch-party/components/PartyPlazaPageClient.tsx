'use client';

import { AlertCircle, UsersRound } from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { useAuthSession } from '@/components/AuthProvider';
import { PARTY_PLAZA_ROUTE } from '@/components/channel-nav';
import {
  LIBRARY_PILL_BUTTON_CLASS,
  LibraryEmptyState,
} from '@/components/LibraryPage';
import { ListLoadingState } from '@/components/ListState';
import LoadErrorState from '@/components/LoadErrorState';
import ConfirmModal from '@/components/modals/ConfirmModal';
import Spinner from '@/components/Spinner';
import { PlazaShell } from '@/features/plaza/components/PlazaShell';
import {
  buildPartyPath,
  extractPartyCode,
} from '@/features/watch-party/lib/party-link';
import {
  closePartyAsAdmin,
  fetchPartyListings,
} from '@/features/watch-party/lib/party-rooms.client';
import type { PartyListing } from '@/features/watch-party/types';
import { usePendingNavigation } from '@/hooks/usePendingNavigation';
import { useRetainedValue } from '@/hooks/useRetainedValue';
import { useVisibilityPolling } from '@/hooks/useVisibilityPolling';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

import { PartyRoomCard } from './PartyRoomCard';

const REFRESH_INTERVAL_MS = 20_000;
const STATE_CLASS = 'px-6 py-20 text-center';

function PartyCodeForm() {
  const { pending, navigate } = usePendingNavigation();
  const [value, setValue] = useState('');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = extractPartyCode(value);
    if (code) navigate(buildPartyPath(code));
    else
      showToast('请输入 8 位房间码或邀请链接', 'info', { key: 'party-code' });
  };

  return (
    <form onSubmit={submit} className='flex min-w-0 items-center gap-2'>
      <input
        aria-label='房间码'
        placeholder='房间码'
        autoComplete='off'
        autoCapitalize='characters'
        spellCheck={false}
        enterKeyHint='go'
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className='h-9 w-full min-w-0 max-w-36 rounded-full border-0 bg-white px-4 text-sm uppercase tracking-wide text-gray-900 shadow-sm ring-1 ring-inset ring-black/[0.06] placeholder:tracking-normal placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-input-focus dark:bg-white/[0.06] dark:text-gray-100 dark:shadow-none dark:ring-white/[0.08]'
      />
      <button
        type='submit'
        disabled={pending || !value.trim()}
        className={`${LIBRARY_PILL_BUTTON_CLASS} min-w-[3.75rem] shrink-0 justify-center disabled:pointer-events-none disabled:opacity-40`}
      >
        {pending ? <Spinner className='h-4 w-4' label='正在进入' /> : '进入'}
      </button>
    </form>
  );
}

export function PartyPlazaPageClient() {
  const { session } = useAuthSession();
  const isAdmin = session.status === 'authenticated' && session.role !== 'user';
  const [rooms, setRooms] = useState<PartyListing[] | null>(null);
  const [error, setError] = useState('');
  const [closing, setClosing] = useState<PartyListing | null>(null);
  const retainedClosing = useRetainedValue(closing);
  const requestRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const next = await fetchPartyListings(controller.signal);
      if (controller.signal.aborted) return;
      setRooms(next);
      setError('');
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(getErrorMessage(cause, '观影室加载失败'));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => requestRef.current?.abort();
  }, [refresh]);
  useVisibilityPolling({
    enabled: true,
    intervalMs: REFRESH_INTERVAL_MS,
    onPoll: () => void refresh(),
  });

  const closeRoom = async () => {
    if (!closing) return;
    try {
      await closePartyAsAdmin(closing.code);
      setRooms((current) =>
        (current ?? []).filter((room) => room.code !== closing.code),
      );
    } catch (cause) {
      showToast(getErrorMessage(cause, '关闭观影室失败'), 'error');
      void refresh();
    }
    setClosing(null);
  };

  return (
    <PlazaShell active={PARTY_PLAZA_ROUTE} action={<PartyCodeForm />}>
      {rooms !== null && error && (
        <div
          role='alert'
          className='mb-3 flex items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300'
        >
          <span className='flex min-w-0 items-center gap-1.5'>
            <AlertCircle aria-hidden='true' className='h-3.5 w-3.5 shrink-0' />
            <span className='truncate'>{error}</span>
          </span>
          <button
            type='button'
            onClick={() => void refresh()}
            className='shrink-0 rounded-md px-2 py-0.5 font-medium text-brand-600 transition-colors hover:bg-brand-500/10 dark:text-brand-400'
          >
            重试
          </button>
        </div>
      )}
      {rooms === null ? (
        error ? (
          <LoadErrorState message={error} onRetry={refresh} />
        ) : (
          <ListLoadingState className={STATE_CLASS} />
        )
      ) : rooms.length === 0 ? (
        <LibraryEmptyState
          icon={UsersRound}
          title='还没有公开的观影室'
          description='在播放页点「一起看」创建，并在观影室设置里开启「在广场展示」'
          action={null}
        />
      ) : (
        <ul className='grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3'>
          {rooms.map((room) => (
            <li key={`${room.host.id}:${room.code}`}>
              <PartyRoomCard
                room={room}
                onClose={isAdmin ? () => setClosing(room) : undefined}
              />
            </li>
          ))}
        </ul>
      )}
      <ConfirmModal
        isOpen={closing !== null}
        title='关闭观影室'
        message={
          retainedClosing
            ? `关闭「${retainedClosing.host.nickname}」的观影室？房内成员会全部退出。`
            : ''
        }
        confirmText='关闭'
        danger
        onClose={() => setClosing(null)}
        onConfirm={closeRoom}
      />
    </PlazaShell>
  );
}
