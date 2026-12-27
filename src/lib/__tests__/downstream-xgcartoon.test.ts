/** @jest-environment node */

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import type { ApiSite } from '@/lib/config';
import { getDetailFromApi, searchFirstPageFromApi } from '@/lib/downstream';
import {
  getDetailFromXgcartoon,
  resolveXgcartoonEpisodeUrlByPath,
  searchFromXgcartoon,
} from '@/lib/downstream-sources/xgcartoon';
import { ResourceLimitError } from '@/lib/server-resource-errors';

installStreamPolyfills();

const originalFetch = global.fetch;

function createTextResponse(data: string, ok = true): Response {
  return new Response(data, { status: ok ? 200 : 500 });
}

function createXgcartoonSite(api = 'https://www.xgcartoon.com'): ApiSite {
  return {
    key: 'xigua',
    name: '西瓜卡通',
    api,
  };
}

describe('西瓜卡通搜索失败诊断', () => {
  const site = createXgcartoonSite();
  const query = '私密搜索词';

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('全部入口 HTTP 失败保留各入口状态码并取消正文', async () => {
    const cancels = [jest.fn(), jest.fn(), jest.fn()];
    const fetchMock = global.fetch as jest.Mock;
    [503, 403, 502].forEach((status, index) => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status,
        body: { cancel: cancels[index] },
      });
    });
    const pending = searchFromXgcartoon(site, query);
    await expect(pending).rejects.toThrow('入口1: 西瓜卡通搜索请求失败 (503)');
    await expect(pending).rejects.toThrow('入口2: 西瓜卡通搜索请求失败 (403)');
    await expect(pending).rejects.toThrow('入口3: 西瓜卡通搜索请求失败 (502)');
    await expect(pending).rejects.not.toThrow(query);
    await expect(pending).rejects.not.toThrow('https://');
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).origin)).toEqual([
      'https://www.xgcartoon.com',
      'https://cn1.xgcartoon.com',
      'https://cn.xgcartoon.com',
    ]);
    cancels.forEach((cancel) => expect(cancel).toHaveBeenCalledTimes(1));
  });

  it('汇总 HTTP、超时与网络异常，排除上游错误里的关键词和地址', async () => {
    jest.useFakeTimers();
    const fetchMock = global.fetch as jest.Mock;
    fetchMock
      .mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(init.signal?.reason),
            );
          }),
      )
      .mockResolvedValueOnce({ ok: false, status: 403, body: null })
      .mockRejectedValueOnce(
        Object.assign(new TypeError(`https://example.test/?q=${query}`), {
          cause: { code: 'ECONNRESET' },
        }),
      );
    const pending = searchFromXgcartoon(site, query);
    const assertion = expect(pending).rejects.toThrow(
      '入口1: 西瓜卡通搜索请求超时; 入口2: 西瓜卡通搜索请求失败 (403); 入口3: 西瓜卡通搜索请求失败 (TypeError:ECONNRESET)',
    );
    jest.advanceTimersByTime(10000);
    await assertion;
    await expect(pending).rejects.not.toThrow(query);
    await expect(pending).rejects.not.toThrow('https://');
  });

  it('首入口失败后继续下一入口，明确零结果标记才返回空数组', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(createTextResponse('共 0 条 搜索结果'));
    await expect(searchFromXgcartoon(site, query)).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('不可解析页面带具体原因，保持首个成功 HTTP 响应终止回退', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createTextResponse(`<html>blocked ${query}</html>`),
    );
    const pending = searchFromXgcartoon(site, query);
    await expect(pending).rejects.toThrow('西瓜卡通搜索页无法解析');
    await expect(pending).rejects.not.toThrow(query);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('回退后页面无法解析时，保留之前入口的失败原因', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: false, status: 503, body: null })
      .mockResolvedValueOnce(createTextResponse('<html>blocked</html>'));
    await expect(searchFromXgcartoon(site, query)).rejects.toThrow(
      '入口1: 西瓜卡通搜索请求失败 (503); 入口2: 西瓜卡通搜索页无法解析',
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    '父级取消返回空数组，预先取消=%s',
    async (alreadyAborted) => {
      const controller = new AbortController();
      (global.fetch as jest.Mock).mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(init.signal?.reason),
            );
          }),
      );
      if (alreadyAborted) controller.abort();
      const pending = searchFromXgcartoon(site, query, controller.signal);
      controller.abort();
      await expect(pending).resolves.toEqual([]);
      expect(global.fetch).toHaveBeenCalledTimes(alreadyAborted ? 0 : 1);
    },
  );

  it('ResourceLimitError 原样抛出并停止入口回退', async () => {
    const error = new ResourceLimitError();
    (global.fetch as jest.Mock).mockRejectedValue(error);
    await expect(searchFromXgcartoon(site, query)).rejects.toBe(error);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('播放页全部入口失败时保留逐入口阶段与原因', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: false, status: 503, body: null })
      .mockResolvedValueOnce({ ok: false, status: 429, body: null })
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(
      resolveXgcartoonEpisodeUrlByPath(site, '/video/test/c1.html'),
    ).rejects.toThrow(
      '入口1: 西瓜播放页请求失败 (503); 入口2: 西瓜播放页请求失败 (429); 入口3: 西瓜播放页请求失败 (TypeError)',
    );
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('非搜索详情全部入口失败仍抛原有详情错误', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(
      new TypeError('fetch failed'),
    );
    await expect(getDetailFromXgcartoon(site, 'test')).rejects.toThrow(
      '详情页请求失败',
    );
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });
});

describe('西瓜逐集解析预算与取消', () => {
  const site = createXgcartoonSite();
  const playPath = '/video/test/c1.html';
  const iframe = '<iframe id="xgct_player_iframe"></iframe>';
  const realSetImmediate = jest.requireActual('node:timers').setImmediate;

  // 预算测试只需正文，避开 Response 实现自身的后台计时器。
  function createPlayResponse(): Response {
    return {
      ok: true,
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new TextEncoder().encode(iframe).buffer,
    } as Response;
  }

  async function advanceTime(ms: number) {
    jest.advanceTimersByTime(ms);
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }

  function waitForAbort(_url: string, init: RequestInit): Promise<Response> {
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener(
        'abort',
        () => reject(init.signal?.reason),
        {
          once: true,
        },
      );
    });
  }

  beforeEach(() => {
    global.fetch = jest.fn();
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it.each(['搜索', '详情'])(
    '%s多入口共用十五秒，每步最多十秒',
    async (mode) => {
      (global.fetch as jest.Mock).mockImplementation(waitForAbort);
      const assertion = expect(
        mode === '搜索'
          ? searchFromXgcartoon(site, 'test')
          : getDetailFromXgcartoon(site, 'test'),
      ).rejects.toThrow();
      await advanceTime(10_000);
      expect(global.fetch).toHaveBeenCalledTimes(2);
      await advanceTime(5_000);
      await assertion;
      expect(global.fetch).toHaveBeenCalledTimes(2);
    },
  );

  it('全部域名挂起时总预算在 20 秒中止播放页回退和后续取址', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(waitForAbort);
    const assertion = expect(
      resolveXgcartoonEpisodeUrlByPath(site, playPath),
    ).rejects.toThrow('西瓜播放页请求失败 (总预算超时，20 秒)');

    await advanceTime(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advanceTime(10_000);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([, init]) => init.signal.aborted)).toBe(
      true,
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('回退播放页与访客取址共享总预算，取址只使用剩余时间', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock
      .mockImplementationOnce(waitForAbort)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(createPlayResponse()), 9_000),
          ),
      )
      .mockImplementationOnce(waitForAbort);
    const assertion = expect(
      resolveXgcartoonEpisodeUrlByPath(site, playPath),
    ).rejects.toThrow('西瓜取址请求失败 (总预算超时，20 秒)');

    await advanceTime(10_000);
    await advanceTime(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2][0])).toContain(
      '/user/amp/content_pframe_url',
    );
    expect(fetchMock.mock.calls[2][1].signal.aborted).toBe(false);
    await advanceTime(1_000);
    await assertion;
    expect(fetchMock.mock.calls[2][1].signal.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('总预算未耗尽时仍保留取址请求的单步 10 秒超时', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(createPlayResponse())
      .mockImplementationOnce(waitForAbort);
    const assertion = expect(
      resolveXgcartoonEpisodeUrlByPath(site, playPath),
    ).rejects.toThrow('西瓜取址请求超时');
    await advanceTime(0);
    await advanceTime(10_000);
    await assertion;
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['预先取消', '播放页', '取址'])(
    '%s 时调用方取消原样传播并停止后续请求',
    async (stage) => {
      const controller = new AbortController();
      const reason = new Error('caller cancelled');
      const fetchMock = global.fetch as jest.Mock;
      if (stage === '预先取消') controller.abort(reason);
      if (stage === '取址')
        fetchMock.mockResolvedValueOnce(createPlayResponse());
      fetchMock.mockImplementation(waitForAbort);
      const assertion = expect(
        resolveXgcartoonEpisodeUrlByPath(site, playPath, controller.signal),
      ).rejects.toBe(reason);
      await advanceTime(0);
      controller.abort(reason);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(
        stage === '预先取消' ? 0 : stage === '播放页' ? 1 : 2,
      );
      if (stage !== '预先取消') {
        const activeRequest =
          fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
        expect(activeRequest[1].signal.aborted).toBe(true);
      }
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it.each(['播放页', '取址'])('%s 的资源限额错误原样传播', async (stage) => {
    const error = new ResourceLimitError();
    const fetchMock = global.fetch as jest.Mock;
    if (stage === '取址') fetchMock.mockResolvedValueOnce(createPlayResponse());
    fetchMock.mockRejectedValue(error);
    await expect(resolveXgcartoonEpisodeUrlByPath(site, playPath)).rejects.toBe(
      error,
    );
    expect(fetchMock).toHaveBeenCalledTimes(stage === '播放页' ? 1 : 2);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('downstream xgcartoon source', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('详情只抓详情页并按结构返回懒地址与分组计数', async () => {
    const detailHtml = `
      <html>
        <div class="detail-sider">
          <amp-img src="https://static-a.xgcartoon.com/cover/test-cartoon.jpg?w=230&amp;h=280"></amp-img>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=c1" class="btn btn-base"><span>播放</span></a>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=latest"><span>27</span></a>
        </div>
        <div class="detail-right__title"><h1>测试动漫</h1></div>
        <div class="tag tag-secondary">动作</div>
        <div class="detail-right__desc mt42"><p>测试简介</p></div>
        <div class="detail-right__volumes">
          <div class="col-12 volume-title">第1季【全2集】</div>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=c1" title="第01集" class="goto-chapter chapter-box text-truncate"><span>第01集</span></a>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=c2" title="第02集" class="goto-chapter chapter-box text-truncate"><span>第02集</span></a>
          <div class="col-12 volume-title">第2季【全1集】</div>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=c3" title="第01集" class="goto-chapter chapter-box text-truncate"><span>第01集</span></a>
        </div>
      </html>
    `;

    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://www.xgcartoon.com/detail/test-cartoon') {
        return createTextResponse(detailHtml);
      }
      return createTextResponse('', false);
    });

    const detail = await getDetailFromApi(
      createXgcartoonSite(),
      'test-cartoon',
    );
    const urls = fetchMock.mock.calls.map(([input]) => String(input));

    expect(urls).toEqual(['https://www.xgcartoon.com/detail/test-cartoon']);
    expect(detail).toEqual(
      expect.objectContaining({
        id: 'test-cartoon',
        title: '测试动漫',
        poster:
          'https://static-a.xgcartoon.com/cover/test-cartoon.jpg?w=230&h=280',
        episodes: [
          'icetv-lazy://xgcartoon/video/test-cartoon/c1.html',
          'icetv-lazy://xgcartoon/video/test-cartoon/c2.html',
          'icetv-lazy://xgcartoon/video/test-cartoon/c3.html',
        ],
        episodes_titles: ['第01集', '第02集', '第01集'],
        episode_group_kind: 'seasons',
        episode_groups: [
          { label: '第1季【全2集】', count: 2 },
          { label: '第2季【全1集】', count: 1 },
        ],
        class: '动作',
        desc: '测试简介',
      }),
    );
    expect(detail.related_sources).toBeUndefined();
  });

  it('resolveXgcartoonEpisodeUrlByPath 解析播放页并拼出 CDN 地址', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/video\/test-cartoon\/c1\.html$/.test(url)) {
        return createTextResponse(
          '<iframe src="https://pframe.xgcartoon.com/player.htm?vid=11111111-1111-4111-8111-111111111111&amp;autoplay=false"></iframe>',
        );
      }
      return createTextResponse('', false);
    });

    await expect(
      resolveXgcartoonEpisodeUrlByPath(
        createXgcartoonSite(),
        '/video/test-cartoon/c1.html',
      ),
    ).resolves.toBe(
      'https://xgct-video.bzcdn.net/11111111-1111-4111-8111-111111111111/playlist.m3u8',
    );
  });

  it('新版无 src 播放器通过访客接口获取视频 ID', async () => {
    const playPath = '/video/haizeiwangriyu-weitianrongyilang/QMqftG5xrN.html';
    const finalUrl = `https://cn1.xgcartoon.com${playPath}`;
    const playResponse = createTextResponse(`
      <div id="video_content" style="position: relative; padding-top: 56.25%;" data-v-36e9140a>
        <iframe id="xgct_player_iframe" loading="lazy" allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture;" allowfullscreen="allowfullscreen" data-v-36e9140a></iframe>
      </div>
      <input type="hidden" id="chapter_id" value="QMqftG5xrN" data-v-36e9140a>
      <script src="/xgct/js/chapter.min.js?v=2026091501"></script>
    `);
    Object.defineProperty(playResponse, 'url', { value: finalUrl });
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValueOnce(playResponse).mockResolvedValueOnce(
      createTextResponse(
        JSON.stringify({
          data: 'https://pframe.xgcartoon.com/pframe/player.htm?vid=ffc8786e-5da3-46a9-8014-d640a75265b0&reportUrl=https://stats.xgcartoon.com/api/xgcts/video_playback_report&heatmapUrl=https://stats.xgcartoon.com/api/xgcts/video_heatmap',
          result: true,
        }),
      ),
    );

    await expect(
      resolveXgcartoonEpisodeUrlByPath(createXgcartoonSite(), playPath),
    ).resolves.toBe(
      'https://xgct-video.bzcdn.net/ffc8786e-5da3-46a9-8014-d640a75265b0/playlist.m3u8',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://cn1.xgcartoon.com/user/amp/content_pframe_url?chapter_id=QMqftG5xrN&level=low&expires=3600',
      expect.objectContaining({
        headers: expect.objectContaining({ Referer: finalUrl }),
      }),
    );
  });

  it.each([
    ['<html>request blocked</html>', '西瓜取址请求失败 (SyntaxError)'],
    ['null', '西瓜取址解析失败：result 或 data 无效'],
    ['{}', '西瓜取址解析失败：result 或 data 无效'],
    [
      '{"result":false,"data":"ignored"}',
      '西瓜取址解析失败：result 或 data 无效',
    ],
    ['{"result":true,"data":null}', '西瓜取址解析失败：result 或 data 无效'],
    [
      '{"result":true,"data":{"url":"unexpected"}}',
      '西瓜取址解析失败：result 或 data 无效',
    ],
    ['{"result":true,"data":""}', '西瓜取址解析失败：缺少有效视频 ID'],
    [
      '{"result":true,"data":"https://pframe.xgcartoon.com/player.htm?vid=invalid"}',
      '西瓜取址解析失败：缺少有效视频 ID',
    ],
  ])('访客接口返回无效内容时解析失败：%s', async (payload, message) => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock
      .mockResolvedValueOnce(
        createTextResponse('<iframe id="xgct_player_iframe"></iframe>'),
      )
      .mockResolvedValueOnce(createTextResponse(payload));

    await expect(
      resolveXgcartoonEpisodeUrlByPath(
        createXgcartoonSite(),
        '/video/test-cartoon/c1.html',
      ),
    ).rejects.toThrow(message);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('访客接口 HTTP 失败时取消响应体并保留状态码', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const fetchMock = global.fetch as jest.Mock;
    fetchMock
      .mockResolvedValueOnce(
        createTextResponse('<iframe id="xgct_player_iframe"></iframe>'),
      )
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        body: { cancel },
      });

    await expect(
      resolveXgcartoonEpisodeUrlByPath(
        createXgcartoonSite(),
        '/video/test-cartoon/c1.html',
      ),
    ).rejects.toThrow('西瓜取址请求失败 (500)');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('非播放页面不请求访客接口', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValueOnce(
      createTextResponse('<html>request blocked</html>'),
    );

    await expect(
      resolveXgcartoonEpisodeUrlByPath(
        createXgcartoonSite(),
        '/video/test-cartoon/c1.html',
      ),
    ).rejects.toThrow('西瓜播放页解析失败：缺少视频 ID 或 xgct_player_iframe');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('携带旧版 __xg_ 后缀ID时仍返回合并后的完整剧集', async () => {
    const detailHtml = `
      <html>
        <div class="detail-right__title"><h1>测试动漫</h1></div>
        <div class="detail-right__volumes">
          <div class="col-12 volume-title">第1季【全1集】</div>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=c1" title="第01集" class="goto-chapter chapter-box text-truncate"><span>第01集</span></a>
          <div class="col-12 volume-title">第2季【全1集】</div>
          <a href="/user/page_direct?cartoon_id=test-cartoon&amp;chapter_id=c2" title="第01集" class="goto-chapter chapter-box text-truncate"><span>第01集</span></a>
        </div>
      </html>
    `;
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://www.xgcartoon.com/detail/test-cartoon') {
        return createTextResponse(detailHtml);
      }
      return createTextResponse('', false);
    });

    const detail = await getDetailFromApi(
      createXgcartoonSite(),
      'test-cartoon__xg_2',
    );

    expect(detail.id).toBe('test-cartoon');
    expect(detail.episodes).toEqual([
      'icetv-lazy://xgcartoon/video/test-cartoon/c1.html',
      'icetv-lazy://xgcartoon/video/test-cartoon/c2.html',
    ]);
  });

  it('搜索会过滤标题无关结果', async () => {
    const searchHtml = `
      <a href="/detail/busan-1" target="_blank" class="topic-list-item">
        <amp-img src="/cover/busan.jpg"></amp-img>
        <div class="topic-list-item--author">作者 [韩国]</div>
        <div class="h3 mb12">釜山行【韩语】</div>
      </a>
      <a href="/detail/seoul-station" target="_blank" class="topic-list-item">
        <amp-img src="/cover/seoul.jpg"></amp-img>
        <div class="topic-list-item--author">作者 [韩国]</div>
        <div class="h3 mb12">首尔站（釜山行前传）【韩语】</div>
      </a>
      <a href="/detail/unrelated" target="_blank" class="topic-list-item">
        <amp-img src="/cover/unrelated.jpg"></amp-img>
        <div class="topic-list-item--author">作者 [日本]</div>
        <div class="h3 mb12">完全无关的动画</div>
      </a>
    `;
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue(createTextResponse(searchHtml));

    const results = await searchFirstPageFromApi(
      createXgcartoonSite(),
      '《釜山行》',
    );

    expect(results.map((item) => item.title)).toEqual([
      '釜山行【韩语】',
      '首尔站（釜山行前传）【韩语】',
    ]);
  });

  it('搜索无标题命中时返回空结果', async () => {
    const searchHtml = `
      <a href="/detail/fog-hill" target="_blank" class="topic-list-item">
        <amp-img src="/cover/fog.jpg"></amp-img>
        <div class="topic-list-item--author">作者 [国漫]</div>
        <div class="h3 mb12">雾山五行【国语】</div>
      </a>
      <a href="/detail/unrelated" target="_blank" class="topic-list-item">
        <amp-img src="/cover/unrelated.jpg"></amp-img>
        <div class="topic-list-item--author">作者 [日本]</div>
        <div class="h3 mb12">完全无关的动画</div>
      </a>
    `;
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue(createTextResponse(searchHtml));

    const results = await searchFirstPageFromApi(
      createXgcartoonSite(),
      '釜山行',
    );

    expect(results).toEqual([]);
  });
});
