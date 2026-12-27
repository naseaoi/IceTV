'use client';

import { ArrowUp } from 'lucide-react';
import {
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import Spinner from '@/components/Spinner';
import {
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import { PARTY_MESSAGE_LENGTH } from '@/features/watch-party/types';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

// 24px 行高加上下内边距，最多约 4 行
const MAX_TEXTAREA_HEIGHT_PX = 100;
const COUNTER_THRESHOLD = 250;
const KEYBOARD_INSET_THRESHOLD_PX = 60;
const CRAMPED_PANEL_HEIGHT_PX = 180;

function truncateCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

interface PartyChatComposerProps {
  mobile?: boolean;
  panelRef: RefObject<HTMLDivElement | null>;
  focusRequest?: number;
  onFocusHandled?: () => void;
}

export const PartyChatComposer = memo(function PartyChatComposer({
  mobile = false,
  panelRef,
  focusRequest = 0,
  onFocusHandled,
}: PartyChatComposerProps) {
  const { session, chatDraftRef } = useParty();
  const roomId = usePartyState((state) => state.roomId);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const sendingRef = useRef(false);
  const latestRoomIdRef = useRef(roomId);
  latestRoomIdRef.current = roomId;
  const [text, setText] = useState(() =>
    chatDraftRef.current.roomId === roomId ? chatDraftRef.current.text : '',
  );
  const [sending, setSending] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [floatingComposer, setFloatingComposer] = useState<{
    active: boolean;
    bottom: number;
  }>({ active: false, bottom: 0 });

  const prevRoomIdRef = useRef(roomId);
  useEffect(() => {
    if (prevRoomIdRef.current !== roomId) {
      prevRoomIdRef.current = roomId;
      setText(
        chatDraftRef.current.roomId === roomId ? chatDraftRef.current.text : '',
      );
      return;
    }
    chatDraftRef.current = { roomId, text };
  }, [chatDraftRef, roomId, text]);

  useEffect(() => {
    if (!focusRequest) return;
    textareaRef.current?.focus({ preventScroll: true });
    onFocusHandled?.();
  }, [focusRequest, onFocusHandled]);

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
  }, [mobile, inputFocused, panelRef]);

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
    const sentRoomId = roomId;
    sendingRef.current = true;
    setSending(true);
    try {
      await session.send({ action: 'message', text: trimmed });
      // 发送在途卸载时也要清掉同房草稿中已发出的前缀；等待期间可能接着输入下一条
      if (
        chatDraftRef.current.roomId === sentRoomId &&
        chatDraftRef.current.text.startsWith(text)
      ) {
        chatDraftRef.current = {
          roomId: sentRoomId,
          text: chatDraftRef.current.text.slice(text.length),
        };
      }
      if (latestRoomIdRef.current !== sentRoomId) return;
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
  }, [chatDraftRef, roomId, session, text]);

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

  return (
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
  );
});
