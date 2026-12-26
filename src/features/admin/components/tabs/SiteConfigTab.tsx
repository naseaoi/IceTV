'use client';
import {
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';

import AdminSelect from '@/components/admin/AdminSelect';
import Spinner from '@/components/Spinner';
import {
  AdminSettingRow,
  AdminSettingsGroup,
} from '@/features/admin/components/AdminSettings';
import { AdminStatusSwitch } from '@/features/admin/components/AdminStatusSwitch';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { useReportDirty } from '@/features/admin/hooks/useReportDirty';
import { SITE_CONFIG_FORM_ID } from '@/features/admin/lib/admin-form-ids';
import { adminPost } from '@/features/admin/lib/api';
import {
  ADMIN_CONTROL_HEIGHT_CLASS,
  ADMIN_CONTROL_SQUARE_CLASS,
  ADMIN_SELECT_SIZE,
  buttonStyles,
  inputStyles,
} from '@/features/admin/lib/buttonStyles';
import { SiteConfig } from '@/features/admin/types/internal';
import {
  DEFAULT_SEASON_SKIN_MODE,
  normalizeSeasonSkinMode,
} from '@/features/season-skin/lib/season-skin';
import {
  getThanksInfo,
  normalizeSiteDoubanImageProxyType,
  normalizeSiteDoubanProxyType,
  siteDoubanDataSourceOptions,
  siteDoubanImageProxyTypeOptions,
} from '@/lib/douban-options';
import {
  DEFAULT_DOUBAN_IMAGE_PROXY_TYPE,
  DEFAULT_DOUBAN_PROXY_TYPE,
} from '@/lib/douban-source';
import {
  type LocalPreferenceToggleSiteConfigKey,
  localPreferenceToggleDefinitions,
} from '@/lib/local-preference-toggles';
import { DEFAULT_RUNTIME_PARAMS } from '@/lib/runtime-params';
import { DEFAULT_SITE_FOOTER_TEXT } from '@/lib/site-footer';
import {
  DEFAULT_SOURCE_COVER_PROXY_MODE,
  normalizeSourceCoverProxyMode,
  sourceCoverProxyModeOptions,
} from '@/lib/source-cover-proxy';
import { DisplayableError } from '@/lib/user-facing-error';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

const DEFAULT_SITE_SETTINGS: SiteConfig = {
  SiteName: '',
  SiteIcon: '',
  Announcement: '',
  FooterText: DEFAULT_SITE_FOOTER_TEXT,
  EnableLiveEntry: false,
  LiveAccess: 'all',
  DefaultAggregateSearch: true,
  EnableOptimization: true,
  AutoSwitchSource: true,
  UpstreamProxyPoolSegments: false,
  EnableDanmaku: false,
  EnableUserDanmaku: false,
  EnableSourceBrowse: true,
  EnableWatchParty: false,
  EnableDownload: false,
  EnableProxyDownload: false,
  ...DEFAULT_RUNTIME_PARAMS,
  DoubanProxyType: DEFAULT_DOUBAN_PROXY_TYPE,
  DoubanImageProxyType: DEFAULT_DOUBAN_IMAGE_PROXY_TYPE,
  SourceCoverProxyMode: DEFAULT_SOURCE_COVER_PROXY_MODE,
  DisableYellowFilter: false,
  FluidSearch: true,
  SeasonSkinMode: DEFAULT_SEASON_SKIN_MODE,
};

type EditableSiteSettings = Pick<
  SiteConfig,
  | 'SiteName'
  | 'SiteIcon'
  | 'Announcement'
  | 'FooterText'
  | 'EnableLiveEntry'
  | 'LiveAccess'
  | 'DefaultAggregateSearch'
  | 'EnableOptimization'
  | 'AutoSwitchSource'
  | 'UpstreamProxyPoolSegments'
  | 'EnableDanmaku'
  | 'EnableUserDanmaku'
  | 'EnableSourceBrowse'
  | 'EnableWatchParty'
  | 'EnableDownload'
  | 'EnableProxyDownload'
  | 'DoubanProxyType'
  | 'DoubanImageProxyType'
  | 'SourceCoverProxyMode'
  | 'DisableYellowFilter'
  | 'FluidSearch'
  | 'SeasonSkinMode'
>;

const SEASON_SKIN_OPTIONS = [
  { value: 'off', label: '关闭' },
  { value: 'auto', label: '按日期自动' },
  { value: 'always', label: '始终开启' },
];

const LIVE_ACCESS_OPTIONS = [
  { value: 'all', label: '所有用户' },
  { value: 'groups', label: '指定用户组' },
];

function normalizeLiveAccess(value: unknown): SiteConfig['LiveAccess'] {
  return value === 'groups' ? 'groups' : 'all';
}

function buildSiteSettings(config: AdminConfig): SiteConfig {
  return {
    ...config.SiteConfig,
    DoubanProxyType: normalizeSiteDoubanProxyType(
      config.SiteConfig.DoubanProxyType,
    ),
    DoubanImageProxyType: normalizeSiteDoubanImageProxyType(
      config.SiteConfig.DoubanImageProxyType,
    ),
    SourceCoverProxyMode: normalizeSourceCoverProxyMode(
      config.SiteConfig.SourceCoverProxyMode,
    ),
    EnableLiveEntry: config.SiteConfig.EnableLiveEntry ?? false,
    LiveAccess: normalizeLiveAccess(config.SiteConfig.LiveAccess),
    DefaultAggregateSearch: config.SiteConfig.DefaultAggregateSearch ?? true,
    EnableOptimization: config.SiteConfig.EnableOptimization ?? true,
    AutoSwitchSource: config.SiteConfig.AutoSwitchSource ?? false,
    UpstreamProxyPoolSegments:
      config.SiteConfig.UpstreamProxyPoolSegments ?? false,
    EnableDanmaku: config.SiteConfig.EnableDanmaku ?? false,
    EnableUserDanmaku: config.SiteConfig.EnableUserDanmaku ?? false,
    EnableSourceBrowse: config.SiteConfig.EnableSourceBrowse !== false,
    EnableWatchParty: config.SiteConfig.EnableWatchParty ?? false,
    EnableDownload: config.SiteConfig.EnableDownload ?? false,
    EnableProxyDownload: config.SiteConfig.EnableProxyDownload ?? false,
    DisableYellowFilter: config.SiteConfig.DisableYellowFilter ?? false,
    FluidSearch: config.SiteConfig.FluidSearch ?? true,
    SeasonSkinMode: normalizeSeasonSkinMode(config.SiteConfig.SeasonSkinMode),
  };
}

function normalizeEditableSiteSettings(
  value: SiteConfig,
): EditableSiteSettings {
  return {
    SiteName: value.SiteName || '',
    SiteIcon: value.SiteIcon || '',
    Announcement: value.Announcement || '',
    FooterText: value.FooterText || DEFAULT_SITE_FOOTER_TEXT,
    EnableLiveEntry: value.EnableLiveEntry ?? false,
    LiveAccess: normalizeLiveAccess(value.LiveAccess),
    DefaultAggregateSearch: value.DefaultAggregateSearch ?? true,
    EnableOptimization: value.EnableOptimization ?? true,
    AutoSwitchSource: value.AutoSwitchSource ?? false,
    UpstreamProxyPoolSegments: value.UpstreamProxyPoolSegments ?? false,
    EnableDanmaku: value.EnableDanmaku ?? false,
    EnableUserDanmaku: value.EnableUserDanmaku ?? false,
    EnableSourceBrowse: value.EnableSourceBrowse !== false,
    EnableWatchParty: value.EnableWatchParty ?? false,
    EnableDownload: value.EnableDownload ?? false,
    EnableProxyDownload: value.EnableProxyDownload ?? false,
    DoubanProxyType: normalizeSiteDoubanProxyType(value.DoubanProxyType),
    DoubanImageProxyType: normalizeSiteDoubanImageProxyType(
      value.DoubanImageProxyType,
    ),
    SourceCoverProxyMode: normalizeSourceCoverProxyMode(
      value.SourceCoverProxyMode,
    ),
    DisableYellowFilter: value.DisableYellowFilter ?? false,
    FluidSearch: value.FluidSearch ?? true,
    SeasonSkinMode: normalizeSeasonSkinMode(value.SeasonSkinMode),
  };
}

const SiteConfigComponent = ({
  config,
  refreshConfig,
  onSavingChange,
  onDirtyChange,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
  onSavingChange?: (saving: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) => {
  const { withLoading } = useLoadingState();
  const [error, setError] = useState('');
  // 挂载时已有配置就直接用，避免首帧按默认值渲染后条件行（如直播观看范围）闪一下
  const [siteSettings, setSiteSettings] = useState<SiteConfig>(() =>
    config?.SiteConfig ? buildSiteSettings(config) : DEFAULT_SITE_SETTINGS,
  );
  const [baselineSiteSettings, setBaselineSiteSettings] =
    useState<EditableSiteSettings>(() =>
      normalizeEditableSiteSettings(siteSettings),
    );

  // 站点图标相关状态
  const [iconPreview, setIconPreview] = useState<string>('');
  const [iconUploading, setIconUploading] = useState(false);
  const [pendingIconFile, setPendingIconFile] = useState<File | null>(null);
  const iconFileRef = useRef<HTMLInputElement>(null);
  const iconPreviewObjectUrlRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const [danmakuTesting, setDanmakuTesting] = useState(false);
  const [danmakuTestResult, setDanmakuTestResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);
  // 密钥只写不读：输入新值或标记清除才算改动
  const [tmdbKeyInput, setTmdbKeyInput] = useState('');
  const [tmdbKeyClearing, setTmdbKeyClearing] = useState(false);
  const normalizedSiteSettings = normalizeEditableSiteSettings(siteSettings);
  const siteSettingsDirty =
    JSON.stringify(normalizedSiteSettings) !==
      JSON.stringify(baselineSiteSettings) ||
    pendingIconFile !== null ||
    tmdbKeyInput.trim() !== '' ||
    tmdbKeyClearing;

  const revokeIconPreviewObjectUrl = () => {
    if (!iconPreviewObjectUrlRef.current) return;
    URL.revokeObjectURL(iconPreviewObjectUrlRef.current);
    iconPreviewObjectUrlRef.current = null;
  };

  useEffect(() => {
    if (config?.SiteConfig) {
      const nextSiteSettings = buildSiteSettings(config);
      setSiteSettings(nextSiteSettings);
      setBaselineSiteSettings(normalizeEditableSiteSettings(nextSiteSettings));
      setTmdbKeyInput('');
      setTmdbKeyClearing(false);
      setPendingIconFile(null);
      revokeIconPreviewObjectUrl();
      // 初始化图标预览
      const icon = config.SiteConfig.SiteIcon;
      setIconPreview(
        icon ? (icon.startsWith('/') ? `${icon}?t=${Date.now()}` : icon) : '',
      );
    }
  }, [config]);

  useEffect(
    () => () => {
      revokeIconPreviewObjectUrl();
    },
    [],
  );

  useReportDirty(siteSettingsDirty, onDirtyChange);

  // 处理豆瓣数据源变化
  const handleDoubanDataSourceChange = (value: string) => {
    setSiteSettings((prev) => ({
      ...prev,
      DoubanProxyType: value,
    }));
  };

  // 处理豆瓣图片代理变化
  const handleDoubanImageProxyChange = (value: string) => {
    setSiteSettings((prev) => ({
      ...prev,
      DoubanImageProxyType: value,
    }));
  };

  const handleLocalPreferenceDefaultToggle = (
    siteConfigKey: LocalPreferenceToggleSiteConfigKey,
  ) => {
    setSiteSettings(
      (prev) =>
        ({
          ...prev,
          [siteConfigKey]: !prev[siteConfigKey],
        }) as SiteConfig,
    );
  };

  const handleSave = async () => {
    if (savingRef.current || !siteSettingsDirty) {
      return;
    }

    setError('');
    savingRef.current = true;
    onSavingChange?.(true);

    try {
      await withLoading('saveSiteConfig', async () => {
        let stagingToken: string | undefined;
        if (pendingIconFile) {
          setIconUploading(true);
          const formData = new FormData();
          formData.append('icon', pendingIconFile);
          const response = await fetch('/api/admin/site-icon', {
            method: 'POST',
            body: formData,
          });
          const data = (await response.json()) as {
            error?: string;
            stagingToken?: string;
          };
          if (!response.ok || !data.stagingToken) {
            throw new DisplayableError(data.error || '图标上传失败');
          }
          stagingToken = data.stagingToken;
        }

        const removeSiteIcon =
          baselineSiteSettings.SiteIcon.startsWith('/api/admin/site-icon') &&
          !normalizedSiteSettings.SiteIcon.startsWith('/api/admin/site-icon');
        await adminPost(
          '/api/admin/site',
          {
            ...siteSettings,
            TmdbApiKey: tmdbKeyClearing ? '' : tmdbKeyInput.trim(),
            ...(tmdbKeyClearing ? { ClearTmdbApiKey: true } : {}),
            ...(stagingToken ? { SiteIconStagingToken: stagingToken } : {}),
            ...(removeSiteIcon ? { RemoveSiteIcon: true } : {}),
          },
          '保存失败',
        );

        setBaselineSiteSettings(normalizedSiteSettings);
        setTmdbKeyInput('');
        setTmdbKeyClearing(false);
        setPendingIconFile(null);
        revokeIconPreviewObjectUrl();
        await refreshConfig();
      });
    } catch (err) {
      setError(getErrorMessage(err, '保存失败'));
    } finally {
      setIconUploading(false);
      savingRef.current = false;
      onSavingChange?.(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSave();
  };

  const handleDanmakuTest = async () => {
    if (danmakuTesting) return;

    setDanmakuTesting(true);
    setDanmakuTestResult(null);

    try {
      const response = await fetch('/api/admin/danmaku/test', {
        method: 'POST',
      });
      const data = (await response.json()) as {
        success: boolean;
        error?: string;
        message?: string;
        details?: string;
      };

      if (data.success) {
        setDanmakuTestResult({
          success: true,
          message: data.message || '弹幕服务测试成功',
        });
      } else {
        setDanmakuTestResult({
          success: false,
          message: data.details || data.error || '测试失败',
        });
      }
    } catch (error) {
      setDanmakuTestResult({
        success: false,
        message: getErrorMessage(error, '网络请求失败'),
      });
    } finally {
      setDanmakuTesting(false);
    }
  };

  if (!config) {
    return null;
  }

  return (
    <form
      id={SITE_CONFIG_FORM_ID}
      onSubmit={handleSubmit}
      className='space-y-6'
    >
      {error && (
        <p role='alert' className='text-sm text-red-600'>
          {error}
        </p>
      )}
      <AdminSettingsGroup title='基本信息'>
        <AdminSettingRow label='站点名称' htmlFor='site-name'>
          <input
            id='site-name'
            name='siteName'
            type='text'
            value={siteSettings.SiteName}
            onChange={(e) =>
              setSiteSettings((prev) => ({ ...prev, SiteName: e.target.value }))
            }
            className={`${inputStyles.withFocus} w-full sm:w-80`}
          />
        </AdminSettingRow>
        <AdminSettingRow label='站点图标' htmlFor='site-icon'>
          <div className='flex w-full min-w-0 items-start gap-2 sm:w-[32rem]'>
            <div
              className={`flex ${ADMIN_CONTROL_SQUARE_CLASS} shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-50 ring-1 ring-inset ring-gray-200 dark:bg-gray-800 dark:ring-gray-700`}
            >
              {iconPreview ? (
                <img
                  src={iconPreview}
                  alt='站点图标'
                  className='h-full w-full object-contain'
                  onError={() => setIconPreview('')}
                />
              ) : (
                <ImagePlus className='h-4 w-4 text-gray-400' />
              )}
            </div>
            <div className='min-w-0 flex-1 space-y-2'>
              <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <input
                  id='site-icon'
                  name='siteIcon'
                  type='text'
                  value={siteSettings.SiteIcon}
                  onChange={(e) => {
                    const url = e.target.value;
                    setPendingIconFile(null);
                    revokeIconPreviewObjectUrl();
                    setSiteSettings((prev) => ({ ...prev, SiteIcon: url }));
                    setIconPreview(url);
                  }}
                  placeholder='输入图标 URL 或上传文件'
                  className={`${inputStyles.withFocus} ${ADMIN_CONTROL_HEIGHT_CLASS} min-w-0 flex-1 basis-48`}
                />
                <div className='flex shrink-0 items-center gap-2'>
                  <button
                    type='button'
                    disabled={iconUploading}
                    onClick={() => iconFileRef.current?.click()}
                    aria-label={iconUploading ? '上传中' : '上传图标'}
                    title={iconUploading ? '上传中...' : '上传图标'}
                    className={`${buttonStyles.outline} flex ${ADMIN_CONTROL_SQUARE_CLASS} shrink-0 items-center justify-center !p-0 disabled:opacity-60`}
                  >
                    <Upload className='h-4 w-4' />
                  </button>
                  {siteSettings.SiteIcon && (
                    <button
                      type='button'
                      onClick={() => {
                        setPendingIconFile(null);
                        revokeIconPreviewObjectUrl();
                        setSiteSettings((prev) => ({ ...prev, SiteIcon: '' }));
                        setIconPreview('');
                      }}
                      aria-label='清除图标'
                      title='清除图标'
                      className={`${buttonStyles.outline} flex ${ADMIN_CONTROL_SQUARE_CLASS} shrink-0 items-center justify-center !p-0 hover:text-red-600 dark:hover:text-red-400`}
                    >
                      <Trash2 className='h-4 w-4' />
                    </button>
                  )}
                </div>
              </div>
              <input
                id='site-icon-file'
                name='siteIconFile'
                ref={iconFileRef}
                type='file'
                aria-label='上传站点图标'
                accept='image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/x-icon'
                className='hidden'
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.size > 512 * 1024) {
                    setError('图标文件不能超过 512KB');
                    e.target.value = '';
                    return;
                  }
                  revokeIconPreviewObjectUrl();
                  const previewUrl = URL.createObjectURL(file);
                  iconPreviewObjectUrlRef.current = previewUrl;
                  setPendingIconFile(file);
                  setSiteSettings((prev) => ({
                    ...prev,
                    SiteIcon: '/api/admin/site-icon',
                  }));
                  setIconPreview(previewUrl);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </AdminSettingRow>
        <AdminSettingRow
          label='站点须知'
          htmlFor='site-announcement'
          layout='stacked'
        >
          <textarea
            id='site-announcement'
            name='siteAnnouncement'
            value={siteSettings.Announcement}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                Announcement: e.target.value,
              }))
            }
            rows={1}
            className={`${inputStyles.withFocus} block w-full resize-y`}
          />
        </AdminSettingRow>
        <AdminSettingRow
          label='底部声明'
          htmlFor='site-footer-text'
          layout='stacked'
        >
          <textarea
            id='site-footer-text'
            name='siteFooterText'
            placeholder='留空使用默认文案'
            value={siteSettings.FooterText}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                FooterText: e.target.value,
              }))
            }
            rows={1}
            className={`${inputStyles.withFocus} block w-full resize-y`}
          />
        </AdminSettingRow>
      </AdminSettingsGroup>

      <AdminSettingsGroup title='数据与图片代理'>
        <AdminSettingRow
          label='豆瓣数据代理'
          htmlFor='site-douban-proxy-type'
          labelAddon={
            getThanksInfo(siteSettings.DoubanProxyType) && (
              <button
                type='button'
                onClick={() =>
                  window.open(
                    getThanksInfo(siteSettings.DoubanProxyType)!.url,
                    '_blank',
                  )
                }
                className='inline-flex items-center gap-1 text-xs text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
              >
                <span className='font-medium'>
                  {getThanksInfo(siteSettings.DoubanProxyType)!.text}
                </span>
                <ExternalLink className='h-3 w-3 opacity-70' />
              </button>
            )
          }
        >
          <AdminSelect
            id='site-douban-proxy-type'
            size={ADMIN_SELECT_SIZE}
            value={siteSettings.DoubanProxyType}
            onChange={(value) => handleDoubanDataSourceChange(value)}
            options={siteDoubanDataSourceOptions}
            className='w-full sm:w-80'
          />
        </AdminSettingRow>
        <AdminSettingRow
          label='豆瓣图片代理'
          htmlFor='site-douban-image-proxy-type'
          labelAddon={
            getThanksInfo(siteSettings.DoubanImageProxyType) && (
              <button
                type='button'
                onClick={() =>
                  window.open(
                    getThanksInfo(siteSettings.DoubanImageProxyType)!.url,
                    '_blank',
                  )
                }
                className='inline-flex items-center gap-1 text-xs text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
              >
                <span className='font-medium'>
                  {getThanksInfo(siteSettings.DoubanImageProxyType)!.text}
                </span>
                <ExternalLink className='h-3 w-3 opacity-70' />
              </button>
            )
          }
        >
          <AdminSelect
            id='site-douban-image-proxy-type'
            size={ADMIN_SELECT_SIZE}
            value={siteSettings.DoubanImageProxyType}
            onChange={(value) => handleDoubanImageProxyChange(value)}
            options={siteDoubanImageProxyTypeOptions}
            className='w-full sm:w-80'
          />
        </AdminSettingRow>
        <AdminSettingRow
          label='源站封面加载'
          htmlFor='site-source-cover-proxy-mode'
        >
          <AdminSelect
            id='site-source-cover-proxy-mode'
            size={ADMIN_SELECT_SIZE}
            value={siteSettings.SourceCoverProxyMode}
            onChange={(value) =>
              setSiteSettings((prev) => ({
                ...prev,
                SourceCoverProxyMode: normalizeSourceCoverProxyMode(value),
              }))
            }
            options={sourceCoverProxyModeOptions}
            className='w-full sm:w-80'
          />
        </AdminSettingRow>
        <AdminSettingRow
          label='TMDB 密钥'
          htmlFor='site-tmdb-api-key'
          labelAddon={
            <a
              href='https://www.themoviedb.org/settings/api'
              target='_blank'
              rel='noopener noreferrer'
              className='inline-flex items-center gap-1 text-xs text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
            >
              <span className='font-medium'>申请</span>
              <ExternalLink className='h-3 w-3 opacity-70' />
            </a>
          }
        >
          <div className='flex w-full items-center gap-2 sm:w-80'>
            <input
              id='site-tmdb-api-key'
              name='tmdbApiKey'
              type='password'
              autoComplete='new-password'
              spellCheck={false}
              value={tmdbKeyInput}
              disabled={tmdbKeyClearing}
              onChange={(e) => setTmdbKeyInput(e.target.value)}
              placeholder={
                tmdbKeyClearing
                  ? '保存后清除'
                  : siteSettings.TmdbKeySource === 'admin'
                    ? '已配置，留空保留'
                    : siteSettings.TmdbKeySource === 'env'
                      ? '已使用环境变量，填写后覆盖'
                      : '未配置'
              }
              className={`${inputStyles.withFocus} min-w-0 flex-1`}
            />
            {siteSettings.TmdbKeySource === 'admin' && (
              <button
                type='button'
                onClick={() => {
                  setTmdbKeyInput('');
                  setTmdbKeyClearing((value) => !value);
                }}
                className={`inline-flex ${ADMIN_CONTROL_HEIGHT_CLASS} shrink-0 items-center gap-1.5 ${buttonStyles.outline}`}
              >
                {!tmdbKeyClearing && (
                  <Trash2 aria-hidden='true' className='h-3.5 w-3.5' />
                )}
                {tmdbKeyClearing ? '撤销' : '清除'}
              </button>
            )}
          </div>
        </AdminSettingRow>
        {siteSettings.UpstreamProxyPoolConfigured && (
          <AdminSettingRow label='视频分片走代理池' layout='inline'>
            <AdminStatusSwitch
              enabled={siteSettings.UpstreamProxyPoolSegments}
              ariaLabel='切换视频分片走代理池'
              onToggle={() =>
                setSiteSettings((prev) => ({
                  ...prev,
                  UpstreamProxyPoolSegments: !prev.UpstreamProxyPoolSegments,
                }))
              }
            />
          </AdminSettingRow>
        )}
      </AdminSettingsGroup>

      <AdminSettingsGroup title='功能'>
        <AdminSettingRow label='节日皮肤' htmlFor='site-season-skin'>
          <AdminSelect
            id='site-season-skin'
            size={ADMIN_SELECT_SIZE}
            value={siteSettings.SeasonSkinMode}
            onChange={(value) =>
              setSiteSettings((prev) => ({
                ...prev,
                SeasonSkinMode: normalizeSeasonSkinMode(value),
              }))
            }
            options={SEASON_SKIN_OPTIONS}
            className='w-full sm:w-80'
          />
        </AdminSettingRow>
        <AdminSettingRow label='显示直播入口' layout='inline'>
          <AdminStatusSwitch
            enabled={siteSettings.EnableLiveEntry}
            ariaLabel='切换直播入口显示'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                EnableLiveEntry: !prev.EnableLiveEntry,
              }))
            }
          />
        </AdminSettingRow>
        {siteSettings.EnableLiveEntry && (
          <AdminSettingRow label='直播观看范围' htmlFor='site-live-access'>
            <AdminSelect
              id='site-live-access'
              size={ADMIN_SELECT_SIZE}
              value={siteSettings.LiveAccess}
              onChange={(value) =>
                setSiteSettings((prev) => ({
                  ...prev,
                  LiveAccess: normalizeLiveAccess(value),
                }))
              }
              options={LIVE_ACCESS_OPTIONS}
              className='w-full sm:w-80'
            />
          </AdminSettingRow>
        )}
        <AdminSettingRow label='NSFW 模式' layout='inline'>
          <AdminStatusSwitch
            enabled={siteSettings.DisableYellowFilter}
            ariaLabel='切换NSFW模式'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                DisableYellowFilter: !prev.DisableYellowFilter,
              }))
            }
          />
        </AdminSettingRow>
        <AdminSettingRow
          label='播放器弹幕'
          layout='inline'
          labelAddon={
            danmakuTestResult && (
              <span
                role='status'
                className={`flex min-w-0 items-start gap-1.5 text-xs ${
                  danmakuTestResult.success
                    ? 'text-brand-600 dark:text-brand-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {danmakuTestResult.success ? (
                  <CheckCircle2 className='mt-0.5 h-3.5 w-3.5 flex-shrink-0' />
                ) : (
                  <XCircle className='mt-0.5 h-3.5 w-3.5 flex-shrink-0' />
                )}
                <span className='min-w-0 break-words'>
                  {danmakuTestResult.message}
                </span>
              </span>
            )
          }
        >
          <button
            type='button'
            onClick={handleDanmakuTest}
            disabled={danmakuTesting}
            className={`${buttonStyles.outline} flex h-7 items-center gap-1.5 whitespace-nowrap !text-xs disabled:cursor-not-allowed disabled:opacity-60`}
            aria-label={danmakuTesting ? '测试中' : '测试弹幕连接'}
          >
            {danmakuTesting ? (
              <>
                <Spinner className='h-3.5 w-3.5' />
                测试中
              </>
            ) : (
              '测试连接'
            )}
          </button>
          <AdminStatusSwitch
            enabled={siteSettings.EnableDanmaku}
            ariaLabel='切换播放器弹幕'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                EnableDanmaku: !prev.EnableDanmaku,
              }))
            }
          />
        </AdminSettingRow>
        {siteSettings.EnableDanmaku && (
          <AdminSettingRow label='用户发送弹幕' layout='inline'>
            <AdminStatusSwitch
              enabled={siteSettings.EnableUserDanmaku}
              ariaLabel='切换用户发送弹幕'
              onToggle={() =>
                setSiteSettings((prev) => ({
                  ...prev,
                  EnableUserDanmaku: !prev.EnableUserDanmaku,
                }))
              }
            />
          </AdminSettingRow>
        )}
        <AdminSettingRow label='源站分类浏览' layout='inline'>
          <AdminStatusSwitch
            enabled={siteSettings.EnableSourceBrowse}
            ariaLabel='切换源站分类浏览'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                EnableSourceBrowse: !prev.EnableSourceBrowse,
              }))
            }
          />
        </AdminSettingRow>
        <AdminSettingRow
          label='观影室'
          description='仅支持单实例常驻部署，服务重启会关闭所有房间。'
          layout='inline'
        >
          <AdminStatusSwitch
            enabled={siteSettings.EnableWatchParty}
            ariaLabel='切换观影室'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                EnableWatchParty: !prev.EnableWatchParty,
              }))
            }
          />
        </AdminSettingRow>
        <AdminSettingRow label='视频下载' layout='inline'>
          <AdminStatusSwitch
            enabled={siteSettings.EnableDownload}
            ariaLabel='切换视频下载'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                EnableDownload: !prev.EnableDownload,
              }))
            }
          />
        </AdminSettingRow>
        <AdminSettingRow label='代理下载' layout='inline'>
          <AdminStatusSwitch
            enabled={
              siteSettings.EnableDownload && siteSettings.EnableProxyDownload
            }
            disabled={!siteSettings.EnableDownload}
            ariaLabel='切换代理下载'
            onToggle={() =>
              setSiteSettings((prev) => ({
                ...prev,
                EnableProxyDownload: !prev.EnableProxyDownload,
              }))
            }
          />
        </AdminSettingRow>
      </AdminSettingsGroup>

      <AdminSettingsGroup title='本地设置默认值'>
        {localPreferenceToggleDefinitions.map((definition) => {
          const enabled = siteSettings[definition.siteConfigKey];

          return (
            <AdminSettingRow
              key={definition.id}
              label={definition.title}
              description={definition.description}
              layout='inline'
            >
              <AdminStatusSwitch
                enabled={enabled}
                ariaLabel={`切换${definition.title}`}
                onToggle={() =>
                  handleLocalPreferenceDefaultToggle(definition.siteConfigKey)
                }
              />
            </AdminSettingRow>
          );
        })}
      </AdminSettingsGroup>
    </form>
  );
};

export default SiteConfigComponent;
