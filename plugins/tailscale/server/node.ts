// Node HTTP fetch adapter for Tailscale API v2: disables automatic redirects so Bearer tokens never leave
// api.tailscale.com, enforces a 30s timeout, and extracts the response ETag header.
import type { Fetch, FetchResponse } from './api.ts'

export const TIMEOUT_MS = 30_000

/** Executes a single HTTP request without following 3xx redirects. */
export const nodeFetch = async (
  url: string,
  init: Parameters<Fetch>[1],
  fetcher: typeof fetch = fetch,
  timeoutMs: number = TIMEOUT_MS,
): Promise<FetchResponse> => {
  const response = await fetcher(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  })
  const etag = response.headers.get('etag') ?? undefined
  return {
    status: response.status,
    ok: response.ok,
    text: await response.text(),
    ...(etag ? { headers: { etag } } : {}),
  }
}
