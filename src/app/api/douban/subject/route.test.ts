import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { requireActiveUser } from '@/lib/api-auth';
import { fetchDoubanData } from '@/lib/douban';
import {
  recordServerProxyFailure,
  requireServerProxyQuota,
} from '@/lib/server-proxy-guard';

installWebPolyfills();

jest.mock('@/lib/config', () => ({
  getCacheTime: jest.fn().mockResolvedValue(300),
}));

jest.mock('@/lib/douban', () => ({
  fetchDoubanData: jest.fn(),
}));

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest
    .fn()
    .mockResolvedValue({ username: 'demo', isOwner: false, role: 'user' }),
  isGuardFailure: (result: object) => 'response' in result,
}));

jest.mock('@/lib/server-proxy-guard', () => ({
  requireServerProxyQuota: jest.fn().mockResolvedValue(null),
  recordServerProxyFailure: jest.fn(),
}));

const { GET } = require('./route') as typeof import('./route');

function request(id: string): NextRequest {
  return new Request(
    `http://localhost/api/douban/subject?id=${encodeURIComponent(id)}`,
  ) as unknown as NextRequest;
}

const emptySubject = {
  rate: null,
  directors: [],
  actors: [],
  duration: '',
  region: '',
  types: [],
  episodesCount: null,
  shortComment: null,
};

describe('douban subject route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(['../1', '', '1234567890123'])(
    'rejects invalid id %p without requesting douban',
    async (id) => {
      const response = await GET(request(id));
      expect(response.status).toBe(400);
      expect(fetchDoubanData).not.toHaveBeenCalled();
      expect(requireServerProxyQuota).not.toHaveBeenCalled();
    },
  );

  it('returns the parsed subject and serves repeats from cache without consuming quota', async () => {
    (fetchDoubanData as jest.Mock).mockResolvedValue({
      subject: {
        rate: '9.4',
        directors: [' 导演 '],
        actors: ['主演'],
        duration: '45分钟',
        region: '中国大陆',
        types: ['剧情'],
        episodes_count: '40',
        short_comment: { content: '短评', author: '作者' },
      },
    });
    const subject = {
      rate: 9.4,
      directors: ['导演'],
      actors: ['主演'],
      duration: '45分钟',
      region: '中国大陆',
      types: ['剧情'],
      episodesCount: 40,
      shortComment: { content: '短评', author: '作者' },
    };

    const first = await GET(request('23748525'));
    expect(first.headers.get('Cache-Control')).toBe('private, max-age=300');
    expect(first.headers.has('CDN-Cache-Control')).toBe(false);
    expect(first.headers.has('Vercel-CDN-Cache-Control')).toBe(false);
    expect(first.headers.has('Netlify-Vary')).toBe(false);
    await expect(first.json()).resolves.toEqual({ subject });

    const second = await GET(request('23748525'));
    await expect(second.json()).resolves.toEqual({ subject });
    expect(fetchDoubanData).toHaveBeenCalledTimes(1);
    expect(fetchDoubanData).toHaveBeenCalledWith(
      'https://movie.douban.com/j/subject_abstract?subject_id=23748525',
      { cache: 'no-store' },
    );
    expect(requireServerProxyQuota).toHaveBeenCalledTimes(1);
    expect(requireServerProxyQuota).toHaveBeenCalledWith(
      'douban-data',
      expect.anything(),
      'demo',
    );
  });

  it('keeps subject metadata when the rating is absent', async () => {
    (fetchDoubanData as jest.Mock).mockResolvedValue({
      subject: { rate: '', directors: ['导演'] },
    });
    const response = await GET(request('1001'));
    await expect(response.json()).resolves.toEqual({
      subject: { ...emptySubject, directors: ['导演'] },
    });
  });

  it('caches a missing subject as null', async () => {
    (fetchDoubanData as jest.Mock).mockResolvedValue({ r: 'error' });
    const first = await GET(request('1002'));
    await expect(first.json()).resolves.toEqual({ subject: null });
    const second = await GET(request('1002'));
    await expect(second.json()).resolves.toEqual({ subject: null });
    expect(fetchDoubanData).toHaveBeenCalledTimes(1);
    expect(requireServerProxyQuota).toHaveBeenCalledTimes(1);
  });

  it('requires authentication even for a cached subject', async () => {
    (fetchDoubanData as jest.Mock).mockResolvedValue({ subject: {} });
    await GET(request('1003'));
    const unauthorized = new Response(null, { status: 401 });
    (requireActiveUser as jest.Mock).mockResolvedValueOnce({
      response: unauthorized,
    });
    expect(await GET(request('1003'))).toBe(unauthorized);
    expect(fetchDoubanData).toHaveBeenCalledTimes(1);
  });

  it('returns quota failures without requesting douban', async () => {
    const limited = new Response(null, { status: 429 });
    (requireServerProxyQuota as jest.Mock).mockResolvedValueOnce(limited);
    expect(await GET(request('1004'))).toBe(limited);
    expect(fetchDoubanData).not.toHaveBeenCalled();
  });

  it('records upstream failures and returns a safe error message', async () => {
    const error = new Error('private upstream context');
    (fetchDoubanData as jest.Mock).mockRejectedValueOnce(error);
    const response = await GET(request('1005'));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: '获取豆瓣信息失败',
    });
    expect(recordServerProxyFailure).toHaveBeenCalledWith('douban-data', error);
  });
});
