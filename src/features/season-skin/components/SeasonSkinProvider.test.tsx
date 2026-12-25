import { act, fireEvent, render, screen } from '@testing-library/react';

import { RuntimeConfigProvider } from '@/components/RuntimeConfigProvider';
import {
  SeasonSkinProvider,
  useSeasonSkin,
} from '@/features/season-skin/components/SeasonSkinProvider';
import {
  buildSeasonSkinInitScript,
  isSeasonSkinDisabled,
  SEASON_SKIN_COOKIE,
} from '@/features/season-skin/lib/season-skin-preference';
import { DEFAULT_RUNTIME_CONFIG } from '@/lib/runtime-config';

let mockPathname = '/';
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));

const root = document.documentElement;
const cookieValue = () =>
  document.cookie
    .split('; ')
    .find((item) => item.startsWith(`${SEASON_SKIN_COOKIE}=`))
    ?.split('=')[1];

function Probe() {
  const { skin, available, enabled, setEnabled } = useSeasonSkin();
  return (
    <button onClick={() => setEnabled(!enabled)}>
      {`${skin}|${available}|${enabled}`}
    </button>
  );
}

const tree = (initialEnabled = true) => (
  <RuntimeConfigProvider
    initialConfig={{ ...DEFAULT_RUNTIME_CONFIG, SEASON_SKIN: 'spring' }}
  >
    <SeasonSkinProvider initialEnabled={initialEnabled}>
      <Probe />
    </SeasonSkinProvider>
  </RuntimeConfigProvider>
);

beforeEach(() => {
  mockPathname = '/';
  delete root.dataset.skin;
  document.cookie = `${SEASON_SKIN_COOKIE}=; Path=/; Max-Age=0`;
});

it('关闭与重新开启即时换肤、写入偏好并刷新消息', () => {
  const refreshed = jest.fn();
  window.addEventListener('messagesUpdated', refreshed);
  render(tree());
  expect(root.dataset.skin).toBe('spring');

  fireEvent.click(screen.getByText('spring|true|true'));
  expect(screen.getByText('null|true|false')).toBeInTheDocument();
  expect(root.dataset.skin).toBeUndefined();
  expect(isSeasonSkinDisabled(cookieValue())).toBe(true);
  expect(refreshed).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button'));
  expect(root.dataset.skin).toBe('spring');
  expect(isSeasonSkinDisabled(cookieValue())).toBe(false);
  window.removeEventListener('messagesUpdated', refreshed);
});

it('站点停止提供皮肤后撤下', () => {
  render(tree());
  act(() => {
    window.dispatchEvent(
      new CustomEvent('runtime-config-updated', {
        detail: { ...DEFAULT_RUNTIME_CONFIG, SEASON_SKIN: null },
      }),
    );
  });
  expect(screen.getByText('null|false|true')).toBeInTheDocument();
  expect(root.dataset.skin).toBeUndefined();
});

it.each([
  ['/admin', false],
  ['/administrator', true],
  ['/recap/token', false],
  ['/u/abc/recap/2026', false],
  ['/u/abc', true],
  ['/play', true],
])('%s 的首绘脚本与客户端换页判断一致', (path, skinned) => {
  root.dataset.skin = 'spring';
  window.history.replaceState(null, '', path);
  new Function(buildSeasonSkinInitScript())();
  expect(root.dataset.skin === 'spring').toBe(skinned);

  mockPathname = path;
  render(tree());
  expect(root.dataset.skin === 'spring').toBe(skinned);
  window.history.replaceState(null, '', '/');
});
