import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import type { ApiSite } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';

const originalFetch = global.fetch;

const SITE: ApiSite = {
  key: 'jisu',
  name: '极速资源',
  api: 'https://api.example.com/api.php/provide/vod',
  detail: 'https://page.example.com',
};
const PAGE_URL = 'https://page.example.com/index.php/vod/detail/id/110900.html';

const API_ITEM = {
  vod_id: 110900,
  vod_name: '测试动画',
  vod_pic: 'https://img.example.com/api.jpg',
  vod_class: '动画,日本动漫',
  vod_year: '2026',
  vod_content: '接口简介<br>',
  type_name: '日本动漫',
  vod_douban_id: 38194261,
  vod_play_url:
    '第1集$https://v.example.com/api/1/index.m3u8#第2集$https://v.example.com/api/2/index.m3u8',
};

const PAGE_HTML = `
  <h1>页面标题</h1>
  <img src="https://img.example.com/page.jpg">
  <span>2026</span>
  <li>第1集$https://v.example.com/page/1/index.m3u8</li>
`;

installStreamPolyfills();

function responseAt(url: string, body: string): Response {
  const response = new Response(body);
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function mockResponses(api: unknown, page = PAGE_HTML) {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === PAGE_URL) {
      return responseAt(url, page);
    }
    if (api instanceof Error) throw api;
    return responseAt(url, JSON.stringify(api));
  });
  return fetchMock;
}

describe('配置了详情页的源', () => {
  it.each([
    ['全2集', 'ended'],
    ['更新至2集', 'ongoing'],
  ])('详情映射作品状态 %s', async (vod_remarks, expected) => {
    mockResponses({ list: [{ ...API_ITEM, vod_remarks }] });
    expect((await getDetailFromApi(SITE, '110900')).series_status).toBe(
      expected,
    );
  });

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('保留接口参数、编码 ID 并按 ID 选择详情', async () => {
    const fetchMock = mockResponses({
      list: [API_ITEM, { ...API_ITEM, vod_id: 'a&b', vod_name: '匹配项' }],
    });
    const result = await getDetailFromApi(
      { ...SITE, api: SITE.api + '?token=a%2Bb&ac=old' },
      'a&b',
    );
    expect(result.title).toBe('匹配项');
    expect(
      Object.fromEntries(new URL(fetchMock.mock.calls[0][0]).searchParams),
    ).toEqual({ token: 'a+b', ac: 'videolist', ids: 'a&b' });
  });

  it('编号错配拒绝详情，缺编号仍采用首项', async () => {
    const site = { ...SITE, detail: '' };
    mockResponses({ list: [API_ITEM] });
    await expect(getDetailFromApi(site, '1')).rejects.toThrow('详情内容无效');
    mockResponses({ list: [{ ...API_ITEM, vod_id: undefined }] });
    await expect(getDetailFromApi(site, '1')).resolves.toMatchObject({
      title: API_ITEM.vod_name,
    });
  });

  it('详情页回退将源站返回的编号保留为单个路径段', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockRejectedValueOnce(new Error('network'));
    fetchMock.mockResolvedValueOnce(responseAt(PAGE_URL, PAGE_HTML));
    await getDetailFromApi(SITE, 'a/b?c#d');
    expect(fetchMock.mock.calls[1][0]).toBe(
      PAGE_URL.replace('110900', 'a%2Fb%3Fc%23d'),
    );
  });

  it('接口等待十秒后详情页仅剩五秒预算', async () => {
    jest.useFakeTimers();
    (global.fetch as jest.Mock).mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('timeout'))),
        ),
    );
    const result = expect(getDetailFromApi(SITE, '110900')).rejects.toThrow(
      'timeout',
    );
    jest.advanceTimersByTime(10_000);
    await new Promise<void>((resolve) =>
      jest.requireActual('timers').setImmediate(resolve),
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(5_000);
    await result;
  });

  it('接口有可播放剧集时直接用接口详情，不抓详情页', async () => {
    const fetchMock = mockResponses({ list: [API_ITEM] });

    const detail = await getDetailFromApi(SITE, '110900');

    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
      PAGE_URL,
    );
    expect(detail).toEqual(
      expect.objectContaining({
        title: '测试动画',
        class: '动画,日本动漫',
        type_name: '日本动漫',
        desc: '接口简介',
        douban_id: 38194261,
        episodes: [
          'https://v.example.com/api/1/index.m3u8',
          'https://v.example.com/api/2/index.m3u8',
        ],
      }),
    );
  });

  it('接口没有可播放剧集时剧集取详情页，元数据保留接口字段', async () => {
    mockResponses({ list: [{ ...API_ITEM, vod_play_url: '' }] });

    const detail = await getDetailFromApi(SITE, '110900');

    expect(detail).toEqual(
      expect.objectContaining({
        title: '页面标题',
        poster: 'https://img.example.com/page.jpg',
        class: '动画,日本动漫',
        type_name: '日本动漫',
        desc: '接口简介',
        douban_id: 38194261,
        episodes: ['https://v.example.com/page/1/index.m3u8'],
        episodes_titles: ['1'],
      }),
    );
  });

  it('接口请求失败时退回详情页', async () => {
    mockResponses(new Error('network'));

    const detail = await getDetailFromApi(SITE, '110900');

    expect(detail).toEqual(
      expect.objectContaining({
        title: '页面标题',
        episodes: ['https://v.example.com/page/1/index.m3u8'],
        class: '',
        douban_id: 0,
      }),
    );
  });
});
