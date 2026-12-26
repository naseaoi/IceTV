import { act, fireEvent, render, screen } from '@testing-library/react';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { useAuthSession } from '@/components/AuthProvider';
import { ProfileForm } from '@/components/user-menu/ProfilePanel';
import { getMyProfile, updateProfile } from '@/lib/profile.client';
import { showToast } from '@/lib/toast';

jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

jest.mock('@/components/AuthProvider', () => ({ useAuthSession: jest.fn() }));
jest.mock('@/lib/profile.client', () => ({
  getMyProfile: jest.fn(),
  updateProfile: jest.fn(),
}));
installCryptoPolyfill();
const refresh = jest.fn().mockResolvedValue(undefined);
const originalFetch = global.fetch;
const savedProfile = {
  profileId: 'profileAlice',
  nickname: '光影旅人',
  avatarSeed: null,
  libraryVisibility: 1 as const,
  bio: null,
  showcase: [],
  watchTimePublic: false,
  guestVisible: false,
};
function mockSession(nickname: string | null) {
  jest.mocked(useAuthSession).mockReturnValue({
    session: {
      status: 'authenticated',
      level: 1,
      username: 'private-login',
      role: 'user',
      profileId: 'profileAlice',
      nickname,
      avatarSeed: null,
    },
    refreshSession: refresh,
    isRefreshing: false,
  });
}
async function renderLoadedForm() {
  mockSession('光影旅人');
  jest.mocked(getMyProfile).mockResolvedValue(savedProfile);
  await act(async () => {
    render(<ProfileForm />);
  });
}
const saveButton = () => screen.getByRole('button', { name: '保存' });
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ available: true }) });
});
afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
});
it('首次设置昵称：检测可用后保存并刷新会话', async () => {
  mockSession(null);
  jest.mocked(updateProfile).mockResolvedValue(savedProfile);
  jest
    .mocked(getMyProfile)
    .mockResolvedValue({ ...savedProfile, nickname: null });
  await act(async () => {
    render(<ProfileForm required />);
  });
  expect(saveButton()).toBeDisabled();
  fireEvent.change(screen.getByLabelText('昵称'), {
    target: { value: '光影旅人' },
  });
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(global.fetch).toHaveBeenCalledWith(
    expect.stringContaining('/api/profile/nickname-availability?'),
    expect.anything(),
  );
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({ nickname: '光影旅人' });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith('个人资料已保存', 'success');
});
it.each([false, true])(
  '空昵称预填建议，等待确认才保存（required=%s）',
  async (required) => {
    mockSession(null);
    jest.mocked(getMyProfile).mockResolvedValue({
      ...savedProfile,
      nickname: null,
      suggestedNickname: 'LinuxReader_ld2',
    });
    jest.mocked(updateProfile).mockResolvedValue(savedProfile);
    await act(async () => {
      render(<ProfileForm required={required} />);
    });
    expect(screen.getByLabelText('昵称')).toHaveValue('LinuxReader_ld2');
    expect(updateProfile).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    expect(saveButton()).toBeEnabled();
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(updateProfile).toHaveBeenCalledWith({ nickname: 'LinuxReader_ld2' });
  },
);

it('已有昵称优先于建议，用户编辑后保留草稿', async () => {
  mockSession('光影旅人');
  jest
    .mocked(getMyProfile)
    .mockResolvedValue({ ...savedProfile, suggestedNickname: 'LinuxReader' });
  await act(async () => {
    render(<ProfileForm />);
  });
  expect(screen.getByLabelText('昵称')).toHaveValue('光影旅人');
  fireEvent.change(screen.getByLabelText('昵称'), {
    target: { value: '自己选择' },
  });
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(screen.getByLabelText('昵称')).toHaveValue('自己选择');
});

it('建议可清空，加载期间禁止编辑，迟到响应在关闭后丢弃', async () => {
  mockSession(null);
  let resolve!: (value: Awaited<ReturnType<typeof getMyProfile>>) => void;
  jest.mocked(getMyProfile).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { unmount } = render(<ProfileForm />);
  expect(screen.getByLabelText('昵称')).toBeDisabled();
  unmount();
  await act(async () => {
    resolve({
      ...savedProfile,
      nickname: null,
      suggestedNickname: 'LinuxReader',
    });
  });
  expect(updateProfile).not.toHaveBeenCalled();
  jest.mocked(getMyProfile).mockResolvedValue({
    ...savedProfile,
    nickname: null,
    suggestedNickname: 'LinuxReader',
  });
  await act(async () => {
    render(<ProfileForm />);
  });
  fireEvent.change(screen.getByLabelText('昵称'), { target: { value: '' } });
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(screen.getByLabelText('昵称')).toHaveValue('');
  expect(saveButton()).toBeDisabled();
});

it('建议在保存前被占用时展示错误并保留草稿', async () => {
  const { DisplayableError } = await import('@/lib/user-facing-error');
  mockSession(null);
  jest.mocked(getMyProfile).mockResolvedValue({
    ...savedProfile,
    nickname: null,
    suggestedNickname: 'LinuxReader',
  });
  jest
    .mocked(updateProfile)
    .mockRejectedValue(new DisplayableError('昵称已被使用', { status: 409 }));
  await act(async () => {
    render(<ProfileForm />);
  });
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(screen.getByRole('alert')).toHaveTextContent('昵称已被使用');
  expect(screen.getByLabelText('昵称')).toHaveValue('LinuxReader');
  expect(refresh).not.toHaveBeenCalled();
});

it('资料加载失败时显示错误并禁用保存', async () => {
  mockSession(null);
  jest.mocked(getMyProfile).mockRejectedValue(new Error('load failed'));
  await act(async () => {
    render(<ProfileForm required />);
  });
  expect(screen.getByRole('alert')).toHaveTextContent('资料加载失败');
  expect(saveButton()).toBeDisabled();
});

it('打开时不检测当前昵称，未改动不可保存', async () => {
  await renderLoadedForm();
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(global.fetch).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('');
  expect(saveButton()).toBeDisabled();
});
it('只提交改动的字段，保存失败保留表单', async () => {
  await renderLoadedForm();
  jest.mocked(updateProfile).mockRejectedValue(new Error('保存失败'));
  const favorites = screen.getByRole('button', { name: '收藏' });
  expect(favorites).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(favorites);
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({ libraryVisibility: 0 });
  expect(global.fetch).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('保存失败');
  expect(refresh).not.toHaveBeenCalled();
  expect(showToast).not.toHaveBeenCalled();
});
it('选择候选头像后保存头像种子，选回当前头像则无改动', async () => {
  await renderLoadedForm();
  jest.mocked(updateProfile).mockResolvedValue(savedProfile);
  fireEvent.click(screen.getByRole('radio', { name: '候选头像 1' }));
  expect(saveButton()).toBeEnabled();
  fireEvent.click(screen.getByRole('radio', { name: '当前头像' }));
  expect(saveButton()).toBeDisabled();
  fireEvent.click(screen.getByRole('radio', { name: '候选头像 2' }));
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({
    avatarSeed: expect.stringMatching(/^[a-z0-9]{16}$/),
  });
});
it('换一批保留已选中的候选头像', async () => {
  await renderLoadedForm();
  const picked = screen.getByRole('radio', { name: '候选头像 3' });
  fireEvent.click(picked);
  const before = picked.innerHTML;
  fireEvent.click(screen.getByRole('button', { name: '换一批头像' }));
  const after = screen.getByRole('radio', { name: '候选头像 3' });
  expect(after).toHaveAttribute('aria-checked', 'true');
  expect(after.innerHTML).toBe(before);
});

it('状态与评分互相独立并以收藏为前提，取消收藏一并取消', async () => {
  await renderLoadedForm();
  jest
    .mocked(updateProfile)
    .mockResolvedValue({ ...savedProfile, libraryVisibility: 4 });
  const favorites = screen.getByRole('button', { name: '收藏' });
  const status = screen.getByRole('button', { name: '观看状态' });
  const rating = screen.getByRole('button', { name: '评分' });
  fireEvent.click(favorites);
  expect(favorites).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(rating);
  expect(favorites).toHaveAttribute('aria-pressed', 'true');
  expect(status).toHaveAttribute('aria-pressed', 'false');
  expect(rating).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(status);
  fireEvent.click(favorites);
  expect(status).toHaveAttribute('aria-pressed', 'false');
  expect(rating).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(rating);
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({ libraryVisibility: 4 });
});

it('简介折叠空白后提交，超长时禁止保存', async () => {
  await renderLoadedForm();
  jest.mocked(updateProfile).mockResolvedValue(savedProfile);
  const bio = screen.getByLabelText('简介');
  fireEvent.change(bio, { target: { value: 'x'.repeat(61) } });
  expect(saveButton()).toBeDisabled();
  fireEvent.change(bio, { target: { value: '  深夜\t\t只看老港片 ' } });
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({ bio: '深夜 只看老港片' });
});

it('切换观影时长公开并显示登录名', async () => {
  await renderLoadedForm();
  jest.mocked(updateProfile).mockResolvedValue(savedProfile);
  expect(screen.getByText('private-login')).toBeInTheDocument();
  const toggle = screen.getByRole('button', { name: '观影时长' });
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(toggle);
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({ watchTimePublic: true });
});

it('个人主页入口保存资料后不重复提示成功', async () => {
  mockSession('光影旅人');
  jest.mocked(getMyProfile).mockResolvedValue(savedProfile);
  jest.mocked(updateProfile).mockResolvedValue(savedProfile);
  const onSaved = jest.fn();
  await act(async () => {
    render(<ProfileForm showSuccessToast={false} onSaved={onSaved} />);
  });
  fireEvent.click(screen.getByRole('radio', { name: '候选头像 1' }));
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(showToast).not.toHaveBeenCalled();
});

it('游客可见默认关闭，开启后只提交该项', async () => {
  await renderLoadedForm();
  jest.mocked(updateProfile).mockResolvedValue(savedProfile);
  const toggle = screen.getByRole('switch', { name: '游客可见' });
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  fireEvent.click(toggle);
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(updateProfile).toHaveBeenCalledWith({ guestVisible: true });
});
