'use client';

import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  createContext,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';

import { useSite } from '@/components/SiteProvider';

type PageTitle = { titlePart: string | null } | null;
const TitleContext = createContext<Dispatch<SetStateAction<PageTitle>> | null>(
  null,
);

/** 位于路由门禁、Suspense 与页面错误边界外，所有状态共享唯一的 React 标题节点。 */
export function DocumentTitleProvider({ children }: { children: ReactNode }) {
  const { siteName } = useSite();
  const [pageTitle, setPageTitle] = useState<PageTitle>(null);
  return (
    <TitleContext.Provider value={setPageTitle}>
      <title>
        {pageTitle?.titlePart
          ? `${pageTitle.titlePart} - ${siteName}`
          : siteName}
      </title>
      {children}
    </TitleContext.Provider>
  );
}

export function useDocumentTitle(titlePart: string | null) {
  const setPageTitle = useContext(TitleContext);
  useLayoutEffect(() => {
    if (!setPageTitle) return;
    const entry = { titlePart };
    setPageTitle(entry);
    // Activity 隐藏时撤销，恢复时重新登记；旧页面的清理不能清掉新页面的标题。
    return () =>
      setPageTitle((current) => (current === entry ? null : current));
  }, [setPageTitle, titlePart]);
}
