'use client';

import type Artplayer from 'artplayer';
import { ArrowUp, MessageSquare, MessageSquareOff } from 'lucide-react';
import {
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

import Spinner from '@/components/Spinner';
import { useParty } from '@/features/watch-party/hooks/party-context';
import { PARTY_MESSAGE_LENGTH } from '@/features/watch-party/types';
import { toDisplayText } from '@/lib/display-text';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

/** 播放器内聊天输入。空内容回车、Esc 或点到别处即收起。 */
export function PartyPlayerComposer({
  artPlayer,
  bubblesEnabled,
  onToggleBubbles,
  onClose,
}: {
  artPlayer: Artplayer | null;
  bubblesEnabled: boolean;
  onToggleBubbles: () => void;
  onClose: () => void;
}) {
  const { session } = useParty();
  const inputRef = useRef<HTMLInputElement>(null);
  const sendingRef = useRef(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sendingRef.current) return;
    const content = text.trim();
    if (!content) {
      onClose();
      return;
    }
    if (document.activeElement !== inputRef.current) {
      inputRef.current?.focus({ preventScroll: true });
    }
    sendingRef.current = true;
    setSending(true);
    try {
      await session.send({ action: 'message', text: content });
      setText((current) =>
        current.startsWith(text) ? current.slice(text.length) : current,
      );
    } catch (error) {
      const message = getErrorMessage(error, '发送失败，请稍后重试');
      if (artPlayer?.fullscreen) {
        artPlayer.notice.show = toDisplayText(message);
      } else {
        showToast(message, 'error');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    onClose();
  };

  const handleBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget) && !text.trim())
      onClose();
  };

  return (
    <form
      aria-label='观影室聊天'
      onSubmit={submit}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      className='ice-party-composer'
    >
      <input
        ref={inputRef}
        value={text}
        aria-label='发送聊天消息'
        placeholder='发条消息…'
        autoComplete='off'
        enterKeyHint='send'
        maxLength={PARTY_MESSAGE_LENGTH}
        onChange={(event) => setText(event.target.value)}
        className='h-9 min-w-0 flex-1 border-0 bg-transparent p-0 text-base text-white placeholder:text-[13px] placeholder:text-gray-400 focus:outline-none focus:ring-0 [@media(pointer:fine)]:text-sm'
      />
      <button
        type='button'
        aria-pressed={bubblesEnabled}
        aria-label='显示消息飘屏'
        title={bubblesEnabled ? '关闭消息飘屏' : '开启消息飘屏'}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggleBubbles}
        className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-300 transition-colors hover:bg-white/10 hover:text-white'
      >
        {bubblesEnabled ? (
          <MessageSquare aria-hidden='true' className='h-4 w-4' />
        ) : (
          <MessageSquareOff aria-hidden='true' className='h-4 w-4' />
        )}
      </button>
      <button
        type='submit'
        aria-label='发送'
        disabled={sending || !text.trim()}
        aria-busy={sending}
        onMouseDown={(event) => event.preventDefault()}
        className='flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white transition-colors hover:bg-brand-500 disabled:bg-white/15 disabled:text-gray-400'
      >
        {sending ? (
          <Spinner className='h-3.5 w-3.5' />
        ) : (
          <ArrowUp aria-hidden='true' className='h-4 w-4' />
        )}
      </button>
    </form>
  );
}
