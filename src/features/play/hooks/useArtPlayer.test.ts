import { act, renderHook } from '@testing-library/react';

import type { UseArtPlayerParams } from '@/features/play/hooks/artPlayerTypes';
import { useArtPlayer } from '@/features/play/hooks/useArtPlayer';
import { initializeArtPlayer } from '@/features/play/hooks/useArtPlayer.init';

jest.mock('@/features/play/hooks/useArtPlayer.init', () => ({
  initializeArtPlayer: jest.fn(() => Promise.resolve()),
}));

const detail = {
  id: '1',
  source: 'demo',
  title: '测试剧',
  episodes: ['https://cdn.example/1.m3u8'],
};

function createParams(isVideoLoading: boolean) {
  return {
    artRef: { current: document.createElement('div') },
    artPlayerRef: { current: null },
    videoUrl: detail.episodes[0],
    loading: false,
    isVideoLoading,
    playbackRetryNonce: 0,
    detail,
    currentEpisodeIndex: 0,
    totalEpisodes: 1,
    blockAdEnabled: false,
  } as unknown as UseArtPlayerParams;
}

it('页面在播放中自行打开加载层时标记恢复等待，恢复播放后才能收起', () => {
  const params = createParams(false);
  const { rerender } = renderHook((props) => useArtPlayer(props), {
    initialProps: params,
  });
  const { recoveryWaitingRef } = (initializeArtPlayer as jest.Mock).mock
    .calls[0][1];
  expect(recoveryWaitingRef.current).toBe(false);

  act(() => rerender({ ...params, isVideoLoading: true }));
  expect(recoveryWaitingRef.current).toBe(true);
  expect(initializeArtPlayer).toHaveBeenCalledTimes(1);
});
