import 'server-only';

import { getUpstreamErrorType } from '@/lib/proxy-diagnostics';
import {
  readArrayBufferLimited,
  readJsonLimited,
  readTextLimited,
  UPSTREAM_METADATA_MAX_BYTES,
} from '@/lib/proxy-response-limits';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { fetchUpstream } from '@/lib/upstream-fetch.server';
import type { GuardedFetchInit } from '@/lib/url-guard';

import { createTimedAbortController } from './shared';

export interface SourceRequestOptions
  extends
    Omit<RequestInit, 'signal'>,
    Pick<GuardedFetchInit, 'retrySafeReadOnlyBody'> {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class SourceStatusError extends Error {
  constructor(
    label: string,
    readonly status: number,
  ) {
    super(`${label}请求失败 (${status})`);
  }
}

export class SourceJsonError extends Error {}

/**
 * 特殊源统一回源：超时默认 10 秒，正文限字节读取。失败抛出
 * `${label}请求失败 (状态码或底层错误类型)` 或 `${label}请求超时`，不含关键词与完整地址；
 * 父级取消与 ResourceLimitError 原样抛出。
 */
async function requestSource<T>(
  label: string,
  url: string,
  options: SourceRequestOptions,
  read: (response: Response) => Promise<T>,
): Promise<{ data: T; finalUrl: string }> {
  const { signal, timeoutMs = 10000, ...init } = options;
  const abortState = createTimedAbortController(signal, timeoutMs);
  try {
    const response = await fetchUpstream(url, {
      ...init,
      signal: abortState.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceStatusError(label, response.status);
    }
    return { data: await read(response), finalUrl: response.url || url };
  } catch (error) {
    if (error instanceof ResourceLimitError) throw error;
    if (error instanceof SourceStatusError) throw error;
    if (abortState.isTimeout()) throw new Error(`${label}请求超时`);
    if (signal?.aborted) throw error;
    const message = `${label}请求失败 (${getUpstreamErrorType(error) || 'unknown'})`;
    // JSON 解析错误可能包含上游正文，完整错误日志也须保持脱敏。
    if (error instanceof SyntaxError) throw new SourceJsonError(message);
    throw new Error(message, { cause: error });
  } finally {
    abortState.cleanup();
  }
}

export async function requestSourceText(
  label: string,
  url: string,
  options: SourceRequestOptions = {},
): Promise<{ text: string; finalUrl: string }> {
  const { data, finalUrl } = await requestSource(label, url, options, (res) =>
    readTextLimited(res, UPSTREAM_METADATA_MAX_BYTES),
  );
  return { text: data, finalUrl };
}

export async function requestSourceBytes(
  label: string,
  url: string,
  options: SourceRequestOptions = {},
): Promise<ArrayBuffer> {
  const { data } = await requestSource(label, url, options, (res) =>
    readArrayBufferLimited(res, UPSTREAM_METADATA_MAX_BYTES),
  );
  return data;
}

export async function requestSourceJson(
  label: string,
  url: string,
  options: SourceRequestOptions = {},
): Promise<unknown> {
  const { data } = await requestSource(label, url, options, (res) =>
    readJsonLimited<unknown>(res, UPSTREAM_METADATA_MAX_BYTES),
  );
  return data;
}
