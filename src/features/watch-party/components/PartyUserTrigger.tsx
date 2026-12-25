'use client';

import { type MouseEvent, type ReactNode, useRef } from 'react';

import type { CardActionAnchor } from '@/components/card-actions/actions';
import { noSelectStyle } from '@/components/video-card/constants';
import type { PartyMember } from '@/features/watch-party/types';
import { useLongPress } from '@/hooks/useLongPress';

export type PartyUser = Pick<PartyMember, 'id' | 'nickname' | 'avatar'>;
// origin 为用户所在元素，资料卡在其旁展开；菜单可另按光标定位
export type PartyUserHandler = (
  user: PartyUser,
  origin: CardActionAnchor,
  cursor?: CardActionAnchor,
) => void;

/** 可点击的房内用户：点击看资料，右键或长按打开操作菜单。 */
export function PartyUserTrigger({
  user,
  onView,
  onMenu,
  className,
  children,
}: {
  user: PartyUser;
  onView: PartyUserHandler;
  onMenu: PartyUserHandler;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const view = () => {
    if (ref.current) onView(user, ref.current.getBoundingClientRect());
  };
  // 触屏手势会拦下原生点击，短按由这里补上
  const longPress = useLongPress({
    onLongPress: () => {
      if (ref.current) onMenu(user, ref.current.getBoundingClientRect());
    },
    onClick: view,
  });
  return (
    <button
      ref={ref}
      type='button'
      aria-label={`查看 ${user.nickname} 的资料`}
      onClick={view}
      onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        onMenu(user, event.currentTarget.getBoundingClientRect(), {
          top: event.clientY,
          left: event.clientX,
          width: 0,
          height: 0,
        });
      }}
      {...longPress}
      style={noSelectStyle}
      className={className}
    >
      {children}
    </button>
  );
}
