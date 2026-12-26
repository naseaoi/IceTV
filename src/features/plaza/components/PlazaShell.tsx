'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { LIST_PLAZA_ROUTE, PARTY_PLAZA_ROUTE } from '@/components/channel-nav';
import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import PageLayout from '@/components/PageLayout';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';

const PLAZA_TABS = [
  { label: '片单', href: LIST_PLAZA_ROUTE },
  { label: '观影室', href: PARTY_PLAZA_ROUTE },
];

/** 广场各标签页共用外壳；只剩片单一类时不显示标签。 */
export function PlazaShell({
  active,
  toolbar,
  action,
  children,
}: {
  active: typeof LIST_PLAZA_ROUTE | typeof PARTY_PLAZA_ROUTE;
  toolbar?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const showTabs = useRuntimeConfig().ENABLE_WATCH_PARTY;
  return (
    <PageLayout activePath={LIST_PLAZA_ROUTE}>
      <div className={`${PAGE_CONTAINER_CLASS} pb-12 pt-4 sm:pt-8`}>
        <h1 className='sr-only'>广场</h1>
        {showTabs && (
          <div className='mb-4 flex min-h-9 items-center justify-between gap-3 sm:mb-5'>
            <nav aria-label='广场' className='flex shrink-0 gap-5'>
              {PLAZA_TABS.map((tab) => (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={tab.href === active ? 'page' : undefined}
                  className={`text-lg font-semibold leading-7 transition-colors sm:text-xl ${
                    tab.href === active
                      ? 'text-gray-900 dark:text-white'
                      : 'text-gray-400 hover:text-gray-700 dark:text-gray-500 dark:hover:text-gray-200'
                  }`}
                >
                  {tab.label}
                </Link>
              ))}
            </nav>
            {action}
          </div>
        )}
        {(toolbar || !showTabs) && (
          <div className='mb-5 flex items-center justify-between gap-3'>
            {toolbar}
            {!showTabs && action}
          </div>
        )}
        {children}
      </div>
    </PageLayout>
  );
}
