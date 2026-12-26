/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest.fn().mockResolvedValue({ username: 'reader' }),
  isGuardFailure: (value: { response?: unknown }) => Boolean(value.response),
}));
jest.mock('@/lib/messages.server', () => ({
  getAnnouncementHistory: jest.fn(),
  getUserMessagePage: jest.fn(),
  getUserMessageSummary: jest.fn(),
  readUserMessage: jest.fn(),
  readAllUserMessages: jest.fn(),
}));
installWebPolyfills();
const { GET, PATCH } = require('./route');
const messages = require('@/lib/messages.server');

function request(body?: unknown, query = '', skin?: string): NextRequest {
  return {
    url: `http://localhost/api/messages${query}`,
    cookies: {
      get: (name: string) =>
        name === 'season_skin' && skin ? { value: skin } : undefined,
    },
    json: async () => body,
  } as NextRequest;
}

it('returns a social-aware summary and merged page without caching', async () => {
  const summary = {
    unreadCount: 2,
    trackingUnreadCount: 1,
    followReviewUnreadCount: 1,
    revision: 'revision',
    announcement: null,
    latestTracking: null,
  };
  messages.getUserMessageSummary.mockResolvedValue(summary);
  const response = await GET(request(undefined, '?view=summary'));
  expect(await response.json()).toEqual(summary);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  messages.getUserMessagePage.mockResolvedValue({
    items: [],
    total: 0,
    nextCursor: null,
  });
  expect(
    await (await GET(request(undefined, '?cursor=cursor&limit=20'))).json(),
  ).toEqual({ items: [], total: 0, nextCursor: null });
  expect(messages.getUserMessagePage).toHaveBeenCalledWith(
    'reader',
    20,
    'cursor',
    'UTC',
    true,
  );
});

it('returns an actionable 400 for expired follow pagination', async () => {
  const { ReviewValidationError } = require('@/lib/video-reviews');
  messages.getUserMessagePage.mockRejectedValueOnce(
    new ReviewValidationError('消息分页已更新，请重新打开消息列表'),
  );
  const response = await GET(request(undefined, '?cursor=old'));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: '消息分页已更新，请重新打开消息列表',
  });
});

it('accepts followed-review identifiers and routes read-all', async () => {
  const messageId = `follow-review:${'a'.repeat(1200)}`;
  messages.readUserMessage.mockResolvedValue({
    message: { id: messageId, type: 'follow-review' },
  });
  expect((await PATCH(request({ action: 'read', messageId }))).status).toBe(
    200,
  );
  expect(messages.readUserMessage).toHaveBeenCalledWith(
    'reader',
    messageId,
    'UTC',
    true,
  );
  messages.readAllUserMessages.mockResolvedValue({ updatedRecords: {} });
  expect(await (await PATCH(request({ action: 'read-all' }))).json()).toEqual({
    updatedRecords: {},
  });
});

it('passes validated timezone through summary, page and mutations', async () => {
  await GET(request(undefined, '?view=summary&tz=Asia%2FShanghai'));
  expect(messages.getUserMessageSummary).toHaveBeenLastCalledWith(
    'reader',
    'Asia/Shanghai',
    true,
  );
  await GET(request(undefined, '?tz=Asia%2FShanghai'));
  expect(messages.getUserMessagePage).toHaveBeenLastCalledWith(
    'reader',
    expect.any(Number),
    null,
    'Asia/Shanghai',
    true,
  );
  await PATCH(
    request(
      { action: 'read', messageId: 'annual-report:2026' },
      '?tz=Asia%2FShanghai',
    ),
  );
  expect(messages.readUserMessage).toHaveBeenLastCalledWith(
    'reader',
    'annual-report:2026',
    'Asia/Shanghai',
    true,
  );
  await PATCH(request({ action: 'read-all' }, '?tz=Asia%2FShanghai'));
  expect(messages.readAllUserMessages).toHaveBeenLastCalledWith(
    'reader',
    'Asia/Shanghai',
    true,
  );
});

it('rejects invalid timezones with no-store responses', async () => {
  for (const response of [
    await GET(request(undefined, '?tz=invalid')),
    await PATCH(request({ action: 'read-all' }, '?tz=')),
  ]) {
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ error: '时区无效' });
  }
});

it('设备关闭皮肤时过滤列表、摘要和全部已读，仍允许确认单条已读', async () => {
  await GET(request(undefined, '?view=summary', 'off'));
  expect(messages.getUserMessageSummary).toHaveBeenLastCalledWith(
    'reader',
    'UTC',
    false,
  );
  await GET(request(undefined, '', 'off'));
  expect(messages.getUserMessagePage).toHaveBeenLastCalledWith(
    'reader',
    expect.any(Number),
    null,
    'UTC',
    false,
  );
  messages.readAllUserMessages.mockResolvedValue({ updatedRecords: {} });
  await PATCH(request({ action: 'read-all' }, '', 'off'));
  expect(messages.readAllUserMessages).toHaveBeenLastCalledWith(
    'reader',
    'UTC',
    false,
  );
  const messageId = 'season-skin:2027-01-30';
  messages.readUserMessage.mockResolvedValue({ message: { id: messageId } });
  expect(
    (await PATCH(request({ action: 'read', messageId }, '', 'off'))).status,
  ).toBe(200);
  expect(messages.readUserMessage).toHaveBeenLastCalledWith(
    'reader',
    messageId,
    'UTC',
    true,
  );
});
