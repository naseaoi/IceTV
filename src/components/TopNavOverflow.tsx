'use client';

import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { usePresence } from '@/hooks/usePresence';
import { snapToDevicePixel } from '@/lib/pixel-snap';

import type { ChannelItem } from './channel-nav';

const MENU_GAP = 6;
const VIEWPORT_GAP = 8;
const MENU_EXIT_MS = 200;

interface TopNavOverflowProps {
  items: ChannelItem[];
  activeHref?: string;
  selected: boolean;
  triggerClassName: string;
  indicator?: ReactNode;
  onPrefetch: (href: string) => void;
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
}

// 顶栏放不下的频道；当前页在其中时由触发器承担选中态与指示条
export function TopNavOverflow({
  items,
  activeHref,
  selected,
  triggerClassName,
  indicator,
  onPrefetch,
  onNavigate,
}: TopNavOverflowProps) {
  const [open, setOpen] = useState(false);
  const presence = usePresence(open, MENU_EXIT_MS);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useCloseOnBack(open && items.length > 0, () => {
    setOpen(false);
    triggerRef.current?.focus();
  });

  useLayoutEffect(() => {
    if (!open || !presence.mounted) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const left = Math.min(
      Math.max(VIEWPORT_GAP, rect.left),
      window.innerWidth - menu.offsetWidth - VIEWPORT_GAP,
    );
    menu.style.top = `${snapToDevicePixel(rect.bottom + MENU_GAP)}px`;
    menu.style.left = `${snapToDevicePixel(left)}px`;
  }, [open, presence.mounted]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !menuRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      )
        close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type='button'
        aria-haspopup='menu'
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        data-active={selected}
        data-indicator-target={selected || undefined}
        className={`${triggerClassName} inline-flex items-center gap-0.5`}
      >
        更多
        <ChevronDown
          aria-hidden='true'
          className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
        />
        {indicator}
      </button>
      {presence.mounted &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role='menu'
            aria-label='更多频道'
            data-open={presence.visible}
            style={
              {
                '--popover-origin': 'top left',
                '--popover-shift': '-6px',
              } as CSSProperties
            }
            className='motion-popover fixed left-0 top-0 z-[10000] w-max rounded-xl bg-white p-1 shadow-xl shadow-black/[0.08] ring-1 ring-black/[0.08] dark:bg-gray-900 dark:shadow-black/40 dark:ring-white/10'
          >
            {items.map((item) => {
              const active = item.href === activeHref;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={false}
                  role='menuitem'
                  aria-current={active ? 'page' : undefined}
                  onMouseEnter={() => onPrefetch(item.href)}
                  onFocus={() => onPrefetch(item.href)}
                  onClick={(event) => {
                    setOpen(false);
                    onNavigate(event, item.href);
                  }}
                  className={`flex h-9 items-center whitespace-nowrap rounded-lg px-3 text-sm outline-none transition-colors hover:bg-gray-100 focus-visible:bg-gray-100 dark:hover:bg-white/[0.06] dark:focus-visible:bg-white/[0.06] ${
                    active
                      ? 'font-medium text-brand-600 dark:text-brand-400'
                      : 'text-gray-700 dark:text-gray-200'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
