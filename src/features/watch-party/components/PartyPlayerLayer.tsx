'use client';

import type Artplayer from 'artplayer';
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { PartyBubbles } from '@/features/watch-party/components/PartyBubbles';
import { PartyPlayerComposer } from '@/features/watch-party/components/PartyPlayerComposer';
import { PartyPlayerNotice } from '@/features/watch-party/components/PartyPlayerNotice';
import { usePartyState } from '@/features/watch-party/hooks/party-context';
import { usePartyChatUnread } from '@/features/watch-party/hooks/usePartyChatUnread';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { toDisplayText } from '@/lib/display-text';

const CHAT_CONTROL_NAME = 'party-chat';
const CHAT_ICON =
  '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 20.5l1.5-4.6A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/></svg></i>';

// 软键盘盖住页面而不缩小布局视口，须自行量出遮挡高度
function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const sync = () => {
      const covered = window.innerHeight - viewport.offsetTop - viewport.height;
      setInset(covered > 60 ? covered : 0);
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      setInset(0);
    };
  }, [active]);
  return inset;
}

/**
 * 挂在播放器节点内的观影室浮层：全屏时播放器外的内容不可见。
 * 连接状态、消息飘屏与聊天按钮仅全屏显示，由 globals.css 控制。
 */
export function PartyPlayerLayer({
  artPlayer,
  chatOpen,
  onChatOpenChange,
  bubblesEnabled,
  onToggleBubbles,
  children,
}: {
  artPlayer: Artplayer | null;
  chatOpen: boolean;
  onChatOpenChange: (open: boolean) => void;
  bubblesEnabled: boolean;
  onToggleBubbles: () => void;
  children?: ReactNode;
}) {
  const joined = usePartyState((state) => state.status === 'joined');
  const roomId = usePartyState((state) => state.roomId);
  const [fullscreen, setFullscreen] = useState(false);
  const unread = usePartyChatUnread(chatOpen || bubblesEnabled || !fullscreen);

  const keyboardInset = useKeyboardInset(chatOpen);
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const onChatOpenChangeRef = useRef(onChatOpenChange);
  onChatOpenChangeRef.current = onChatOpenChange;
  const controlRef = useRef<HTMLElement | null>(null);
  const host = artPlayer?.template?.$player;
  useCloseOnBack(Boolean(host && joined && chatOpen), () =>
    onChatOpenChangeRef.current(false),
  );

  useEffect(() => {
    if (!artPlayer) return;
    // 网页全屏会把 $player 移到 body，从留在原位的 $container 定位 [data-player-video]
    const videoContainer = (
      artPlayer.template?.$container ?? artPlayer.template?.$player
    )?.closest('[data-player-video]');
    const sync = () => {
      const inFullscreen = Boolean(
        artPlayer.fullscreen || artPlayer.fullscreenWeb,
      );
      setFullscreen(inFullscreen);
      const inImmersive =
        videoContainer?.getAttribute('data-immersive') === 'true';
      if (!inFullscreen && !inImmersive && chatOpenRef.current) {
        onChatOpenChangeRef.current(false);
      }
    };
    sync();
    artPlayer.on('fullscreen', sync);
    artPlayer.on('fullscreenWeb', sync);
    let observer: MutationObserver | null = null;
    if (videoContainer && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(sync);
      observer.observe(videoContainer, {
        attributes: true,
        attributeFilter: ['data-immersive'],
      });
    }
    return () => {
      artPlayer.off('fullscreen', sync);
      artPlayer.off('fullscreenWeb', sync);
      observer?.disconnect();
    };
  }, [artPlayer]);

  useEffect(() => {
    if (!joined) onChatOpenChangeRef.current(false);
  }, [joined]);

  useEffect(() => {
    if (!artPlayer || !joined) return;
    artPlayer.controls.add({
      name: CHAT_CONTROL_NAME,
      position: 'right',
      index: 5,
      html: CHAT_ICON,
      tooltip: toDisplayText('观影室聊天'),
      mounted: (element: HTMLElement) => {
        controlRef.current = element;
        // 按下不让输入框失焦，否则会先关闭，随后的点击又重新打开
        element.addEventListener('mousedown', (event) =>
          event.preventDefault(),
        );
      },
      click: () => onChatOpenChangeRef.current(!chatOpenRef.current),
    });
    return () => {
      controlRef.current = null;
      // 换源时播放器先于本组件销毁
      if (!artPlayer.isDestroy) artPlayer.controls.remove(CHAT_CONTROL_NAME);
    };
  }, [artPlayer, joined]);

  useEffect(() => {
    controlRef.current?.classList.toggle('ice-party-unread', unread);
  }, [artPlayer, joined, unread]);

  if (!host) return null;
  return createPortal(
    <>
      {children}
      <PartyPlayerNotice artPlayer={artPlayer} />
      {joined && (
        <div
          className='ice-party-chat'
          data-open={chatOpen || undefined}
          data-vertical-ignore-gesture={chatOpen || undefined}
          style={
            keyboardInset
              ? ({
                  '--ice-party-keyboard': `${keyboardInset}px`,
                } as CSSProperties)
              : undefined
          }
        >
          <PartyBubbles
            key={roomId}
            enabled={bubblesEnabled}
            pinned={chatOpen}
          />
          {chatOpen && (
            <PartyPlayerComposer
              artPlayer={artPlayer}
              bubblesEnabled={bubblesEnabled}
              onToggleBubbles={onToggleBubbles}
              onClose={() => onChatOpenChange(false)}
            />
          )}
        </div>
      )}
    </>,
    host,
  );
}
