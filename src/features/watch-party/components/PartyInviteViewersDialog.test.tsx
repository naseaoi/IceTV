import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { PartyInviteViewersDialog } from '@/features/watch-party/components/PartyInviteViewersDialog';
import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import type { PartySession } from '@/features/watch-party/lib/party-session';

function renderDialog(ui: ReactNode) {
  const session = {
    send: jest.fn().mockResolvedValue({ serverNow: Date.now() }),
  } as unknown as PartySession;
  return render(
    <PartyContext.Provider
      value={{
        session,
        progressGuard: new PartyProgressGuard(),
        detachedRef: { current: null },
        pageTargetRef: { current: null },
        remount: jest.fn(),
        chatDraftRef: { current: { roomId: '', text: '' } },
      }}
    >
      {ui}
    </PartyContext.Provider>,
  );
}

it('房内邀请文案不承诺对方会收到，新建时保留将创建观影室说明', () => {
  const { rerender } = renderDialog(
    <PartyInviteViewersDialog
      target='room'
      onCreate={jest.fn().mockResolvedValue(true)}
      onClose={jest.fn()}
    />,
  );
  expect(
    screen.getByText(
      '向正在看这部作品的人发出邀请，对方会看到你的昵称和播放进度。',
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/会收到邀请/)).toBeNull();

  rerender(
    <PartyContext.Provider
      value={{
        session: {
          send: jest.fn().mockResolvedValue({ serverNow: Date.now() }),
        } as unknown as PartySession,
        progressGuard: new PartyProgressGuard(),
        detachedRef: { current: null },
        pageTargetRef: { current: null },
        remount: jest.fn(),
        chatDraftRef: { current: { roomId: '', text: '' } },
      }}
    >
      <PartyInviteViewersDialog
        target='new'
        onCreate={jest.fn().mockResolvedValue(true)}
        onClose={jest.fn()}
      />
    </PartyContext.Provider>,
  );
  expect(screen.getByText(/将创建观影室/)).toBeInTheDocument();
  expect(screen.queryByText(/会收到邀请/)).toBeNull();
});
