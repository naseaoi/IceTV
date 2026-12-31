import {
  buildPartyPath,
  extractPartyCode,
  parsePartyCode,
  writePartyParam,
} from './party-link';

it('手输的房间码归一后可识别', () => {
  expect(parsePartyCode('K7M2P9QX')).toBe('K7M2P9QX');
  expect(parsePartyCode(' k7m2-p9qx ')).toBe('K7M2P9QX');
  expect(parsePartyCode('oIl2P9QX')).toBe('0112P9QX');
  expect(buildPartyPath('K7M2P9QX')).toBe('/party/K7M2P9QX');
});

it.each([
  null,
  '',
  'K7M2P9Q',
  'K7M2P9QXX',
  'K7M2P9Q!',
  'room.code',
  'https://example.com/party/K7M2P9QX',
])('parsePartyCode 拒绝无效房间码 %s', (value) =>
  expect(parsePartyCode(value)).toBeNull(),
);

it.each([
  ['K7M2P9QX', 'K7M2P9QX'],
  [' k7m2-p9qx ', 'K7M2P9QX'],
  ['/party/K7M2P9QX', 'K7M2P9QX'],
  ['https://example.com/party/k7m2p9qx/', 'K7M2P9QX'],
  ['https://example.com/party/K7M2P9QX密码：1234', 'K7M2P9QX'],
  ['https://example.com/party/K7M2P9QX 密码:abcd', 'K7M2P9QX'],
  ['https://example.com/party/K7M2P9QX\n密码：1234', 'K7M2P9QX'],
  ['https://example.com/play/giri/25524?party=k7m2p9qx', 'K7M2P9QX'],
  [
    'https://example.com/play/giri/25524?tab=x&party=K7M2P9QX&foo=1',
    'K7M2P9QX',
  ],
  ['/play/giri/25524?party=K7M2P9QX密码：1234', 'K7M2P9QX'],
])('extractPartyCode 从 %s 提取 %s', (input, expected) => {
  expect(extractPartyCode(input)).toBe(expected);
});

it.each([
  null,
  '',
  'https://example.com/party/K7M2P9Q',
  'https://example.com/party/K7M2P9QXX',
  'https://example.com/party/K7M2P9QX/extra',
  'https://example.com/play/giri/25524?other=K7M2P9QX',
  'https://example.com/play/giri/25524?myparty=K7M2P9QX',
  'https://example.com/play/giri/25524?party=K7M2P9QXX',
])('extractPartyCode 拒绝无效链接 %s', (input) => {
  expect(extractPartyCode(input)).toBeNull();
});

it('写入与清除只影响房间参数', () => {
  window.history.replaceState(null, '', '/play/a/1?tab=x');
  writePartyParam('K7M2P9QX');
  expect(window.location.search).toBe('?tab=x&party=K7M2P9QX');
  writePartyParam(null);
  expect(window.location.search).toBe('?tab=x');
});
