import { renderHook } from '@testing-library/react';
import type { ReadonlyURLSearchParams } from 'next/navigation';

import { usePlayPageState } from '@/features/play/hooks/usePlayPageState';

function params(query: string) {
  return new URLSearchParams(query) as unknown as ReadonlyURLSearchParams;
}

describe('usePlayPageState 地址参数', () => {
  it('只在首次渲染读取地址参数，换源同步地址后的重渲染不改动页面状态', () => {
    const { result, rerender } = renderHook(
      ({ searchParams }) => usePlayPageState(searchParams),
      {
        initialProps: {
          searchParams: params('source=a&id=a-id&title=%E6%B5%8B%E8%AF%95'),
        },
      },
    );

    rerender({
      searchParams: params('source=b&id=b-id&title=%E5%85%B6%E4%BB%96'),
    });

    expect(result.current.currentSource).toBe('a');
    expect(result.current.currentId).toBe('a-id');
    expect(result.current.videoTitle).toBe('测试');
  });

  it.each([
    ['portrait=1', true],
    ['portrait=0', false],
    ['portrait=true', false],
    ['', false],
  ])('仅初始化时读取竖屏提示 %s', (query, expected) => {
    const { result, rerender } = renderHook(
      ({ query }) => usePlayPageState(params(query)),
      { initialProps: { query } },
    );
    expect(result.current.portraitHint).toBe(expected);

    rerender({ query: expected ? '' : 'portrait=1' });
    expect(result.current.portraitHint).toBe(expected);
  });

  it('短地址的源与编号从路径解析，不依赖地址参数', () => {
    const { result } = renderHook(() =>
      usePlayPageState(params(''), '/play/a%2Fb/%E7%BC%96%E5%8F%B7'),
    );

    expect(result.current.currentSource).toBe('a/b');
    expect(result.current.currentId).toBe('编号');
    expect(result.current.loadingStage).toBe('fetching');
    expect(result.current.loadingMessage).toBe('正在获取视频详情...');
  });

  it('无明确目标源或需要选源时首帧加载阶段保持搜索播放源', () => {
    const titleOnly = renderHook(() =>
      usePlayPageState(params('title=%E6%B5%8B%E8%AF%95'), '/play'),
    );
    expect(titleOnly.result.current.loadingStage).toBe('searching');
    expect(titleOnly.result.current.loadingMessage).toBe('正在搜索播放源...');

    const prefer = renderHook(() =>
      usePlayPageState(params('source=a&id=a-id&prefer=true'), '/play'),
    );
    expect(prefer.result.current.loadingStage).toBe('searching');
  });
});
