/** @jest-environment node */

import type { NextRequest, NextResponse } from 'next/server';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';

import { generateSignature } from '../auth.server';
import {
  appendProxySignature,
  resolveProxyAuthorization,
  verifyProxySignature,
} from '../proxy-auth';

const AUTH_SECRET = 'auth-secret-with-at-least-32-chars';
const mockRequireActiveUser = jest.fn();
const mockGetConfigForRead = jest.fn();

installCryptoPolyfill();
installWebPolyfills();

jest.mock('@/lib/config', () => ({
  getConfigForRead: () => mockGetConfigForRead(),
}));

jest.mock('../env.server', () => ({
  getOwnerPassword: () => 'owner-secret',
}));

jest.mock('@/lib/api-auth', () => ({
  isGuardFailure: (result: object) => 'response' in result,
  requireActiveUser: (...args: unknown[]) => mockRequireActiveUser(...args),
}));

describe('proxy auth signatures', () => {
  const originalAuthSecret = process.env.AUTH_SECRET;

  beforeEach(() => {
    process.env.AUTH_SECRET = AUTH_SECRET;
    mockRequireActiveUser.mockReset();
  });

  afterEach(() => {
    if (originalAuthSecret === undefined) {
      delete process.env.AUTH_SECRET;
    } else {
      process.env.AUTH_SECRET = originalAuthSecret;
    }
  });

  it.each(['m3u8', 'key', 'segment'] as const)(
    'adult source %s is blocked even with an existing signature',
    async (purpose) => {
      const target = 'https://example.com/video';
      const params = new URLSearchParams({
        url: target,
        'icetv-source': 'adult',
      });
      await appendProxySignature(params, purpose, target);
      const request = {
        url: `http://localhost/api/proxy/${purpose}?${params}`,
      } as NextRequest;
      for (const allowed of [false, true]) {
        mockGetConfigForRead.mockResolvedValue({
          SourceConfig: [{ key: 'adult', nsfw: true }],
          SiteConfig: { DisableYellowFilter: allowed },
        });
        const result = await resolveProxyAuthorization(
          request,
          purpose,
          target,
        );
        expect(result.authorized).toBe(allowed);
        if (!result.authorized) expect(result.response.status).toBe(403);
      }
    },
  );

  it.each(['m3u8', 'segment'] as const)(
    'reuses authenticated %s users while preserving source policy and sticky identity',
    async (purpose) => {
      const auth = {
        username: 'viewer',
        role: 'user' as const,
        isOwner: false,
      };
      const target = 'https://example.com/media';
      const request = {
        url: `http://localhost/api/proxy/${purpose}?url=${target}&icetv-source=adult`,
      } as NextRequest;
      for (const allowed of [false, true]) {
        mockGetConfigForRead.mockResolvedValue({
          SourceConfig: [{ key: 'adult', nsfw: true }],
          SiteConfig: { DisableYellowFilter: allowed },
        });
        mockRequireActiveUser.mockResolvedValue(auth);
        const ordinary = await resolveProxyAuthorization(
          request,
          purpose,
          target,
        );
        mockRequireActiveUser.mockClear();
        const reused = await resolveProxyAuthorization(
          request,
          purpose,
          target,
          auth,
        );
        expect(reused.authorized).toBe(ordinary.authorized);
        if (ordinary.authorized) expect(reused).toEqual(ordinary);
        else if (!reused.authorized) expect(reused.response.status).toBe(403);
        expect(mockRequireActiveUser).not.toHaveBeenCalled();
      }
      const params = new URLSearchParams({ url: target });
      await appendProxySignature(params, purpose, target, 'a'.repeat(64));
      const signed = {
        url: `http://localhost/api/proxy/${purpose}?${params}`,
      } as NextRequest;
      expect(
        await resolveProxyAuthorization(signed, purpose, target, auth),
      ).toEqual(await resolveProxyAuthorization(signed, purpose, target));
    },
  );

  it('accepts a valid signature for the same purpose and target', async () => {
    const targetUrl = 'https://example.com/live/segment.ts';
    const params = new URLSearchParams({ url: targetUrl });

    await appendProxySignature(params, 'segment', targetUrl);

    await expect(
      verifyProxySignature(params, 'segment', targetUrl),
    ).resolves.toBe(true);
  });

  it('rejects purpose mismatch and expired signatures', async () => {
    const targetUrl = 'https://example.com/live/key.bin';
    const params = new URLSearchParams({ url: targetUrl });

    await appendProxySignature(params, 'key', targetUrl);

    await expect(
      verifyProxySignature(params, 'segment', targetUrl),
    ).resolves.toBe(false);

    params.set('icetv-expires', String(Date.now() - 1));
    await expect(verifyProxySignature(params, 'key', targetUrl)).resolves.toBe(
      false,
    );
  });

  it('rejects signatures created with the owner password', async () => {
    const targetUrl = 'https://example.com/live/segment.ts';
    const expiresAt = Date.now() + 60_000;
    const signature = await generateSignature(
      JSON.stringify(['segment', targetUrl, expiresAt]),
      'owner-secret',
    );
    const params = new URLSearchParams({
      url: targetUrl,
      'icetv-expires': String(expiresAt),
      'icetv-signature': signature,
    });

    await expect(
      verifyProxySignature(params, 'segment', targetUrl),
    ).resolves.toBe(false);
  });

  it('签名请求不再重复校验会话', async () => {
    const targetUrl = 'https://example.com/poster.jpg';
    const params = new URLSearchParams({ url: targetUrl });
    await appendProxySignature(params, 'image', targetUrl);
    const request = {
      url: `http://localhost/api/image-proxy?${params.toString()}`,
    } as NextRequest;

    await expect(
      resolveProxyAuthorization(request, 'image', targetUrl),
    ).resolves.toEqual({ authorized: true, via: 'signature' });
    expect(mockRequireActiveUser).not.toHaveBeenCalled();
  });

  it('未签名请求仍需完整会话校验并复用用户名', async () => {
    const targetUrl = 'https://example.com/poster.jpg';
    const request = {
      url: `http://localhost/api/image-proxy?url=${encodeURIComponent(targetUrl)}`,
    } as NextRequest;
    mockRequireActiveUser.mockResolvedValue({
      username: 'demo-user',
      isOwner: false,
      role: 'user',
    });

    await expect(
      resolveProxyAuthorization(request, 'image', targetUrl),
    ).resolves.toEqual({
      authorized: true,
      via: 'session',
      username: 'demo-user',
    });
    expect(mockRequireActiveUser).toHaveBeenCalledWith(request, {
      unauthorizedMessage: 'Unauthorized',
      includeUserStateCode: false,
    });
  });

  it('derives a stable opaque sticky key and carries it without a session lookup', async () => {
    mockRequireActiveUser.mockResolvedValue({ username: 'viewer' });
    const target = 'https://example.com/master.m3u8';
    const request = {
      url: `http://localhost/api/proxy/m3u8?url=${target}&icetv-sticky=untrusted`,
    } as NextRequest;
    const top = await resolveProxyAuthorization(request, 'm3u8', target);
    expect(top).toMatchObject({
      authorized: true,
      via: 'session',
      proxyPoolStickyKey: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    if (!top.authorized) throw new Error('Expected authorization');
    expect(await resolveProxyAuthorization(request, 'm3u8', target)).toEqual(
      top,
    );
    mockRequireActiveUser.mockResolvedValue({ username: 'other-viewer' });
    const other = await resolveProxyAuthorization(request, 'm3u8', target);
    expect(other).not.toEqual(top);
    const params = new URLSearchParams({ url: target });
    await appendProxySignature(params, 'm3u8', target, top.proxyPoolStickyKey);
    mockRequireActiveUser.mockClear();
    await expect(
      resolveProxyAuthorization(
        { url: `http://localhost/api/proxy/m3u8?${params}` } as NextRequest,
        'm3u8',
        target,
      ),
    ).resolves.toEqual({
      authorized: true,
      via: 'signature',
      proxyPoolStickyKey: top.proxyPoolStickyKey,
    });
    expect(mockRequireActiveUser).not.toHaveBeenCalled();
  });

  it.each(['replace', 'remove', 'inject'])(
    'rejects %s of the signed sticky context',
    async (change) => {
      const target = 'https://example.com/segment.ts';
      const params = new URLSearchParams();
      await appendProxySignature(
        params,
        'segment',
        target,
        change === 'inject' ? undefined : 'a'.repeat(64),
      );
      if (change === 'remove') params.delete('icetv-sticky');
      else params.set('icetv-sticky', 'b'.repeat(64));
      await expect(
        verifyProxySignature(params, 'segment', target),
      ).resolves.toBe(false);
      mockRequireActiveUser.mockResolvedValue({ response: { status: 401 } });
      await expect(
        resolveProxyAuthorization(
          {
            url: `http://localhost/api/proxy/segment?${params}`,
          } as NextRequest,
          'segment',
          target,
        ),
      ).resolves.toMatchObject({ authorized: false });
    },
  );

  it('未签名且无有效会话时保持拒绝访问', async () => {
    const targetUrl = 'https://example.com/poster.jpg';
    const response = { status: 401 } as NextResponse;
    const request = {
      url: `http://localhost/api/image-proxy?url=${encodeURIComponent(targetUrl)}`,
    } as NextRequest;
    mockRequireActiveUser.mockResolvedValue({ response });

    const result = await resolveProxyAuthorization(request, 'image', targetUrl);

    expect(result.authorized).toBe(false);
    if (!result.authorized) {
      expect(result.response).toBe(response);
    }
  });
});
