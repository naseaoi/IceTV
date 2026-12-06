import { startsInPlayerShell } from './playStartup';

describe('startsInPlayerShell', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it.each([
    ['prefer=true', '/play'],
    ['prefer=true&source=a&id=1', '/play'],
    ['prefer=true', '/play/a/1'],
  ])('会话仅有一个聚合结果时，%s（%s）仍显示整页加载', (query, pathname) => {
    sessionStorage.setItem(
      'aggregate_group',
      JSON.stringify([{ source: 'a', id: '1' }]),
    );

    expect(startsInPlayerShell(new URLSearchParams(query), pathname)).toBe(
      false,
    );
  });

  it.each([
    ['singleSource=true', '/play'],
    ['directStart=true', '/play'],
    ['singleSource=true&prefer=true', '/play'],
    ['directStart=true&prefer=true', '/play'],
    ['', '/play/a/1'],
    ['source=a&id=1', '/play'],
  ])('已知源入口 %s（%s）从首帧显示播放器外壳', (query, pathname) => {
    expect(startsInPlayerShell(new URLSearchParams(query), pathname)).toBe(
      true,
    );
  });

  it('无参数时显示整页加载', () => {
    expect(startsInPlayerShell(new URLSearchParams(), '/play')).toBe(false);
  });
});
