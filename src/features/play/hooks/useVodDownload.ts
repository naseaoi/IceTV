'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import {
  type DownloadOptions,
  downloadVodEpisode,
  prepareDownloadSink,
  resolveDownloadFileName,
  sanitizeFileBaseName,
} from '@/features/play/lib/download';
import { isVodMp4Url } from '@/features/play/lib/vodProxyUrl';
import { readBlockAdEnabled } from '@/lib/local-preferences';
import { getProxyModes, isServerRelayPaused } from '@/lib/proxy-modes';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

// 文件选择器要求仍在点击的用户激活期内，预查清单超过这个时间就按默认扩展名继续
const FILE_NAME_PROBE_MS = 2500;

export type VodDownloadState =
  | { status: 'idle' }
  | { status: 'preparing' }
  | { status: 'downloading'; percent: number | null; bytes: number };

export interface VodDownloadControl {
  state: VodDownloadState;
  start: () => void;
  cancel: () => void;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function getPercent(progress: {
  completed: number;
  total: number;
  bytes: number;
  totalBytes?: number;
}): number | null {
  if (progress.totalBytes) {
    return Math.floor((progress.bytes / progress.totalBytes) * 100);
  }
  return progress.total > 0
    ? Math.floor((progress.completed / progress.total) * 100)
    : null;
}

async function probeFileName(options: DownloadOptions): Promise<string> {
  const fallback = `${sanitizeFileBaseName(options.fileBaseName)}.${
    isVodMp4Url(options.url) ? 'mp4' : 'ts'
  }`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(fallback), FILE_NAME_PROBE_MS);
  });
  try {
    // 线路不允许（如代理下载未开放）时在弹出文件选择器前报错
    return await Promise.race([resolveDownloadFileName(options), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// 当前集下载；同一页面同时只进行一个，离开页面前提示确认
export function useVodDownload({
  videoUrl,
  sourceKey,
  fileBaseName,
}: {
  videoUrl: string;
  sourceKey: string;
  fileBaseName: string;
}): VodDownloadControl | null {
  const { ENABLE_DOWNLOAD, ENABLE_PROXY_DOWNLOAD } = useRuntimeConfig();
  const [state, setState] = useState<VodDownloadState>({ status: 'idle' });
  const controllerRef = useRef<AbortController | null>(null);
  const busy = state.status !== 'idle';

  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    if (!busy) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [busy]);

  const start = useCallback(() => {
    if (controllerRef.current || !videoUrl) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ status: 'preparing' });

    const run = async () => {
      await getProxyModes();
      const options: DownloadOptions = {
        url: videoUrl,
        sourceKey,
        fileBaseName,
        allowProxy: Boolean(ENABLE_PROXY_DOWNLOAD),
        proxyPaused: isServerRelayPaused(),
        adFilterEnabled: readBlockAdEnabled(),
        signal: controller.signal,
        onProgress: (progress) => {
          setState({
            status: 'downloading',
            percent: getPercent(progress),
            bytes: progress.bytes,
          });
        },
      };
      const fileName = await probeFileName(options);
      const sinkFactory = await prepareDownloadSink(fileName);
      setState({ status: 'downloading', percent: 0, bytes: 0 });
      return downloadVodEpisode({ ...options, sinkFactory });
    };

    run()
      .then((result) => {
        showToast(`已保存 ${result.fileName}`, 'success');
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        console.warn('视频下载失败', error);
        showToast(getErrorMessage(error, '视频下载失败'), 'error');
      })
      .finally(() => {
        if (controllerRef.current === controller) controllerRef.current = null;
        setState({ status: 'idle' });
      });
  }, [ENABLE_PROXY_DOWNLOAD, fileBaseName, sourceKey, videoUrl]);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  if (!ENABLE_DOWNLOAD || (!videoUrl && !busy)) return null;
  return { state, start, cancel };
}
