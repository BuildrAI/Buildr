import { safeRead, writeFailure, checkActive } from '../network.ts';
import type { SessionAdapter } from './LocalSessionAdapter.ts';

export type ApiError = Error & { code?: string; status?: number; details?: unknown };

export type ApiClient = (resource: string, options?: RequestInit) => Promise<unknown>;

export function createApiClient(options: { sessionAdapter: SessionAdapter }): ApiClient {
  return async function api(resource: string, init: RequestInit = {}) {
    const attempt = async (signal?: AbortSignal | null) => {
      const send = async () => {
        checkActive();
        signal?.throwIfAborted();
        const headers = new Headers(init.headers || {});
        if (
          init.body ||
          headers.has('x-buildr-session') ||
          !['GET', 'HEAD'].includes((init.method || 'GET').toUpperCase())
        ) {
          const writeHeaders = options.sessionAdapter.writeHeaders();
          for (const [key, value] of Object.entries(writeHeaders)) {
            if (key.toLowerCase() === 'x-buildr-session' || !headers.has(key)) headers.set(key, value);
          }
        }
        // JSON endpoints already return no-store. Bypass the browser's cache entry
        // lock before sending too, especially for concurrent observation requests.
        const response = await fetch(resource, { cache: 'no-store', ...init, signal, headers });
        const body = (await response.json().catch((error) => {
          signal?.throwIfAborted();
          if (response.ok) throw error;
          return {};
        })) as { error?: { message?: string; code?: string; details?: unknown } };
        if (!response.ok) {
          const requestId = (body.error?.details as { requestId?: unknown } | undefined)?.requestId;
          const reference =
            typeof requestId === 'string' && /^[a-f0-9-]{36}$/.test(requestId) ? `（错误编号：${requestId}）` : '';
          const error: ApiError = new Error((body.error?.message || 'Buildr 请求失败。') + reference);
          error.code = body.error?.code;
          error.status = response.status;
          const generation = response.headers?.get?.('x-buildr-api-generation');
          if (generation) Object.assign(error, { generation });
          error.details = body.error?.details;
          throw error;
        }
        return body;
      };

      try {
        return await send();
      } catch (error) {
        signal?.throwIfAborted();
        // 令牌随服务进程轮换：过期页面或缺失 meta 先重取当前令牌，再原样重试一次。
        if (
          (error as ApiError)?.code !== 'session_forbidden' ||
          typeof options.sessionAdapter.refreshSession !== 'function'
        )
          throw error;
        if (!(await options.sessionAdapter.refreshSession(signal ?? undefined))) {
          signal?.throwIfAborted();
          throw error;
        }
        return send();
      }
    };
    if (['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase())) return safeRead(attempt, init.signal);
    try {
      return await attempt(init.signal);
    } catch (error) {
      init.signal?.throwIfAborted();
      throw writeFailure(error);
    }
  };
}
export type WorkspaceDocument = { path?: string; name: string; exists: boolean; content: string | null };
