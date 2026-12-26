import { buildPartyPath, parsePartyCode, writePartyParam } from './party-link';

it('手输的房间码归一后可识别', () => {
  expect(parsePartyCode('K7M2P9QX')).toBe('K7M2P9QX');
  expect(parsePartyCode(' k7m2-p9qx ')).toBe('K7M2P9QX');
  expect(parsePartyCode('oIl2P9QX')).toBe('0112P9QX');
  expect(buildPartyPath('K7M2P9QX')).toBe('/party/K7M2P9QX');
});

it.each([null, '', 'K7M2P9Q', 'K7M2P9QXX', 'K7M2P9Q!', 'room.code'])(
  '拒绝无效房间码 %s',
  (value) => expect(parsePartyCode(value)).toBeNull(),
);

it('写入与清除只影响房间参数', () => {
  window.history.replaceState(null, '', '/play/a/1?tab=x');
  writePartyParam('K7M2P9QX');
  expect(window.location.search).toBe('?tab=x&party=K7M2P9QX');
  writePartyParam(null);
  expect(window.location.search).toBe('?tab=x');
});
