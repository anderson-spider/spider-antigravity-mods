// Pure Tailscale API v2 client: path validation, whole-tailnet deletion guard, secret field stripping,
// field projection, JSON/HuJSON request formatting, ETag/If-Match support, and secret masking.
import { createTokenProvider, maskSecrets, type TokenProvider } from './access.ts'

export const BASE = 'https://api.tailscale.com/api/v2'
export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const
export const MAX_CHARS = 60_000

export type FetchResponse = {
  status: number
  ok: boolean
  text: string
  headers?: Record<string, string>
}

export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<FetchResponse>

export type Request = {
  method: string
  path: unknown
  body?: unknown
  /** ETag value from a previous GET /acl, so POST /acl does not overwrite someone else's edit. */
  ifMatch?: string
  /** Strips REDACTED_FIELDS and secret-named fields from read responses. Writes retain newly created secrets. */
  redact?: boolean
  /** Keeps only these keys (at any level) of the JSON response. */
  fields?: readonly string[]
}

export type Reply = { text: string; isError: boolean }

/** Accepts only paths relative to the Tailscale API v2 base without escaping the host or normalizing past `forbidden`. */
export function buildUrl(path: unknown): string | undefined {
  if (typeof path !== 'string' || !path.startsWith('/')) return undefined
  if (path.includes('..') || /[\s\\#\x00-\x1f\x7f]/.test(path)) return undefined
  const pathPart = path.split('?')[0] ?? ''
  if (pathPart.includes('%')) return undefined
  const segments = pathPart.split('/').slice(1)
  if (segments.at(-1) === '') segments.pop()
  if (segments.some(s => s === '' || s === '.')) return undefined
  const url = BASE + path
  try {
    if (new URL(url).pathname !== new URL(BASE).pathname + pathPart) return undefined
  } catch {
    return undefined
  }
  return url
}

/** Operations the write tool never performs: deleting the whole tailnet (`DELETE /tailnet/{tailnet}`). */
export function forbidden(method: string, path: string): string | undefined {
  const bare = (path.split('?')[0] ?? '').replace(/\/+$/, '')
  if (method === 'DELETE' && /^\/tailnet\/[^/]+$/i.test(bare)) {
    return 'Deleting the entire tailnet (DELETE /tailnet/{tailnet}) is not done by this tool. Use the admin console.'
  }
  return undefined
}

const REDACTED_FIELDS = new Set([
  'machineKey',
  'nodeKey',
  'tailnetLockKey',
  'secret',
  's3SecretAccessKey',
  'token',
])

const SECRET_NAME = /(Key|Secret|Token)$/

const isSecret = (name: string): boolean => REDACTED_FIELDS.has(name) || SECRET_NAME.test(name)

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip)
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !isSecret(k))
        .map(([k, v]) => [k, strip(v)]),
    )
  }
  return value
}

function isEmpty(value: unknown): boolean {
  if (value === undefined) return true
  if (Array.isArray(value)) return value.length === 0
  return isObject(value) && Object.keys(value).length === 0
}

function pick(value: unknown, fields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) {
    return value.map(v => pick(v, fields)).filter(v => !isEmpty(v))
  }
  if (!isObject(value)) return undefined
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (fields.has(k)) out[k] = v
    else {
      const sub = pick(v, fields)
      if (!isEmpty(sub)) out[k] = sub
    }
  }
  return out
}

/** Applies `redact` and `fields` to the body; text that is not JSON passes through intact. */
export function transform(text: string, opts: { redact?: boolean; fields?: readonly string[] }): string {
  if (!opts.redact && !opts.fields?.length) return text
  try {
    let data: unknown = JSON.parse(text)
    if (opts.redact) data = strip(data)
    if (opts.fields?.length) data = pick(data, new Set(opts.fields)) ?? {}
    return JSON.stringify(data)
  } catch {
    return text
  }
}

/** Method, headers (Authorization, Accept, If-Match, Content-Type) and serialized body of the request. */
export function buildInit(
  req: Request,
  token: string,
): { method: string; headers: Record<string, string>; body?: string } {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (req.ifMatch) headers['If-Match'] = req.ifMatch
  let payload: string | undefined
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      payload = req.body
      headers['Content-Type'] = isJson(payload) ? 'application/json' : 'application/hujson'
    } else {
      payload = JSON.stringify(req.body)
      headers['Content-Type'] = 'application/json'
    }
  }
  return { method: req.method, headers, body: payload }
}

/** Formats the HTTP response: status, ETag, redacted/projected body, secret masking, and 60k truncation. */
export function format(res: FetchResponse, req: Request, secrets: readonly string[] = []): Reply {
  const transformed = maskSecrets(transform(res.text, req), secrets)
  const body =
    transformed.length > MAX_CHARS
      ? `${transformed.slice(0, MAX_CHARS)}\n…(truncated; use "fields" to request less)`
      : transformed
  const etag = res.headers?.etag ? maskSecrets(res.headers.etag, secrets) : undefined
  return { text: `HTTP ${res.status}\n${etag ? `ETag: ${etag}\n` : ''}${body}`, isError: !res.ok }
}

export async function call(
  fetch: Fetch,
  auth: string | TokenProvider | undefined,
  req: Request,
): Promise<Reply> {
  const provider = typeof auth === 'string' || auth === undefined ? createTokenProvider(auth, fetch) : auth
  const checkErr = provider.check()
  if (checkErr !== undefined) return { text: checkErr, isError: true }

  const url = buildUrl(req.path)
  if (url === undefined) {
    return { text: `Invalid path: ${String(req.path)}. Use something like /tailnet/-/devices.`, isError: true }
  }
  const blocked = forbidden(req.method, url.slice(BASE.length))
  if (blocked) return { text: blocked, isError: true }

  const tokenRes = await provider.getToken()
  if (tokenRes.error !== undefined) {
    return { text: maskSecrets(tokenRes.error, tokenRes.secrets), isError: true }
  }

  const secrets = [...tokenRes.secrets]
  try {
    let res = await fetch(url, buildInit(req, tokenRes.token))
    if (res.status === 401 && provider.isOAuth) {
      provider.invalidate(tokenRes.token)
      const retryToken = await provider.getToken()
      for (const secret of retryToken.secrets) {
        if (!secrets.includes(secret)) secrets.push(secret)
      }
      if (retryToken.error !== undefined) {
        return { text: maskSecrets(retryToken.error, secrets), isError: true }
      }
      res = await fetch(url, buildInit(req, retryToken.token))
    }
    return format(res, req, secrets)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { text: maskSecrets(`Call failed: ${message}`, secrets), isError: true }
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}
