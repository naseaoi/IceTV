import {
  buildPartyInviteUrl,
  parsePartyParam,
  writePartyParam,
} from './party-link';

const invite = { roomId: 'room_1', inviteCode: 'code-2' };

it('邀请链接可还原出房间与邀请码', () => {
  const url = new URL(
    buildPartyInviteUrl('https://tv.test', { source: 'a', id: '1' }, invite),
  );
  expect(url.pathname).toBe('/play/a/1');
  expect(parsePartyParam(url.searchParams.get('party'))).toEqual(invite);
});

it.each([null, '', 'room', 'room.', '.code', 'a.b.c', 'a/b.c'])(
  '拒绝无效参数 %s',
  (value) => expect(parsePartyParam(value)).toBeNull(),
);

it('写入与清除只影响房间参数', () => {
  window.history.replaceState(null, '', '/play/a/1?tab=x');
  writePartyParam(invite);
  expect(window.location.search).toBe('?tab=x&party=room_1.code-2');
  writePartyParam(null);
  expect(window.location.search).toBe('?tab=x');
});
