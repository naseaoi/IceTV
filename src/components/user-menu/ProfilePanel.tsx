'use client';

import { KeyRound, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useAuthSession } from '@/components/AuthProvider';
import { CornerCheck } from '@/components/CornerCheck';
import {
  MODAL_CLOSE_BUTTON_CLASS,
  MODAL_INPUT_CLASS,
  MODAL_LABEL_CLASS,
  MODAL_PRIMARY_BUTTON_CLASS,
  MODAL_SECONDARY_BUTTON_CLASS,
  MODAL_TITLE_CLASS,
} from '@/components/modals/modal-styles';
import ModalShell, { useDeferredClose } from '@/components/modals/ModalShell';
import { OptionSwitchRow } from '@/components/OptionSwitchRow';
import ProfileAvatar from '@/components/ProfileAvatar';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import UserRoleBadge from '@/components/UserRoleBadge';
import { useNicknameAvailability } from '@/hooks/useNicknameAvailability';
import { getMyProfile, updateProfile } from '@/lib/profile.client';
import { showToast } from '@/lib/toast';
import type { LibraryVisibility } from '@/lib/types';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';
import {
  type LibraryVisibilityScope,
  BIO_MAX_LENGTH,
  createAvatarSeed,
  libraryVisibilityScope,
  NICKNAME_MAX_LENGTH,
  toLibraryVisibility,
  validateNickname,
} from '@/lib/user-profile';

import { LinuxDoBindingTile } from './LinuxDoBindingTile';

const AVATAR_CANDIDATE_COUNT = 5;

function createCandidates() {
  return Array.from({ length: AVATAR_CANDIDATE_COUNT }, createAvatarSeed);
}

// 观看状态与评分附着在公开收藏上：勾选任一项带上收藏，取消收藏一并取消
const LIBRARY_SCOPE_CHIPS: {
  key: keyof LibraryVisibilityScope;
  label: string;
}[] = [
  { key: 'favorites', label: '收藏' },
  { key: 'watchStatus', label: '观看状态' },
  { key: 'rating', label: '评分' },
];

function toggleLibraryScope(
  level: LibraryVisibility,
  key: keyof LibraryVisibilityScope,
): LibraryVisibility {
  const scope = libraryVisibilityScope(level);
  if (key === 'favorites')
    return scope.favorites
      ? 0
      : toLibraryVisibility({ ...scope, favorites: true });
  return toLibraryVisibility({ ...scope, favorites: true, [key]: !scope[key] });
}

function PublicChip({
  label,
  active,
  disabled,
  onClick,
}: {
  label: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type='button'
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`relative flex h-9 items-center justify-center rounded-lg px-3 text-[13px] ring-1 ring-inset transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        active
          ? 'bg-brand-500/10 font-medium text-brand-600 ring-brand-500/50 dark:bg-brand-400/15 dark:text-brand-300 dark:ring-brand-400/40'
          : 'bg-gray-900/[0.04] text-gray-600 ring-gray-900/[0.08] enabled:hover:text-gray-900 dark:bg-white/[0.06] dark:text-gray-300 dark:ring-white/[0.08] dark:enabled:hover:text-white'
      }`}
    >
      {active && <CornerCheck className='text-brand-500 dark:text-brand-300' />}
      {label}
    </button>
  );
}

type SavedProfile = {
  nickname: string;
  avatarSeed: string | null;
  libraryVisibility: LibraryVisibility;
  bio: string;
  watchTimePublic: boolean;
  guestVisible: boolean;
};

function normalizeBio(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function ProfileForm({
  required = false,
  onSaved,
  onClose,
  onChangePassword,
  showSuccessToast = true,
}: {
  required?: boolean;
  onSaved?: () => void;
  onClose?: () => void;
  onChangePassword?: () => void;
  showSuccessToast?: boolean;
}) {
  const { session, refreshSession } = useAuthSession();
  const profileId = session.status === 'authenticated' ? session.profileId : '';
  const allowReserved =
    session.status === 'authenticated' && session.role === 'owner';
  const runtimeConfig = useRuntimeConfig();
  const showLinuxDoBinding =
    !required &&
    runtimeConfig.LINUXDO_LOGIN &&
    session.status === 'authenticated' &&
    session.role !== 'owner';
  const [saved, setSaved] = useState<SavedProfile>(() => ({
    nickname:
      session.status === 'authenticated' ? (session.nickname ?? '') : '',
    avatarSeed: session.status === 'authenticated' ? session.avatarSeed : null,
    libraryVisibility: 0,
    bio: '',
    watchTimePublic: false,
    guestVisible: false,
  }));
  const [nickname, setNickname] = useState(saved.nickname);
  const [avatarSeed, setAvatarSeed] = useState(saved.avatarSeed);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [libraryVisibility, setLibraryVisibility] =
    useState<LibraryVisibility>(0);
  const [bio, setBio] = useState('');
  const [watchTimePublic, setWatchTimePublic] = useState(false);
  const [guestVisible, setGuestVisible] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const libraryScope = libraryVisibilityScope(libraryVisibility);
  const trimmedNickname = nickname.normalize('NFKC').trim();
  const nicknameChanged = trimmedNickname !== saved.nickname;
  const availability = useNicknameAvailability(
    nickname,
    nicknameChanged,
    allowReserved,
  );
  const nicknameReady = nicknameChanged
    ? availability.status === 'available'
    : trimmedNickname !== '';
  const trimmedBio = normalizeBio(bio);
  const bioLength = Array.from(trimmedBio).length;
  const bioChanged = trimmedBio !== saved.bio;
  const dirty =
    nicknameChanged ||
    avatarSeed !== saved.avatarSeed ||
    libraryVisibility !== saved.libraryVisibility ||
    bioChanged ||
    watchTimePublic !== saved.watchTimePublic ||
    guestVisible !== saved.guestVisible;
  const canSave =
    loaded && !saving && nicknameReady && dirty && bioLength <= BIO_MAX_LENGTH;
  const nicknameLength = Array.from(trimmedNickname).length;

  useEffect(() => {
    setCandidates(createCandidates());
  }, []);

  useEffect(() => {
    let active = true;
    getMyProfile()
      .then((profile) => {
        if (!active) return;
        const next = {
          nickname: profile.nickname ?? '',
          avatarSeed: profile.avatarSeed,
          libraryVisibility: profile.libraryVisibility,
          bio: profile.bio ?? '',
          watchTimePublic: profile.watchTimePublic,
          guestVisible: profile.guestVisible,
        };
        setSaved(next);
        setNickname(next.nickname || profile.suggestedNickname || '');
        setAvatarSeed(next.avatarSeed);
        setLibraryVisibility(next.libraryVisibility);
        setBio(next.bio);
        setWatchTimePublic(next.watchTimePublic);
        setGuestVisible(next.guestVisible);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setError('资料加载失败，请关闭后重试');
      });
    return () => {
      active = false;
    };
  }, []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      await updateProfile({
        ...(nicknameChanged
          ? {
              nickname: validateNickname(nickname, { allowReserved }).nickname,
            }
          : {}),
        ...(avatarSeed !== saved.avatarSeed ? { avatarSeed } : {}),
        ...(!required && libraryVisibility !== saved.libraryVisibility
          ? { libraryVisibility }
          : {}),
        ...(!required && bioChanged ? { bio: trimmedBio } : {}),
        ...(!required && watchTimePublic !== saved.watchTimePublic
          ? { watchTimePublic }
          : {}),
        ...(!required && guestVisible !== saved.guestVisible
          ? { guestVisible }
          : {}),
      });
      await refreshSession();
      if (showSuccessToast) showToast('个人资料已保存', 'success');
      onSaved?.();
    } catch (error) {
      if (!isAbortError(error))
        setError(getErrorMessage(error, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  }

  const statusClass =
    availability.status === 'error'
      ? 'text-rose-600 dark:text-rose-400'
      : availability.status === 'available'
        ? 'text-brand-600 dark:text-brand-400'
        : 'text-gray-400 dark:text-gray-500';
  const avatarOptions = [saved.avatarSeed, ...candidates];

  return (
    <form onSubmit={save}>
      <div className='flex items-center justify-between gap-3'>
        <h2 className={MODAL_TITLE_CLASS}>
          {required ? '设置你的昵称' : '个人资料'}
        </h2>
        {onClose && (
          <button
            type='button'
            aria-label='关闭资料面板'
            onClick={onClose}
            className={`${MODAL_CLOSE_BUTTON_CLASS} -mr-1.5`}
          >
            <X className='h-4 w-4' />
          </button>
        )}
      </div>
      {required && (
        <p className='mt-1.5 text-sm leading-6 text-gray-500 dark:text-gray-400'>
          仅昵称会公开显示在评价和个人主页
        </p>
      )}

      <div
        className={
          required
            ? 'mt-5'
            : 'mt-5 md:grid md:grid-cols-2 md:items-start md:gap-7'
        }
      >
        <div className='min-w-0'>
          <div className='flex flex-col items-center'>
            <ProfileAvatar
              user={{ profileId, avatarSeed }}
              className='h-20 w-20'
            />
            {session.status === 'authenticated' && (
              <p className='mt-2.5 flex max-w-full items-center gap-1.5 text-xs text-gray-400 dark:text-gray-500'>
                登录名
                <span className='min-w-0 truncate font-mono text-gray-600 dark:text-gray-300'>
                  {session.username}
                </span>
                <UserRoleBadge
                  role={session.role === 'user' ? undefined : session.role}
                />
              </p>
            )}
            <div
              role='radiogroup'
              aria-label='选择头像'
              className='mt-4 flex items-center gap-2'
            >
              {avatarOptions.map((seed, index) => {
                const selected = seed === avatarSeed;
                return (
                  <button
                    key={seed ?? 'current'}
                    type='button'
                    role='radio'
                    aria-checked={selected}
                    aria-label={index === 0 ? '当前头像' : `候选头像 ${index}`}
                    disabled={saving}
                    onClick={() => setAvatarSeed(seed)}
                    className={`rounded-full p-0.5 ring-2 transition ${
                      selected
                        ? 'ring-brand-500'
                        : 'ring-transparent hover:ring-gray-300 dark:hover:ring-white/20'
                    }`}
                  >
                    <ProfileAvatar
                      user={{ profileId, avatarSeed: seed }}
                      className='h-8 w-8'
                    />
                  </button>
                );
              })}
              <button
                type='button'
                aria-label='换一批头像'
                disabled={saving}
                onClick={() =>
                  setCandidates((previous) =>
                    createCandidates().map((seed, index) =>
                      previous[index] === avatarSeed ? previous[index] : seed,
                    ),
                  )
                }
                className={`${MODAL_CLOSE_BUTTON_CLASS} ml-1 h-9 w-9 bg-gray-900/[0.04] dark:bg-white/[0.06]`}
              >
                <RefreshCw className='h-4 w-4' />
              </button>
            </div>
          </div>

          <div className='mt-6'>
            <label htmlFor='profile-nickname' className={MODAL_LABEL_CLASS}>
              昵称
            </label>
            <div className='relative'>
              <input
                id='profile-nickname'
                autoComplete='nickname'
                value={nickname}
                disabled={saving || !loaded}
                onChange={(event) => setNickname(event.target.value)}
                className={`${MODAL_INPUT_CLASS} pr-14`}
              />
              <span
                aria-hidden='true'
                className={`pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs tabular-nums ${
                  nicknameLength > NICKNAME_MAX_LENGTH
                    ? 'text-rose-500'
                    : 'text-gray-400 dark:text-gray-500'
                }`}
              >
                {nicknameLength}/{NICKNAME_MAX_LENGTH}
              </span>
            </div>
            <p
              role='status'
              className={`mt-1.5 min-h-[1rem] text-xs ${statusClass}`}
            >
              {availability.message}
            </p>
          </div>

          {!required && (
            <div className='mt-4'>
              <label htmlFor='profile-bio' className={MODAL_LABEL_CLASS}>
                简介
              </label>
              <div className='relative'>
                <input
                  id='profile-bio'
                  value={bio}
                  placeholder='一句话介绍自己'
                  disabled={saving || !loaded}
                  onChange={(event) => setBio(event.target.value)}
                  className={`${MODAL_INPUT_CLASS} pr-14`}
                />
                <span
                  aria-hidden='true'
                  className={`pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs tabular-nums ${
                    bioLength > BIO_MAX_LENGTH
                      ? 'text-rose-500'
                      : 'text-gray-400 dark:text-gray-500'
                  }`}
                >
                  {bioLength}/{BIO_MAX_LENGTH}
                </span>
              </div>
            </div>
          )}
        </div>

        {!required && (
          <div className='mt-4 min-w-0 md:mt-0'>
            <div>
              <p id='profile-public-label' className={MODAL_LABEL_CLASS}>
                主页公开
              </p>
              <div
                role='group'
                aria-labelledby='profile-public-label'
                aria-busy={!loaded || undefined}
                className='grid grid-cols-2 gap-2'
              >
                {LIBRARY_SCOPE_CHIPS.map(({ key, label }) => (
                  <PublicChip
                    key={key}
                    label={label}
                    active={loaded && libraryScope[key]}
                    disabled={!loaded || saving}
                    onClick={() =>
                      setLibraryVisibility(
                        toggleLibraryScope(libraryVisibility, key),
                      )
                    }
                  />
                ))}
                <PublicChip
                  label='观影时长'
                  active={loaded && watchTimePublic}
                  disabled={!loaded || saving}
                  onClick={() => setWatchTimePublic(!watchTimePublic)}
                />
              </div>
              <OptionSwitchRow
                label='游客可见'
                description='未登录也能查看主页和已公开的年度报告'
                checked={guestVisible}
                pending={!loaded}
                disabled={saving}
                onChange={setGuestVisible}
                className='mt-1.5 w-full'
              />
            </div>

            {showLinuxDoBinding && (
              <div className='mt-5'>
                <p className={MODAL_LABEL_CLASS}>账号绑定</p>
                <div className='grid grid-cols-2 gap-2 md:grid-cols-1'>
                  <LinuxDoBindingTile />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <p
          role='alert'
          className='mt-4 text-sm text-rose-600 dark:text-rose-400'
        >
          {error}
        </p>
      )}

      <div className='mt-6 flex items-center justify-end gap-2'>
        {onChangePassword && (
          <button
            type='button'
            onClick={onChangePassword}
            className='-ml-2 mr-auto inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm text-gray-500 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
          >
            <KeyRound className='h-4 w-4' />
            修改密码
          </button>
        )}
        {onClose && (
          <button
            type='button'
            onClick={onClose}
            className={MODAL_SECONDARY_BUTTON_CLASS}
          >
            取消
          </button>
        )}
        <button
          type='submit'
          disabled={!canSave}
          className={MODAL_PRIMARY_BUTTON_CLASS}
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </form>
  );
}

export function ProfilePanel({
  onClose,
  onChangePassword,
  showSuccessToast = true,
}: {
  onClose: () => void;
  onChangePassword?: () => void;
  showSuccessToast?: boolean;
}) {
  const [open, requestClose] = useDeferredClose(onClose);
  return (
    <ModalShell
      isOpen={open}
      onClose={requestClose}
      panelClassName='max-w-sm p-5 sm:p-6 md:max-w-[44rem]'
    >
      <div role='dialog' aria-label='个人资料' aria-modal='true'>
        <ProfileForm
          showSuccessToast={showSuccessToast}
          onSaved={requestClose}
          onClose={requestClose}
          onChangePassword={onChangePassword}
        />
      </div>
    </ModalShell>
  );
}
