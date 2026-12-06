'use client';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';

import Spinner from '@/components/Spinner';
import {
  AdminSettingRow,
  AdminSettingsGroup,
} from '@/features/admin/components/AdminSettings';
import { AdminStatusSwitch } from '@/features/admin/components/AdminStatusSwitch';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { useReportDirty } from '@/features/admin/hooks/useReportDirty';
import { CONFIG_FILE_FORM_ID } from '@/features/admin/lib/admin-form-ids';
import { adminPost } from '@/features/admin/lib/api';
import {
  ADMIN_CONTROL_HEIGHT_CLASS,
  buttonStyles,
  inputStyles,
} from '@/features/admin/lib/buttonStyles';
import { buildConfigFileFromAdminConfig } from '@/lib/config-file-json';
import { CONFIG_SUBSCRIPTION_MAX_BYTES } from '@/lib/config-state';
import { DisplayableError } from '@/lib/user-facing-error';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

const CONFIG_SUBSCRIPTION_URL_ID = 'config-subscription-url';
const CONFIG_FILE_CONTENT_ID = 'config-file-content';
const CONFIG_FILE_INPUT_ID = 'config-file-import';

interface ConfigFileDraft {
  configContent: string;
  subscriptionUrl: string;
  autoUpdate: boolean;
  lastCheckTime: string;
}

const ConfigFileComponent = ({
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
  const [error, setError] = useState('');
  const { isLoading, withLoading } = useLoadingState();
  const [configContent, setConfigContent] = useState('');
  const [subscriptionUrl, setSubscriptionUrl] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(false);
  const [lastCheckTime, setLastCheckTime] = useState<string>('');
  const [baselineDraft, setBaselineDraft] = useState<ConfigFileDraft>({
    configContent: '',
    subscriptionUrl: '',
    autoUpdate: false,
    lastCheckTime: '',
  });
  const savingRef = useRef(false);
  const importingRef = useRef(false);
  const [importing, setImporting] = useState(false);
  const configFileInputRef = useRef<HTMLInputElement>(null);
  const currentDraft: ConfigFileDraft = {
    configContent,
    subscriptionUrl,
    autoUpdate,
    lastCheckTime,
  };
  const configFileDirty =
    JSON.stringify(currentDraft) !== JSON.stringify(baselineDraft);
  const hasUnsavedFetchTime = lastCheckTime !== baselineDraft.lastCheckTime;

  useEffect(() => {
    if (config) {
      const nextDraft = {
        configContent: buildConfigFileFromAdminConfig(
          config,
          config.ConfigFile,
        ),
        subscriptionUrl: config.ConfigSubscribtion?.URL || '',
        autoUpdate: config.ConfigSubscribtion?.AutoUpdate || false,
        lastCheckTime: config.ConfigSubscribtion?.LastCheck || '',
      };
      setConfigContent(nextDraft.configContent);
      setSubscriptionUrl(nextDraft.subscriptionUrl);
      setAutoUpdate(nextDraft.autoUpdate);
      setLastCheckTime(nextDraft.lastCheckTime);
      setBaselineDraft(nextDraft);
    }
  }, [config]);

  useReportDirty(configFileDirty, onDirtyChange);

  const handleFetchConfig = async () => {
    setError('');
    if (!subscriptionUrl.trim()) {
      setError('请输入订阅URL');
      return;
    }

    await withLoading('fetchConfig', async () => {
      try {
        const data = await adminPost<{ configContent?: string }>(
          '/api/admin/config_subscription/fetch',
          { url: subscriptionUrl },
          '拉取失败',
        );
        if (data.configContent) {
          try {
            JSON.parse(data.configContent);
          } catch {
            throw new DisplayableError('订阅内容不是有效的 JSON');
          }
          setConfigContent(data.configContent);
          const currentTime = new Date().toISOString();
          setLastCheckTime(currentTime);
        } else {
          setError('拉取失败：未获取到配置内容');
        }
      } catch (err) {
        setError(getErrorMessage(err, '拉取失败'));
      }
    });
  };

  const handleSave = async () => {
    if (savingRef.current || importingRef.current || !configFileDirty) return;
    setError('');
    savingRef.current = true;
    onSavingChange?.(true);
    await withLoading('saveConfig', async () => {
      try {
        await adminPost(
          '/api/admin/config_file',
          {
            configFile: configContent,
            subscriptionUrl,
            autoUpdate,
            lastCheckTime,
          },
          '保存失败',
        );

        setBaselineDraft(currentDraft);
        await refreshConfig();
      } catch (err) {
        setError(getErrorMessage(err, '保存失败'));
      }
    }).finally(() => {
      savingRef.current = false;
      onSavingChange?.(false);
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSave();
  };

  const handleExport = () => {
    setError('');
    if (!configContent.trim()) {
      setError('配置文件内容为空');
      return;
    }
    try {
      JSON.parse(configContent);
    } catch {
      setError('当前内容不是有效的 JSON，无法导出');
      return;
    }

    const blob = new Blob([configContent], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const timestamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\..+$/, '');
    link.href = url;
    link.download = `icetv-config-${timestamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || importingRef.current || savingRef.current) return;
    setError('');
    if (!file.name.toLowerCase().endsWith('.json')) {
      setError('只支持导入 JSON 文件');
      return;
    }
    if (file.size > CONFIG_SUBSCRIPTION_MAX_BYTES) {
      setError('JSON 文件不能超过 2MB');
      return;
    }

    importingRef.current = true;
    setImporting(true);
    try {
      let content: string;
      try {
        content = await file.text();
      } catch {
        setError('读取文件失败，请重试');
        return;
      }
      try {
        JSON.parse(content);
      } catch {
        setError('JSON 文件格式错误');
        return;
      }
      setConfigContent(content);
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  if (!config) return null;

  const fetching = isLoading('fetchConfig');

  return (
    <form
      id={CONFIG_FILE_FORM_ID}
      onSubmit={handleSubmit}
      className='space-y-8'
    >
      {error && (
        <p role='alert' className='text-sm text-red-600'>
          {error}
        </p>
      )}
      <AdminSettingsGroup
        title='配置订阅'
        actions={
          <span className='text-xs text-gray-500 dark:text-gray-400'>
            {hasUnsavedFetchTime ? '本次拉取' : '最后更新'}{' '}
            {lastCheckTime
              ? new Date(lastCheckTime).toLocaleString('zh-CN')
              : '从未更新'}
          </span>
        }
      >
        <AdminSettingRow label='订阅地址' htmlFor={CONFIG_SUBSCRIPTION_URL_ID}>
          <div className='flex w-full gap-2 sm:w-96'>
            <input
              id={CONFIG_SUBSCRIPTION_URL_ID}
              name='subscriptionUrl'
              type='url'
              value={subscriptionUrl}
              onChange={(e) => setSubscriptionUrl(e.target.value)}
              placeholder='https://example.com/config.json'
              className={`${ADMIN_CONTROL_HEIGHT_CLASS} min-w-0 flex-1 ${inputStyles.withFocus}`}
            />
            <button
              type='button'
              onClick={handleFetchConfig}
              disabled={fetching || !subscriptionUrl.trim()}
              className={`inline-flex ${ADMIN_CONTROL_HEIGHT_CLASS} shrink-0 items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50 ${buttonStyles.outline}`}
            >
              {fetching ? (
                <Spinner className='h-3.5 w-3.5' />
              ) : (
                <RefreshCw aria-hidden='true' className='h-3.5 w-3.5' />
              )}
              {fetching ? '拉取中' : '拉取'}
            </button>
          </div>
        </AdminSettingRow>
        <AdminSettingRow label='自动更新' layout='inline'>
          <AdminStatusSwitch
            enabled={autoUpdate}
            ariaLabel='切换配置自动更新'
            onToggle={() => setAutoUpdate(!autoUpdate)}
          />
        </AdminSettingRow>
      </AdminSettingsGroup>

      <AdminSettingsGroup
        title='配置内容'
        actions={
          <>
            <input
              ref={configFileInputRef}
              id={CONFIG_FILE_INPUT_ID}
              type='file'
              accept='.json,application/json'
              className='hidden'
              onChange={handleImport}
            />
            <button
              type='button'
              disabled={importing || isLoading('saveConfig')}
              onClick={() => configFileInputRef.current?.click()}
              className={`inline-flex items-center gap-1.5 ${buttonStyles.outline}`}
            >
              <Upload aria-hidden='true' className='h-3.5 w-3.5' />
              {importing ? '读取中...' : '导入'}
            </button>
            <button
              type='button'
              onClick={handleExport}
              disabled={!configContent.trim()}
              className={`inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50 ${buttonStyles.outline}`}
            >
              <Download aria-hidden='true' className='h-3.5 w-3.5' />
              导出
            </button>
          </>
        }
      >
        <label htmlFor={CONFIG_FILE_CONTENT_ID} className='sr-only'>
          配置文件内容
        </label>
        <textarea
          id={CONFIG_FILE_CONTENT_ID}
          name='configFileContent'
          value={configContent}
          onChange={(e) => setConfigContent(e.target.value)}
          placeholder='{ "api_site": {}, "custom_category": [] }'
          spellCheck={false}
          data-gramm={false}
          className='scrollbar-visible block min-h-[32rem] w-full resize-y rounded-xl border-0 bg-transparent px-4 py-3 font-mono text-[13px] leading-relaxed text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-brand-500 dark:text-gray-100'
        />
      </AdminSettingsGroup>
    </form>
  );
};

export default ConfigFileComponent;
