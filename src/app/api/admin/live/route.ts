import { NextRequest, NextResponse } from 'next/server';

import { MAX_BATCH_LIVE_SOURCES } from '@/features/admin/lib/live-limits';
import {
  deleteCachedLiveChannels,
  refreshLiveChannels,
} from '@/features/live/lib/live';
import { isGuardFailure, requireAdmin } from '@/lib/api-auth';
import { configConflictResponse } from '@/lib/api-config-error';
import { getConfig, invalidateConfigCache, saveConfig } from '@/lib/config';
import {
  buildConfigFileFromAdminConfig,
  removeConfigFileEntries,
} from '@/lib/config-file-json';
import { db } from '@/lib/db';
import { getUpstreamFailureStatus } from '@/lib/proxy-diagnostics';
import { validateProxyUrlForRequest } from '@/lib/url-guard';

export const runtime = 'nodejs';

type EditableLiveInfo = {
  key: string;
  name: string;
  url: string;
  ua: string;
  epg: string;
  from: 'custom' | 'config';
  disabled: boolean;
};

class LiveSourceValidationError extends Error {}

async function refreshOrRejectLiveSource(
  liveInfo: EditableLiveInfo,
  signal: AbortSignal,
) {
  await validateLiveSourceUrls(liveInfo, signal);
  signal.throwIfAborted();

  const channelNumber = await refreshLiveChannels(liveInfo, false);
  if (channelNumber <= 0) {
    throw new LiveSourceValidationError('未获取到频道列表，请检查直播源地址');
  }
  return channelNumber;
}

async function validateLiveSourceUrls(
  liveInfo: EditableLiveInfo,
  signal: AbortSignal,
) {
  const sourceValidation = await validateProxyUrlForRequest(liveInfo.url, {
    signal,
  });
  if (!sourceValidation.ok) {
    throw new LiveSourceValidationError('直播源地址无效');
  }

  const epgUrl = liveInfo.epg.trim();
  if (!epgUrl) {
    return;
  }

  const epgValidation = await validateProxyUrlForRequest(epgUrl, { signal });
  if (!epgValidation.ok) {
    throw new LiveSourceValidationError('节目单地址无效');
  }
}

export async function POST(request: NextRequest) {
  try {
    const guardResult = await requireAdmin(request);
    if (isGuardFailure(guardResult)) return guardResult.response;

    invalidateConfigCache();
    const config = await getConfig();
    const subscription = await db.getConfigSubscription();
    let configFile = subscription.ConfigFile;
    const liveCounts: Record<string, number> = {};

    const body = await request.json();
    const { action, key, name, url, ua, epg } = body;
    const cleanKey = typeof key === 'string' ? key.trim() : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanUrl = typeof url === 'string' ? url.trim() : '';
    const cleanUa = typeof ua === 'string' ? ua.trim() : '';
    const cleanEpg = typeof epg === 'string' ? epg.trim() : '';

    if (!config) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 });
    }

    // 确保 LiveConfig 存在
    if (!config.LiveConfig) {
      config.LiveConfig = [];
    }

    switch (action) {
      case 'add':
        if (!cleanKey || cleanKey.length > 255 || !cleanName || !cleanUrl) {
          return NextResponse.json(
            { error: '直播源参数不完整' },
            { status: 400 },
          );
        }

        // 检查是否已存在相同的 key
        if (config.LiveConfig.some((l) => l.key === cleanKey)) {
          return NextResponse.json(
            { error: '直播源 key 已存在' },
            { status: 400 },
          );
        }

        const liveInfo = {
          key: cleanKey,
          name: cleanName,
          url: cleanUrl,
          ua: cleanUa,
          epg: cleanEpg,
          from: 'custom' as 'custom' | 'config',
          disabled: false,
        };

        try {
          liveCounts[cleanKey] = await refreshOrRejectLiveSource(
            liveInfo,
            request.signal,
          );
        } catch (error) {
          if (request.signal.aborted) {
            return NextResponse.json({ error: '请求已取消' }, { status: 499 });
          }
          if (getUpstreamFailureStatus(error) === 504) {
            return NextResponse.json(
              { error: '直播源请求超时' },
              { status: 504 },
            );
          }
          console.error('刷新直播源失败:', error);
          return NextResponse.json(
            {
              error:
                error instanceof LiveSourceValidationError
                  ? error.message
                  : '未获取到频道列表，请检查直播源地址',
            },
            { status: 400 },
          );
        }

        // 添加新的直播源
        config.LiveConfig.push(liveInfo);
        break;

      case 'delete':
        // 删除直播源
        if (!cleanKey) {
          return NextResponse.json({ error: '缺少 key 参数' }, { status: 400 });
        }
        const deleteIndex = config.LiveConfig.findIndex(
          (l) => l.key === cleanKey,
        );
        if (deleteIndex === -1) {
          return NextResponse.json({ error: '直播源不存在' }, { status: 404 });
        }

        deleteCachedLiveChannels(cleanKey);

        config.LiveConfig.splice(deleteIndex, 1);
        configFile = removeConfigFileEntries(configFile, 'lives', [cleanKey]);
        break;

      case 'enable':
        // 启用直播源
        const enableSource = config.LiveConfig.find((l) => l.key === cleanKey);
        if (!enableSource) {
          return NextResponse.json({ error: '直播源不存在' }, { status: 404 });
        }
        enableSource.disabled = false;
        break;

      case 'disable':
        // 禁用直播源
        const disableSource = config.LiveConfig.find((l) => l.key === cleanKey);
        if (!disableSource) {
          return NextResponse.json({ error: '直播源不存在' }, { status: 404 });
        }
        disableSource.disabled = true;
        break;

      case 'batch_enable':
      case 'batch_disable':
      case 'batch_delete': {
        const items: unknown = body.keys;
        if (
          !Array.isArray(items) ||
          items.length === 0 ||
          items.length > MAX_BATCH_LIVE_SOURCES
        ) {
          return NextResponse.json(
            { error: `直播源列表须包含 1 至 ${MAX_BATCH_LIVE_SOURCES} 项` },
            { status: 400 },
          );
        }
        const keys = new Set<string>();
        for (const item of items) {
          if (typeof item !== 'string' || !item.trim() || item.length > 255) {
            return NextResponse.json(
              { error: '直播源 key 格式错误' },
              { status: 400 },
            );
          }
          keys.add(item.trim());
        }
        // 已被其他管理员移除的源直接跳过。
        if (action === 'batch_delete') {
          const keysToDelete = config.LiveConfig.filter((live) =>
            keys.has(live.key),
          ).map((live) => live.key);
          keysToDelete.forEach((key) => deleteCachedLiveChannels(key));
          config.LiveConfig = config.LiveConfig.filter(
            (live) => !keys.has(live.key),
          );
          configFile = removeConfigFileEntries(
            configFile,
            'lives',
            keysToDelete,
          );
        } else {
          config.LiveConfig.forEach((live) => {
            if (keys.has(live.key)) {
              live.disabled = action === 'batch_disable';
            }
          });
        }
        break;
      }

      case 'edit':
        // 编辑直播源
        const editSource = config.LiveConfig.find((l) => l.key === cleanKey);
        if (!editSource) {
          return NextResponse.json({ error: '直播源不存在' }, { status: 404 });
        }

        if (!cleanName || !cleanUrl) {
          return NextResponse.json(
            { error: '直播源参数不完整' },
            { status: 400 },
          );
        }

        const nextEditSource = {
          ...editSource,
          name: cleanName,
          url: cleanUrl,
          ua: cleanUa,
          epg: cleanEpg,
          disabled: editSource.disabled === true,
        };

        try {
          liveCounts[cleanKey] = await refreshOrRejectLiveSource(
            nextEditSource,
            request.signal,
          );
        } catch (error) {
          if (request.signal.aborted) {
            return NextResponse.json({ error: '请求已取消' }, { status: 499 });
          }
          if (getUpstreamFailureStatus(error) === 504) {
            return NextResponse.json(
              { error: '直播源请求超时' },
              { status: 504 },
            );
          }
          console.error('刷新直播源失败:', error);
          return NextResponse.json(
            {
              error:
                error instanceof LiveSourceValidationError
                  ? error.message
                  : '未获取到频道列表，请检查直播源地址',
            },
            { status: 400 },
          );
        }

        // 更新字段（除了 key 和 from）
        editSource.name = nextEditSource.name;
        editSource.url = nextEditSource.url;
        editSource.ua = nextEditSource.ua;
        editSource.epg = nextEditSource.epg;
        break;

      case 'sort':
        // 排序直播源
        const { order } = body;
        if (!Array.isArray(order)) {
          return NextResponse.json(
            { error: '排序数据格式错误' },
            { status: 400 },
          );
        }

        // 创建新的排序后的数组
        const sortedLiveConfig: typeof config.LiveConfig = [];
        order.forEach((key) => {
          const source = config.LiveConfig?.find((l) => l.key === key);
          if (source) {
            sortedLiveConfig.push(source);
          }
        });

        // 添加未在排序列表中的直播源（保持原有顺序）
        config.LiveConfig.forEach((source) => {
          if (!order.includes(source.key)) {
            sortedLiveConfig.push(source);
          }
        });

        config.LiveConfig = sortedLiveConfig;
        break;

      default:
        return NextResponse.json({ error: '未知操作' }, { status: 400 });
    }

    configFile = buildConfigFileFromAdminConfig(config, configFile);

    // 保存配置
    await saveConfig(config, {
      subscription: {
        expected: subscription,
        next: { ...subscription, ConfigFile: configFile },
      },
      liveCounts,
    });

    if (action === 'edit' || action === 'add')
      deleteCachedLiveChannels(cleanKey);
    return NextResponse.json({ success: true });
  } catch (error) {
    const conflict = configConflictResponse(error);
    if (conflict) return conflict;
    console.error('直播源操作失败:', error);
    return NextResponse.json({ error: '操作失败' }, { status: 500 });
  }
}
