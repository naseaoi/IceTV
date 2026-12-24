import { act, fireEvent, render, screen } from '@testing-library/react';
import type Artplayer from 'artplayer';

import { usePhoneOrientation } from '@/hooks/usePhoneOrientation';

import { RotateFullscreenHint } from './RotateFullscreenHint';

jest.mock('@/hooks/usePhoneOrientation', () => ({
  usePhoneOrientation: jest.fn(),
}));
jest.mock('@/lib/player-utils', () => ({
  supportsContainerFullscreen: () => false,
}));

const mockOrientation = usePhoneOrientation as jest.Mock;

function createRef(videoWidth: number, videoHeight: number) {
  return {
    current: { video: { videoWidth, videoHeight } } as unknown as Artplayer,
  };
}

describe('RotateFullscreenHint', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    mockOrientation.mockReturnValue('portrait');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const wide = createRef(1920, 1080);
  const hint = (fullscreen: boolean, ref = wide) => (
    <RotateFullscreenHint fullscreen={fullscreen} artPlayerRef={ref} />
  );
  const flush = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

  it('竖持全屏看横版视频时提示，超时自动消失，点按立即关闭', () => {
    const { rerender } = render(hint(false));
    expect(screen.queryByRole('status')).toBeNull();

    rerender(hint(true));
    expect(screen.getByRole('status')).toBeTruthy();
    flush(6_000);
    flush(1_000);
    expect(screen.queryByRole('status')).toBeNull();

    rerender(hint(false));
    rerender(hint(true));
    fireEvent.click(screen.getByRole('status'));
    flush(500);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('竖版视频与非手机视口不提示', () => {
    const { rerender } = render(hint(true, createRef(720, 1280)));
    expect(screen.queryByRole('status')).toBeNull();
    rerender(hint(false));
    mockOrientation.mockReturnValue(null);
    rerender(hint(true));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('最多提示 3 次', () => {
    const { rerender } = render(hint(false));
    const shown = Array.from({ length: 4 }, () => {
      rerender(hint(true));
      const visible = screen.queryByRole('status') !== null;
      rerender(hint(false));
      flush(500);
      return visible;
    });
    expect(shown).toEqual([true, true, true, false]);
  });

  it('横持全屏过一次后不再提示', () => {
    mockOrientation.mockReturnValue('landscape');
    const { rerender } = render(hint(true));
    mockOrientation.mockReturnValue('portrait');
    rerender(hint(true));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
