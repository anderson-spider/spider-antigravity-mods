/**
 * @fileoverview Antigravity Language Server Connect RPC 客户端与官方配额摘要缓存。
 *
 * 负责：
 * 1. 向本机 Language Server 发起带 CSRF 鉴权与超时保护的 Connect RPC 调用 (`callLsRpc`)，
 *    HTTPS 仅对回环地址 (`127.0.0.1`/`localhost`/`::1`) 允许宿主自签证书；
 * 2. 拉取并缓存 `RetrieveUserQuotaSummary` 官方实时配额摘要与 `GetAvailableModels` 模型目录。
 */

import { lsRuntimeEndpoint, quotaSummaryCache } from './config.mjs';
import {
  ensureLsEndpointDiscovered,
  isStrictLoopbackUrl,
  postLoopbackHttpsJson,
  setLoopbackHttpsRequester,
} from './ls-discovery.mjs';
import { isTestRuntime } from './runtime-env.mjs';

export { setLoopbackHttpsRequester };

const QUOTA_CACHE_TTL_MS = 60_000;
const QUOTA_RETRY_COOLDOWN_MS = 5_000;

let contextModelCatalog = null;

export function getContextModelCatalog() {
  const { baseUrl, csrfToken } = lsRuntimeEndpoint;
  if (
    !contextModelCatalog ||
    contextModelCatalog.baseUrl !== baseUrl ||
    contextModelCatalog.csrfToken !== csrfToken ||
    Date.now() >= contextModelCatalog.expiresAt
  ) {
    contextModelCatalog = {
      baseUrl,
      csrfToken,
      expiresAt: Date.now() + 30000,
      promise: callLsRpc('GetAvailableModels', {}, 1500)
        .then((data) => data?.response?.models)
        .catch(() => null),
    };
  }
  return contextModelCatalog.promise;
}

async function postLsRpcOnce(baseUrl, csrfToken, method, body, timeoutMs) {
  const urlStr = `${baseUrl}/exa.language_server_pb.LanguageServerService/${method}`;
  const bodyText = JSON.stringify(body);
  if (urlStr.startsWith('https://') && isStrictLoopbackUrl(urlStr)) {
    return postLoopbackHttpsJson(urlStr, csrfToken || '', bodyText, timeoutMs);
  }
  return fetch(urlStr, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-codeium-csrf-token': csrfToken || '',
    },
    body: bodyText,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/**
 * 调用本机 `LanguageServerService` 的指定 RPC 方法（支持按需发现与宿主重启重连）。
 *
 * @param {string} method RPC 方法名（如 `'GetUserStatus'`、`'GetCascadeTrajectory'`）
 * @param {object} [body={}] 请求 JSON 载荷
 * @param {number} [timeoutMs=5000] 超时时间（毫秒）
 * @returns {Promise<object>}
 */
export async function callLsRpc(method, body = {}, timeoutMs = 5000) {
  if (!lsRuntimeEndpoint.baseUrl && !isTestRuntime()) {
    await ensureLsEndpointDiscovered({ force: false });
  }
  if (!lsRuntimeEndpoint.baseUrl) {
    throw new Error('Language Server address (ANTIGRAVITY_LS_ADDRESS) is not configured');
  }

  const prevAddr = lsRuntimeEndpoint.addr;
  const prevToken = lsRuntimeEndpoint.csrfToken;
  let res;
  try {
    res = await postLsRpcOnce(
      lsRuntimeEndpoint.baseUrl,
      lsRuntimeEndpoint.csrfToken,
      method,
      body,
      timeoutMs
    );
  } catch (netErr) {
    if (!isTestRuntime()) {
      const refreshed = await ensureLsEndpointDiscovered({ force: true });
      if (
        refreshed &&
        (lsRuntimeEndpoint.addr !== prevAddr || lsRuntimeEndpoint.csrfToken !== prevToken)
      ) {
        res = await postLsRpcOnce(
          lsRuntimeEndpoint.baseUrl,
          lsRuntimeEndpoint.csrfToken,
          method,
          body,
          timeoutMs
        );
      } else {
        throw netErr;
      }
    } else {
      throw netErr;
    }
  }

  if (!res.ok && (res.status === 401 || res.status === 403) && !isTestRuntime()) {
    const refreshed = await ensureLsEndpointDiscovered({ force: true });
    if (
      refreshed &&
      (lsRuntimeEndpoint.addr !== prevAddr || lsRuntimeEndpoint.csrfToken !== prevToken)
    ) {
      res = await postLsRpcOnce(
        lsRuntimeEndpoint.baseUrl,
        lsRuntimeEndpoint.csrfToken,
        method,
        body,
        timeoutMs
      );
    }
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`RPC ${method} failed (${res.status}): ${text}`);
  }
  return res.json();
}

/**
 * 获取官方实时配额摘要（`RetrieveUserQuotaSummary`），按账号隔离短期缓存。
 *
 * @param {boolean} [forceRefresh=false] 是否强制穿透本地缓存与失败冷却
 * @param {string} [accountName=''] 发起查询时宿主报告的账号，用于隔离配额缓存
 * @returns {Promise<{data: object|null, fetchedAtMs: number, isStale: boolean, refreshFailed: boolean, error: string|null, fromCache: boolean}>}
 */
export async function getOfficialQuotaSummary(forceRefresh = false, accountName = '') {
  const qCache = quotaSummaryCache;
  if (qCache.accountName !== accountName) {
    Object.assign(qCache, {
      accountName,
      accountGeneration: qCache.accountGeneration + 1,
      ts: 0,
      lastAttemptTs: 0,
      data: null,
      error: null,
    });
  }
  const generation = qCache.accountGeneration;
  const now = Date.now();
  if (!forceRefresh && qCache.data && now - qCache.ts < QUOTA_CACHE_TTL_MS) {
    return {
      data: qCache.data,
      fetchedAtMs: qCache.ts,
      isStale: false,
      refreshFailed: false,
      error: null,
      fromCache: true,
    };
  }
  if (
    !forceRefresh &&
    qCache.lastAttemptTs > 0 &&
    now - qCache.lastAttemptTs < QUOTA_RETRY_COOLDOWN_MS &&
    qCache.error
  ) {
    return {
      data: qCache.data,
      fetchedAtMs: qCache.ts || 0,
      isStale: Boolean(qCache.data),
      refreshFailed: true,
      error: qCache.error,
      fromCache: true,
    };
  }

  qCache.lastAttemptTs = now;
  try {
    const res = await callLsRpc(
      'RetrieveUserQuotaSummary',
      { forceRefresh: Boolean(forceRefresh) },
      6000
    );
    const { userStatus } = await callLsRpc('GetUserStatus', {}, 2500);
    if ((userStatus?.email || userStatus?.name || '') !== accountName) return {};
    if (generation !== qCache.accountGeneration) return {};
    const payload = res?.response !== undefined ? res.response : res;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const normalized =
        Array.isArray(payload.groups) || Array.isArray(payload.buckets)
          ? payload
          : { ...payload, groups: [] };
      qCache.ts = now;
      qCache.data = normalized;
      qCache.error = null;
      return {
        data: normalized,
        fetchedAtMs: now,
        isStale: false,
        refreshFailed: false,
        error: null,
        fromCache: false,
      };
    }
    qCache.error = 'Quota summary empty';
  } catch (err) {
    if (generation !== qCache.accountGeneration) return {};
    console.error(`RetrieveUserQuotaSummary failed: ${err.message}`);
    qCache.error = err.message;
  }
  return {
    data: qCache.data,
    fetchedAtMs: qCache.ts || 0,
    isStale: Boolean(qCache.data),
    refreshFailed: true,
    error: qCache.error || 'Quota RPC unavailable',
    fromCache: false,
  };
}
