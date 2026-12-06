'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  normalizeSearchQueryInput,
  shouldRequestSearchSuggestions,
} from '@/features/search/lib/searchQuery';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';

interface SearchSuggestionsProps {
  query: string;
  isVisible: boolean;
  isComposing?: boolean;
  onSelect: (suggestion: string) => void;
  onClose: () => void;
  onCloseOnBack?: () => void;
  onEnterKey: () => void; // 新增：处理回车键的回调
}

interface SuggestionItem {
  text: string;
  type: 'related';
  icon?: React.ReactNode;
}

export default function SearchSuggestions({
  query,
  isVisible,
  isComposing = false,
  onSelect,
  onClose,
  onCloseOnBack = onClose,
  onEnterKey,
}: SearchSuggestionsProps) {
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  // 防抖定时器
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 用于中止旧请求
  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchSuggestionsFromAPI = useCallback(async (searchQuery: string) => {
    // 每次请求前取消上一次的请求
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch(
        `/api/search/suggestions?q=${encodeURIComponent(searchQuery)}`,
        {
          signal: controller.signal,
        },
      );
      if (response.ok && !controller.signal.aborted) {
        const data = await response.json();
        const apiSuggestions = data.suggestions.map(
          (item: { text: string }) => ({
            text: item.text,
            type: 'related' as const,
          }),
        );
        if (!controller.signal.aborted) {
          setSuggestions(apiSuggestions);
        }
      }
    } catch (err: unknown) {
      // 类型保护判断 err 是否是 Error 类型
      if (err instanceof Error) {
        if (err.name !== 'AbortError') {
          // 不是取消请求导致的错误才清空
          setSuggestions([]);
        }
      } else {
        // 如果 err 不是 Error 类型，也清空提示
        setSuggestions([]);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }, []);

  // 防抖触发
  const debouncedFetchSuggestions = useCallback(
    (searchQuery: string) => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
      debounceTimer.current = setTimeout(() => {
        if (
          !isComposing &&
          isVisible &&
          shouldRequestSearchSuggestions(searchQuery)
        ) {
          fetchSuggestionsFromAPI(normalizeSearchQueryInput(searchQuery));
        } else {
          setSuggestions([]);
        }
      }, 300); //300ms
    },
    [isComposing, isVisible, fetchSuggestionsFromAPI],
  );

  useEffect(() => {
    if (isComposing || !isVisible || !shouldRequestSearchSuggestions(query)) {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      setSuggestions([]);
      return;
    }
    debouncedFetchSuggestions(query);

    // 清理定时器
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [query, isVisible, isComposing, debouncedFetchSuggestions]);

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };

    if (isVisible) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isVisible, onClose]);

  // 处理键盘事件，特别是回车键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && isVisible) {
        // 阻止默认行为，避免浏览器自动选择建议
        e.preventDefault();
        e.stopPropagation();
        // 关闭搜索建议并触发搜索
        onClose();
        onEnterKey();
      }
    };

    if (isVisible) {
      document.addEventListener('keydown', handleKeyDown, true);
    }

    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isVisible, onClose, onEnterKey]);

  useCloseOnBack(isVisible && suggestions.length > 0, onCloseOnBack);

  if (!isVisible || suggestions.length === 0) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className='absolute left-0 right-0 top-full z-[600] mt-1 max-h-80 overflow-y-auto overscroll-contain rounded-xl bg-white p-1 shadow-2xl shadow-black/10 ring-1 ring-gray-900/[0.08] dark:bg-gray-900 dark:shadow-black/50 dark:ring-white/[0.08]'
    >
      {suggestions.map((suggestion) => (
        <button
          key={`related-${suggestion.text}`}
          onClick={() => onSelect(suggestion.text)}
          className='flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 hover:bg-gray-900/[0.05] dark:hover:bg-white/[0.06]'
        >
          <span className='flex-1 truncate text-sm text-gray-700 dark:text-gray-300'>
            {suggestion.text}
          </span>
        </button>
      ))}
    </div>
  );
}
