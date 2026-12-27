import { Buffer } from 'node:buffer';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Socket } from 'node:net';
import { connect as tlsConnect, TLSSocket } from 'node:tls';

import {
  withUpstreamResponse,
  withUpstreamTask,
} from '@/lib/upstream-resource-guard.server';
import type { UpstreamResourceContext } from '@/lib/upstream-resource-policy';

const MAX_PROXY_RESPONSE_HEADER_BYTES = 64 * 1024;

interface ProxyJsonOptions {
  signal?: AbortSignal | null;
  resourceContext?: UpstreamResourceContext;
  timeoutMs: number;
  userAgent: string;
}

interface ProxyTextOptions extends ProxyJsonOptions {
  // 缓冲正文的调用方可在响应头到达时结束自己的头部预算。
  onResponseHeaders?: () => void;
  maxBytes: number;
  headers?: Record<string, string>;
}

export interface ProxyFetchResult {
  status: number;
  statusText: string;
  headers: Headers;
  body: Buffer;
}

export interface ProxyStreamResult {
  status: number;
  statusText: string;
  headers: Headers;
  body: ReadableStream<Uint8Array>;
}

export function getProxyUrlForTarget(targetUrl: URL): URL | undefined {
  if (matchesNoProxy(targetUrl.hostname, getDefaultPort(targetUrl))) {
    return undefined;
  }

  const proxyValues = [
    process.env.HTTPS_PROXY,
    process.env.https_proxy,
    process.env.HTTP_PROXY,
    process.env.http_proxy,
    process.env.ALL_PROXY,
    process.env.all_proxy,
  ];

  for (const value of proxyValues) {
    if (!value) {
      continue;
    }

    try {
      const proxyUrl = new URL(value);

      if (proxyUrl.protocol === 'http:' || proxyUrl.protocol === 'https:') {
        return proxyUrl;
      }
    } catch {
      continue;
    }
  }

  return undefined;
}

export function fetchJsonThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyJsonOptions,
): Promise<unknown> {
  return fetchResponseThroughProxy(targetUrl, proxyUrl, {
    ...options,
    accept: 'application/json',
    maxBytes: 10 * 1024 * 1024,
  }).then((response) => JSON.parse(response.body.toString('utf8')));
}

export function fetchTextThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyTextOptions,
): Promise<string> {
  return fetchResponseThroughProxy(targetUrl, proxyUrl, {
    ...options,
    accept: 'text/plain,*/*',
  }).then((response) => response.body.toString('utf8'));
}

export function fetchResponseThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyTextOptions & { accept: string },
): Promise<ProxyFetchResult> {
  return withUpstreamTask(
    targetUrl.toString(),
    (signal) => fetchThroughProxy(targetUrl, proxyUrl, { ...options, signal }),
    options.signal,
  ).then((buffer) => {
    return parseProxyResponse(buffer, targetUrl.protocol === 'https:');
  });
}

export async function fetchStreamThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyTextOptions & { accept: string },
): Promise<ProxyStreamResult> {
  const response = await withUpstreamResponse(
    targetUrl.toString(),
    async (signal) => {
      const upstream =
        targetUrl.protocol === 'http:'
          ? await fetchHttpStreamThroughProxy(targetUrl, proxyUrl, {
              ...options,
              signal,
            })
          : await fetchHttpsStreamThroughProxy(targetUrl, proxyUrl, {
              ...options,
              signal,
            });
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: upstream.headers,
      });
    },
    { ...options.resourceContext, signal: options.signal },
  );
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    body: response.body!,
  };
}

function fetchHttpStreamThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyTextOptions & { accept: string },
): Promise<ProxyStreamResult> {
  const proxyRequest =
    proxyUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  const proxyPort =
    proxyUrl.port || (proxyUrl.protocol === 'https:' ? '443' : '80');

  return new Promise((resolve, reject) => {
    const request = proxyRequest({
      signal: options.signal ?? undefined,
      hostname: proxyUrl.hostname,
      port: proxyPort,
      method: 'GET',
      path: targetUrl.toString(),
      headers: {
        Host: getHostHeader(targetUrl),
        Accept: options.accept,
        'User-Agent': options.userAgent,
        Connection: 'close',
        ...options.headers,
        ...getProxyAuthorizationHeaders(proxyUrl),
      },
    });

    request.setTimeout(options.timeoutMs);
    request.once('response', (response) => {
      const headers = headersFromNodeHeaders(response.headers);
      const status = response.statusCode || 0;
      if (status < 200 || status >= 300) {
        response.resume();
        reject(new Error(`代理请求失败: ${status}`));
        return;
      }

      resolve({
        status,
        statusText: response.statusMessage || '',
        headers,
        body: nodeStreamToReadableStream(response, options.maxBytes),
      });
    });
    request.once('timeout', () => {
      request.destroy(new Error('代理响应超时'));
    });
    request.once('error', reject);
    request.end();
  });
}

function fetchHttpsStreamThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyTextOptions & { accept: string },
): Promise<ProxyStreamResult> {
  const targetPort = getDefaultPort(targetUrl);
  const proxyRequest =
    proxyUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  const proxyPort =
    proxyUrl.port || (proxyUrl.protocol === 'https:' ? '443' : '80');

  return new Promise((resolve, reject) => {
    let secureSocket: TLSSocket | undefined;
    let settled = false;
    let responseBytes = 0;
    let headerBuffer = Buffer.alloc(0);
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    let socketPaused = false;
    let bodyDecoder: ReturnType<typeof createProxyBodyDecoder> | undefined;
    let completed = false;

    const fail = (error: Error) => {
      if (completed) return;
      completed = true;
      if (settled) {
        controllerRef?.error(error);
        secureSocket?.destroy();
        return;
      }
      settled = true;
      secureSocket?.destroy();
      reject(error);
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
      },
      pull() {
        if (socketPaused) {
          socketPaused = false;
          secureSocket?.resume();
        }
      },
      cancel() {
        completed = true;
        secureSocket?.destroy();
      },
    });

    const connectRequest = proxyRequest({
      signal: options.signal ?? undefined,
      hostname: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      headers: {
        Host: `${targetUrl.hostname}:${targetPort}`,
        ...getProxyAuthorizationHeaders(proxyUrl),
      },
    });

    connectRequest.setTimeout(options.timeoutMs);
    connectRequest.once('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`代理连接失败: ${response.statusCode || 0}`));
        return;
      }

      secureSocket = tlsConnect({ socket, servername: targetUrl.hostname });
      const abortSocket = () =>
        secureSocket?.destroy(new Error('Proxy request aborted'));
      options.signal?.addEventListener('abort', abortSocket, { once: true });
      secureSocket.once('close', () => {
        options.signal?.removeEventListener('abort', abortSocket);
        if (!completed) fail(new Error('Truncated proxy response body'));
      });
      if (options.signal?.aborted) {
        abortSocket();
        return;
      }
      secureSocket.setTimeout(options.timeoutMs);
      secureSocket.once('secureConnect', () => {
        secureSocket?.write(
          [
            `GET ${targetUrl.pathname}${targetUrl.search} HTTP/1.0`,
            `Host: ${getHostHeader(targetUrl)}`,
            `Accept: ${options.accept}`,
            `User-Agent: ${options.userAgent}`,
            ...Object.entries(options.headers || {}).map(
              ([key, value]) => `${key}: ${value}`,
            ),
            'Connection: close',
            '',
            '',
          ].join('\r\n'),
        );
      });
      secureSocket.on('data', (chunk: Buffer) => {
        if (!settled) {
          const previousHeaderBytes = headerBuffer.length;
          headerBuffer = Buffer.concat([
            headerBuffer,
            chunk.subarray(
              0,
              MAX_PROXY_RESPONSE_HEADER_BYTES - previousHeaderBytes,
            ),
          ]);
          const headerEndIndex = headerBuffer.indexOf('\r\n\r\n');
          if (headerEndIndex === -1) {
            if (
              previousHeaderBytes + chunk.length >=
              MAX_PROXY_RESPONSE_HEADER_BYTES
            ) {
              fail(new Error('代理响应头过大'));
            }
            return;
          }

          let parsed: ReturnType<typeof parseProxyHeader>;
          try {
            parsed = parseProxyHeader(headerBuffer.subarray(0, headerEndIndex));
            if (parsed.status < 200 || parsed.status >= 300) {
              fail(new Error(`代理请求失败: ${parsed.status}`));
              return;
            }

            bodyDecoder = createProxyBodyDecoder(parsed.headers);
          } catch (error) {
            fail(error as Error);
            return;
          }
          settled = true;
          resolve({
            status: parsed.status,
            statusText: parsed.statusText,
            headers: parsed.headers,
            body: stream,
          });

          let bodyChunk: Buffer;
          try {
            bodyChunk = bodyDecoder!.push(
              chunk.subarray(headerEndIndex + 4 - previousHeaderBytes),
            );
          } catch (error) {
            fail(error as Error);
            return;
          }
          headerBuffer = Buffer.alloc(0);
          if (bodyChunk.length > 0) {
            const enqueued = enqueueProxyStreamChunk(
              bodyChunk,
              options.maxBytes,
              (nextBytes) => {
                responseBytes = nextBytes;
              },
              responseBytes,
              controllerRef,
              fail,
            );
            if (enqueued && shouldPauseWebStream(controllerRef)) {
              socketPaused = true;
              secureSocket?.pause();
            }
          }
          return;
        }

        let decoded: Buffer;
        try {
          decoded = bodyDecoder!.push(chunk);
        } catch (error) {
          fail(error as Error);
          return;
        }
        const enqueued = enqueueProxyStreamChunk(
          decoded,
          options.maxBytes,
          (nextBytes) => {
            responseBytes = nextBytes;
          },
          responseBytes,
          controllerRef,
          fail,
        );
        if (enqueued && shouldPauseWebStream(controllerRef)) {
          socketPaused = true;
          secureSocket?.pause();
        }
      });
      secureSocket.once('end', () => {
        try {
          if (!bodyDecoder)
            throw new Error('Incomplete proxy response headers');
          bodyDecoder.finish();
          completed = true;
          controllerRef?.close();
        } catch (error) {
          fail(error as Error);
        }
      });
      secureSocket.once('error', fail);
      secureSocket.once('timeout', () => {
        fail(new Error('代理响应超时'));
      });
    });
    connectRequest.once('timeout', () => {
      connectRequest.destroy(new Error('代理请求超时'));
    });
    connectRequest.once('error', reject);
    connectRequest.end();
  });
}

function fetchThroughProxy(
  targetUrl: URL,
  proxyUrl: URL,
  options: ProxyTextOptions & { accept: string },
): Promise<Buffer> {
  const targetPort = getDefaultPort(targetUrl);
  const proxyRequest =
    proxyUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  const proxyPort =
    proxyUrl.port || (proxyUrl.protocol === 'https:' ? '443' : '80');

  return new Promise<Buffer>((resolve, reject) => {
    let secureSocket: TLSSocket | undefined;
    let proxySocket: Socket | undefined;
    let activeRequest: { destroy(): void } | undefined;
    let settled = false;

    const timer = setTimeout(() => {
      fail(new Error('代理请求超时'));
    }, options.timeoutMs);

    const finish = (data: Buffer) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortRequest);
      resolve(data);
    };

    const fail = (error: Error) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortRequest);
      secureSocket?.destroy();
      proxySocket?.destroy();
      activeRequest?.destroy();
      reject(error);
    };

    const abortRequest = () => fail(new Error('Proxy request aborted'));
    if (options.signal?.aborted) {
      abortRequest();
      return;
    }
    options.signal?.addEventListener('abort', abortRequest, { once: true });

    let responseHeaderPrefix = Buffer.alloc(0);
    let headersReceived = false;
    const collectChunk = (chunk: Buffer) => {
      if (
        options.onResponseHeaders &&
        !headersReceived &&
        targetUrl.protocol === 'https:'
      ) {
        responseHeaderPrefix = Buffer.concat([
          responseHeaderPrefix,
          chunk.subarray(
            0,
            MAX_PROXY_RESPONSE_HEADER_BYTES - responseHeaderPrefix.length,
          ),
        ]);
        if (responseHeaderPrefix.indexOf('\r\n\r\n') !== -1) {
          headersReceived = true;
          responseHeaderPrefix = Buffer.alloc(0);
          options.onResponseHeaders();
        }
      }
      responseBytes += chunk.length;
      if (responseBytes > options.maxBytes) {
        fail(new Error('代理响应过大'));
        return;
      }
      responseChunks.push(chunk);
    };

    let responseBytes = 0;
    const responseChunks: Buffer[] = [];

    const fetchHttpTargetThroughProxy = () => {
      const request = proxyRequest({
        hostname: proxyUrl.hostname,
        port: proxyPort,
        method: 'GET',
        path: targetUrl.toString(),
        headers: {
          Host: getHostHeader(targetUrl),
          Accept: options.accept,
          'User-Agent': options.userAgent,
          Connection: 'close',
          ...options.headers,
          ...getProxyAuthorizationHeaders(proxyUrl),
        },
      });
      activeRequest = request;

      request.setTimeout(options.timeoutMs);
      request.on('response', (response) => {
        options.onResponseHeaders?.();
        const headerLines = [
          `HTTP/1.1 ${response.statusCode || 0} ${response.statusMessage || ''}`,
          ...Object.entries(response.headers).flatMap(([key, value]) => {
            if (Array.isArray(value)) {
              return value.map((item) => `${key}: ${item}`);
            }
            return value === undefined ? [] : [`${key}: ${value}`];
          }),
          '',
          '',
        ];
        responseChunks.push(Buffer.from(headerLines.join('\r\n'), 'latin1'));
        response.on('data', collectChunk);
        response.once('end', () => {
          finish(Buffer.concat(responseChunks));
        });
        response.once('error', fail);
      });
      request.once('timeout', () => {
        fail(new Error('代理响应超时'));
      });
      request.once('error', fail);
      request.end();
    };

    if (targetUrl.protocol === 'http:') {
      fetchHttpTargetThroughProxy();
      return;
    }

    const connectRequest = proxyRequest({
      hostname: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      headers: {
        Host: `${targetUrl.hostname}:${targetPort}`,
        ...getProxyAuthorizationHeaders(proxyUrl),
      },
    });
    activeRequest = connectRequest;

    connectRequest.once('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`代理连接失败: ${response.statusCode || 0}`));
        return;
      }

      proxySocket = socket;
      secureSocket = tlsConnect({
        socket,
        servername: targetUrl.hostname,
      });

      secureSocket.setTimeout(options.timeoutMs);
      secureSocket.once('secureConnect', () => {
        secureSocket?.write(
          [
            `GET ${targetUrl.pathname}${targetUrl.search} HTTP/1.0`,
            `Host: ${getHostHeader(targetUrl)}`,
            `Accept: ${options.accept}`,
            `User-Agent: ${options.userAgent}`,
            ...Object.entries(options.headers || {}).map(
              ([key, value]) => `${key}: ${value}`,
            ),
            'Connection: close',
            '',
            '',
          ].join('\r\n'),
        );
      });
      secureSocket.on('data', collectChunk);
      secureSocket.once('end', () => {
        try {
          finish(Buffer.concat(responseChunks));
        } catch (error) {
          fail(error instanceof Error ? error : new Error('代理响应解析失败'));
        }
      });
      secureSocket.once('error', fail);
      secureSocket.once('close', () => {
        if (!settled) fail(new Error('Truncated proxy response body'));
      });
      secureSocket.once('timeout', () => {
        fail(new Error('代理响应超时'));
      });
    });

    connectRequest.once('error', fail);
    connectRequest.end();
  });
}

function parseProxyResponse(
  responseBuffer: Buffer,
  rawHttpBody: boolean,
): ProxyFetchResult {
  const headerEndIndex = responseBuffer.indexOf('\r\n\r\n');

  if (headerEndIndex === -1) {
    throw new Error('响应头异常');
  }

  const headerText = responseBuffer
    .subarray(0, headerEndIndex)
    .toString('latin1');
  const [statusLine] = headerText.split('\r\n');
  const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d+)\s*(.*)$/);
  const statusCode = Number(statusMatch?.[1]);
  const statusText = statusMatch?.[2] || '';

  if (!Number.isFinite(statusCode) || statusCode < 200 || statusCode >= 300) {
    throw new Error(`代理请求失败: ${statusCode || 0}`);
  }

  const headers = new Headers();
  for (const line of headerText.split('\r\n').slice(1)) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) {
      continue;
    }
    headers.append(
      line.slice(0, separatorIndex).trim(),
      line.slice(separatorIndex + 1).trim(),
    );
  }

  let body = responseBuffer.subarray(headerEndIndex + 4);
  if (rawHttpBody) {
    const decoder = createProxyBodyDecoder(headers);
    body = decoder.push(body);
    decoder.finish();
  }
  return {
    status: statusCode,
    statusText,
    headers,
    body,
  };
}

// CONNECT 后拿到的是 HTTP 原始字节；EOF 仅对 close-delimited 正文表示成功。
function createProxyBodyDecoder(headers: Headers) {
  const transfer = headers.get('transfer-encoding')?.trim().toLowerCase();
  if (transfer && transfer !== 'chunked')
    throw new Error('Unsupported transfer encoding');
  const rawLength = headers.get('content-length');
  const expected = rawLength === null ? null : Number(rawLength);
  if (
    rawLength !== null &&
    (!/^\d+$/.test(rawLength) || !Number.isSafeInteger(expected))
  ) {
    throw new Error('Invalid Content-Length');
  }
  if (transfer) {
    headers.delete('transfer-encoding');
    headers.delete('content-length');
  }
  let received = 0;
  let pending = Buffer.alloc(0);
  let remaining = 0;
  let state: 'size' | 'data' | 'separator' | 'trailers' | 'done' = 'size';
  let trailerBytes = 0;
  return {
    push(chunk: Buffer): Buffer {
      if (!transfer) {
        received += chunk.length;
        if (expected !== null && received > expected)
          throw new Error('Proxy body exceeds Content-Length');
        return chunk;
      }
      pending = Buffer.concat([pending, chunk]);
      const output: Buffer[] = [];
      while (pending.length) {
        if (state === 'done') throw new Error('Data after chunked terminator');
        if (state === 'data') {
          const size = Math.min(remaining, pending.length);
          output.push(pending.subarray(0, size));
          pending = pending.subarray(size);
          remaining -= size;
          if (remaining === 0) state = 'separator';
        } else if (state === 'separator') {
          if (pending.length < 2) break;
          if (pending.subarray(0, 2).toString() !== '\r\n')
            throw new Error('Invalid chunk separator');
          pending = pending.subarray(2);
          state = 'size';
        } else {
          const end = pending.indexOf('\r\n');
          if (end < 0) {
            if (pending.length > MAX_PROXY_RESPONSE_HEADER_BYTES)
              throw new Error('Chunk header too large');
            break;
          }
          const line = pending.subarray(0, end).toString('latin1');
          pending = pending.subarray(end + 2);
          if (state === 'trailers') {
            trailerBytes += end + 2;
            if (trailerBytes > MAX_PROXY_RESPONSE_HEADER_BYTES)
              throw new Error('Chunk trailers too large');
            if (!line) state = 'done';
          } else {
            const size = line.split(';', 1)[0];
            if (!/^[\da-f]+$/i.test(size))
              throw new Error('Invalid chunk size');
            remaining = Number.parseInt(size, 16);
            if (!Number.isSafeInteger(remaining))
              throw new Error('Invalid chunk size');
            state = remaining ? 'data' : 'trailers';
          }
        }
      }
      return Buffer.concat(output);
    },
    finish() {
      if (
        transfer ? state !== 'done' : expected !== null && received !== expected
      ) {
        throw new Error('Truncated proxy response body');
      }
    },
  };
}

function parseProxyHeader(headerBuffer: Buffer): {
  status: number;
  statusText: string;
  headers: Headers;
} {
  const headerText = headerBuffer.toString('latin1');
  const [statusLine] = headerText.split('\r\n');
  const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d+)\s*(.*)$/);
  const status = Number(statusMatch?.[1]);
  const statusText = statusMatch?.[2] || '';

  return {
    status,
    statusText,
    headers: headersFromHeaderText(headerText),
  };
}

function headersFromHeaderText(headerText: string): Headers {
  const headers = new Headers();
  for (const line of headerText.split('\r\n').slice(1)) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) {
      continue;
    }
    headers.append(
      line.slice(0, separatorIndex).trim(),
      line.slice(separatorIndex + 1).trim(),
    );
  }
  return headers;
}

function headersFromNodeHeaders(
  nodeHeaders: Record<string, string | string[] | number | undefined>,
): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders)) {
    if (Array.isArray(value)) {
      value.forEach((item) => headers.append(key, item));
    } else if (value !== undefined) {
      headers.set(key, String(value));
    }
  }
  return headers;
}

function nodeStreamToReadableStream(
  stream: NodeJS.ReadableStream & {
    destroy(error?: Error): void;
    pause(): void;
    resume(): void;
  },
  maxBytes: number,
): ReadableStream<Uint8Array> {
  let total = 0;
  let paused = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > maxBytes) {
          stream.destroy(new Error('代理响应过大'));
          controller.error(new Error('代理响应过大'));
          return;
        }
        controller.enqueue(chunk);
        if (shouldPauseWebStream(controller)) {
          paused = true;
          stream.pause();
        }
      });
      stream.once('end', () => {
        controller.close();
      });
      stream.once('error', (error) => {
        controller.error(error);
      });
    },
    cancel() {
      stream.destroy();
    },
    pull() {
      if (paused) {
        paused = false;
        stream.resume();
      }
    },
  });
}

function enqueueProxyStreamChunk(
  chunk: Buffer,
  maxBytes: number,
  setTotal: (nextBytes: number) => void,
  currentBytes: number,
  controller: ReadableStreamDefaultController<Uint8Array> | null,
  fail: (error: Error) => void,
): boolean {
  const nextBytes = currentBytes + chunk.byteLength;
  if (nextBytes > maxBytes) {
    fail(new Error('代理响应过大'));
    return false;
  }
  setTotal(nextBytes);
  controller?.enqueue(chunk);
  return true;
}

function shouldPauseWebStream(
  controller: ReadableStreamDefaultController<Uint8Array> | null,
): boolean {
  const desiredSize = controller?.desiredSize;
  return typeof desiredSize === 'number' && desiredSize <= 0;
}

function getDefaultPort(url: URL): string {
  if (url.port) {
    return url.port;
  }
  return url.protocol === 'http:' ? '80' : '443';
}

function getHostHeader(url: URL): string {
  const defaultPort = url.protocol === 'http:' ? '80' : '443';
  if (!url.port || url.port === defaultPort) {
    return url.hostname;
  }
  return `${url.hostname}:${url.port}`;
}

function matchesNoProxy(hostname: string, port: string): boolean {
  const noProxy = process.env.NO_PROXY || process.env.no_proxy;

  if (!noProxy) {
    return false;
  }

  const normalizedHostname = hostname.toLowerCase();

  return noProxy.split(',').some((entry) => {
    const value = entry.trim().toLowerCase();

    if (!value) {
      return false;
    }

    if (value === '*') {
      return true;
    }

    const portMatch = value.match(/:(\d+)$/);

    if (portMatch && portMatch[1] !== port) {
      return false;
    }

    const host = value.replace(/:(\d+)$/, '').replace(/^\./, '');

    return (
      normalizedHostname === host || normalizedHostname.endsWith(`.${host}`)
    );
  });
}

function getProxyAuthorizationHeaders(proxyUrl: URL): Record<string, string> {
  if (!proxyUrl.username && !proxyUrl.password) {
    return {};
  }

  const username = decodeURIComponent(proxyUrl.username);
  const password = decodeURIComponent(proxyUrl.password);
  const credentials = Buffer.from(`${username}:${password}`).toString('base64');

  return {
    'Proxy-Authorization': `Basic ${credentials}`,
  };
}
