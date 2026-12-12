import type { ApiSite } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';
import { NoPlayableEpisodesError } from '@/lib/downstream-sources/shared';
import type { SearchResult } from '@/lib/types';

jest.mock('@/lib/downstream', () => ({
  getDetailFromApi: jest.fn(),
}));

const { clearDetailCacheForTests, getCachedDetail } =
  require('@/lib/detail-cache') as typeof import('@/lib/detail-cache');

const mockGetDetailFromApi = getDetailFromApi as jest.Mock;

const site = { key: 'demo', name: 'demo', api: 'https://demo.test' } as ApiSite;
const otherSite = {
  key: 'other',
  name: 'other',
  api: 'https://other.test',
} as ApiSite;

function makeDetail(id: string): SearchResult {
  return { id, title: `title-${id}`, episodes: ['ep1'] } as SearchResult;
}

describe('detail-cache', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearDetailCacheForTests();
    mockGetDetailFromApi.mockImplementation((_site: ApiSite, id: string) =>
      Promise.resolve(makeDetail(id)),
    );
  });

  it('相同源与 id 只回源一次', async () => {
    const first = await getCachedDetail(site, 'abc');
    const second = await getCachedDetail(site, 'abc');

    expect(first).toEqual(makeDetail('abc'));
    expect(second).toEqual(makeDetail('abc'));
    expect(mockGetDetailFromApi).toHaveBeenCalledTimes(1);
  });

  it('并发请求合并为一次回源', async () => {
    const [a, b, c] = await Promise.all([
      getCachedDetail(site, 'abc'),
      getCachedDetail(site, 'abc'),
      getCachedDetail(site, 'abc'),
    ]);

    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(mockGetDetailFromApi).toHaveBeenCalledTimes(1);
  });

  it('取消首个消费者只结束它的等待，其他消费者和缓存填充继续', async () => {
    let resolve!: (value: SearchResult) => void;
    mockGetDetailFromApi.mockReturnValue(
      new Promise<SearchResult>((done) => {
        resolve = done;
      }),
    );
    const controller = new AbortController();
    const first = getCachedDetail(site, 'abc', controller.signal);
    const second = getCachedDetail(site, 'abc');
    controller.abort(new Error('cancelled'));
    await expect(first).rejects.toBe(controller.signal.reason);
    resolve(makeDetail('abc'));
    await expect(second).resolves.toEqual(makeDetail('abc'));
    await expect(getCachedDetail(site, 'abc')).resolves.toEqual(
      makeDetail('abc'),
    );
    expect(mockGetDetailFromApi).toHaveBeenCalledTimes(1);
  });

  it('已取消消费者不启动共享加载', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(getCachedDetail(site, 'abc', controller.signal)).rejects.toBe(
      controller.signal.reason,
    );
    expect(mockGetDetailFromApi).not.toHaveBeenCalled();
  });

  it('不同源的同一 id 不共用条目', async () => {
    await getCachedDetail(site, 'abc');
    await getCachedDetail(otherSite, 'abc');

    expect(mockGetDetailFromApi).toHaveBeenCalledTimes(2);
    expect(mockGetDetailFromApi).toHaveBeenNthCalledWith(1, site, 'abc');
    expect(mockGetDetailFromApi).toHaveBeenNthCalledWith(2, otherSite, 'abc');
  });

  it('并发消费者收到原始无剧集错误，后续请求重新回源', async () => {
    const error = new NoPlayableEpisodesError('girigiri 暂无可播放剧集');
    mockGetDetailFromApi.mockRejectedValueOnce(error);

    await Promise.all([
      expect(
        getCachedDetail(site, 'abc', new AbortController().signal),
      ).rejects.toBe(error),
      expect(getCachedDetail(site, 'abc')).rejects.toBe(error),
    ]);
    expect(mockGetDetailFromApi).toHaveBeenCalledTimes(1);
    await expect(getCachedDetail(site, 'abc')).resolves.toEqual(
      makeDetail('abc'),
    );
    expect(mockGetDetailFromApi).toHaveBeenCalledTimes(2);
  });
});
