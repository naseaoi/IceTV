import { hasStartupSource } from './playStartup';

describe('hasStartupSource', () => {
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
  ])('会话仅有一个聚合结果时，%s（%s）仍需搜索选源', (query, pathname) => {
    sessionStorage.setItem(
      'aggregate_group',
      JSON.stringify([{ source: 'a', id: '1' }]),
    );

    expect(hasStartupSource(new URLSearchParams(query), pathname)).toBe(false);
  });

  it.each([
    ['singleSource=true', '/play'],
    ['directStart=true', '/play'],
    ['singleSource=true&prefer=true', '/play'],
    ['directStart=true&prefer=true', '/play'],
    ['', '/play/a/1'],
    ['source=a&id=1', '/play'],
  ])('已知源入口 %s（%s）可直接准备播放', (query, pathname) => {
    expect(hasStartupSource(new URLSearchParams(query), pathname)).toBe(true);
  });

  it('无参数时尚未确定播放源', () => {
    expect(hasStartupSource(new URLSearchParams(), '/play')).toBe(false);
  });
});
