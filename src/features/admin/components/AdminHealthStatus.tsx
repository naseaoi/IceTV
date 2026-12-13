'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { usePresence } from '@/hooks/usePresence';

type OpenMode = 'hover' | 'touch' | 'keyboard';
let closeActiveHealthStatus: ((immediate?: boolean) => void) | null = null;

const BADGE_CLASS =
  'inline-flex items-center justify-center whitespace-nowrap rounded px-1.5 text-xs leading-5';
const SCORE_CLASS = 'text-right text-xs leading-5 tabular-nums';
const TRIGGER_CLASS =
  'inline-flex shrink-0 items-center justify-end gap-2 rounded outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

export function AdminHealthStatus({
  label,
  scoreLabel,
  scoreClassName,
  badges = [],
  loading = false,
  disabled = false,
  children,
  scoreContent,
  className = '',
}: {
  label: string;
  scoreLabel: string;
  scoreClassName: string;
  badges?: { label: string; className: string }[];
  loading?: boolean;
  disabled?: boolean;
  children: ReactNode;
  scoreContent?: ReactNode;
  className?: string;
}) {
  const [mode, setMode] = useState<OpenMode | null>(null);
  const [replaced, setReplaced] = useState(false);
  const open = mode !== null && !loading && !disabled;
  const presence = usePresence(open, 200);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const pointerType = useRef<string | null>(null);
  const close = useCallback(
    function close(immediate = false) {
      cancelClose();
      setMode(null);
      // 保留退场中浮层的所有权，新入口打开时也能立即移除旧层。
      if (immediate) {
        setReplaced(true);
        if (closeActiveHealthStatus === close) closeActiveHealthStatus = null;
      }
    },
    [cancelClose],
  );
  const show = (nextMode: OpenMode) => {
    if (loading || disabled) return;
    cancelClose();
    if (closeActiveHealthStatus !== close) closeActiveHealthStatus?.(true);
    closeActiveHealthStatus = close;
    setReplaced(false);
    setMode(nextMode);
  };
  const enter = (type: string) => {
    cancelClose();
    if (type === 'mouse') show('hover');
  };
  const leave = () => {
    cancelClose();
    if (mode !== 'hover') return;
    closeTimer.current = setTimeout(() => close(), 150);
  };
  const blur = (nextTarget: EventTarget | null) => {
    pointerType.current = null;
    if (
      nextTarget instanceof Node &&
      (triggerRef.current?.contains(nextTarget) ||
        panelRef.current?.contains(nextTarget))
    )
      return;
    close();
  };
  useEffect(
    () => () => {
      cancelClose();
      if (closeActiveHealthStatus === close) closeActiveHealthStatus = null;
    },
    [cancelClose, close],
  );

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!open || !trigger || !panel) return;
    const rect = trigger.getBoundingClientRect();
    panel.style.maxHeight = `${Math.max(0, window.innerHeight - 16)}px`;
    const clampTop = (top: number) =>
      Math.max(8, Math.min(top, window.innerHeight - panel.offsetHeight - 8));
    // 优先放在触发器左侧，不盖住同列上下相邻行，鼠标可沿列直接移到下一行；左侧放不下时退回上下展开。
    // 触发器占满列宽、内容右对齐，按可见内容的左缘定位，否则面板与分数之间隔着整段留白
    const anchorLeft = Math.min(
      rect.right,
      ...Array.from(trigger.children, (child) =>
        Math.max(rect.left, child.getBoundingClientRect().left),
      ),
    );
    const sideLeft = anchorLeft - 8 - panel.offsetWidth;
    if (sideLeft >= 8) {
      panel.style.top = `${clampTop(rect.top + rect.height / 2 - panel.offsetHeight / 2)}px`;
      panel.style.left = `${sideLeft}px`;
      panel.style.setProperty('--popover-origin', 'center right');
      panel.style.setProperty('--popover-shift', '0px');
      return;
    }
    const up = rect.bottom + 8 + panel.offsetHeight > window.innerHeight - 8;
    panel.style.top = `${clampTop(up ? rect.top - 8 - panel.offsetHeight : rect.bottom + 8)}px`;
    panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.setProperty(
      '--popover-origin',
      `${up ? 'bottom' : 'top'} left`,
    );
    panel.style.setProperty('--popover-shift', up ? '6px' : '-6px');
  }, [open, presence.mounted, children]);

  useCloseOnBack(open, close);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        !triggerRef.current?.contains(event.target as Node) &&
        !panelRef.current?.contains(event.target as Node)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    const scroll = (event: Event) => {
      if (
        event.target instanceof Node &&
        panelRef.current?.contains(event.target)
      )
        return;
      close();
    };
    const resize = () => close();
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={triggerRef}
        type='button'
        disabled={loading || disabled}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        aria-busy={loading}
        onPointerEnter={(event) => enter(event.pointerType)}
        onPointerLeave={leave}
        onPointerDown={(event) => {
          pointerType.current = event.pointerType;
        }}
        onFocus={(event) => {
          if (
            !pointerType.current &&
            event.currentTarget.matches(':focus-visible')
          )
            show('keyboard');
        }}
        onKeyDown={() => {
          pointerType.current = null;
        }}
        onClick={(event) => {
          const type = pointerType.current;
          pointerType.current = null;
          if (type === 'touch' || type === 'pen') {
            if (mode === 'touch') close();
            else show('touch');
          } else {
            show(event.detail === 0 && !type ? 'keyboard' : 'hover');
          }
        }}
        onBlur={(event) => blur(event.relatedTarget)}
        className={`${TRIGGER_CLASS} ${className}`}
      >
        {loading ? (
          <span className={`${BADGE_CLASS} skeleton`} aria-hidden='true'>
            <span className='invisible'>{scoreLabel}</span>
          </span>
        ) : (
          <>
            {badges.length > 0 && (
              <span className='inline-flex shrink-0 flex-col items-end gap-1'>
                {badges.map((badge, index) => (
                  <span
                    key={badge.label}
                    className={`${BADGE_CLASS} ${index > 0 ? 'hidden md:inline-flex' : ''} ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                ))}
              </span>
            )}
            <span
              className={`${scoreContent ? '' : SCORE_CLASS} ${badges.length ? 'hidden md:inline-block' : 'inline-block'} ${scoreClassName}`}
            >
              {scoreContent ?? scoreLabel}
            </span>
          </>
        )}
      </button>
      {presence.mounted &&
        !replaced &&
        createPortal(
          <div
            ref={panelRef}
            id={id}
            role='tooltip'
            tabIndex={0}
            onBlur={(event) => blur(event.relatedTarget)}
            data-open={presence.visible}
            onPointerEnter={(event) => enter(event.pointerType)}
            onPointerLeave={leave}
            className='motion-popover fixed left-0 top-0 z-[10000] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-xl bg-white p-3 text-xs leading-5 text-gray-700 shadow-xl ring-1 ring-black/[0.08] dark:bg-gray-900 dark:text-gray-200 dark:ring-white/10'
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

export function AdminHealthDailyStrip<Status extends string>({
  daily,
  statuses,
  aside,
}: {
  daily: readonly { date: string; status: Status }[];
  statuses: Record<Status, { label: string; className: string }>;
  /** 与图例同行右对齐的补充信息。 */
  aside?: ReactNode;
}) {
  return (
    <>
      <div className='flex gap-1' aria-label='逐日运行状态（UTC）'>
        {daily.map((day) => {
          const status = statuses[day.status];
          return (
            <div
              key={day.date}
              className='min-w-0 flex-1 text-center'
              title={`${day.date}：${status.label}`}
            >
              <div className={`h-2 rounded-sm ${status.className}`} />
              <span className='text-[10px] text-gray-500 dark:text-gray-400'>
                {day.date.slice(5)}
              </span>
              <span className='sr-only'>{status.label}</span>
            </div>
          );
        })}
      </div>
      <div className='mt-1 flex flex-wrap items-center justify-between gap-x-3'>
        <div className='flex flex-wrap gap-x-2 text-[10px] text-gray-500 dark:text-gray-400'>
          {(Object.keys(statuses) as Status[]).map((key) => {
            const status = statuses[key];
            return (
              <span key={key} className='inline-flex items-center gap-1'>
                <span
                  className={`h-1.5 w-1.5 rounded-sm ${status.className}`}
                />
                {status.label}
              </span>
            );
          })}
        </div>
        {aside}
      </div>
    </>
  );
}
