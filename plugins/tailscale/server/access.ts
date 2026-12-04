// Tailscale credential parsing, OAuth client_credentials token exchange/caching, and secret masking.
// Accepts either a static API access token (`tskey-api-...`), a bare OAuth client secret
// (`tskey-client-<clientId>-<secret>`), or an explicit `clientId:tskey-client-...` pair in `TAILSCALE_API_KEY`.

export const ENV_NAME = 'TAILSCALE_API_KEY'
export const OAUTH_TOKEN_URL = 'https://api.tailscale.com/api/v2/oauth/token'
export const OAUTH_REFRESH_SKEW_MS = 60_000
export const DEFAULT_EXPIRES_IN_SEC = 3_600

export type Off = 'no-key' | 'bad-key' | 'oauth-missing-id'

export type Credential =
  | { kind: 'api-key'; key: string }
  | { kind: 'oauth'; clientId: string; clientSecret: string }

export type ParsedCredential =
  | { credential: Credential; off?: undefined }
  | { credential?: undefined; off: Off }

export type TokenFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; ok: boolean; text: string }>

export type TokenResult =
  | { token: string; secrets: readonly string[]; isOAuth: boolean; error?: undefined }
  | { token?: undefined; secrets: readonly string[]; isOAuth: boolean; error: string }

export type TokenProvider = {
  check: () => string | undefined
  getToken: () => Promise<TokenResult>
  invalidate: (token?: string) => void
  readonly isOAuth: boolean
}

/** User-facing setup instructions per refusal reason; never echoes credential values. */
export const OFF_TEXT: Record<Off, string> = {
  'no-key':
    'TAILSCALE_API_KEY is not set. Configure TAILSCALE_API_KEY in Antigravity plugin settings (/plugin or Customizations) with an API access token (tskey-api-...) or an OAuth client secret (tskey-client-..., or clientId:tskey-client-...), or export TAILSCALE_API_KEY in your environment and reload MCP.',
  'bad-key':
    'TAILSCALE_API_KEY is not a valid credential. Set an API access token (tskey-api-...) or an OAuth client secret (tskey-client-..., or clientId:tskey-client-...) with printable ASCII characters and no spaces, then reload MCP.',
  'oauth-missing-id':
    'TAILSCALE_API_KEY starts with tskey-client- but does not include an embedded client ID (tskey-client-<clientId>-<secret>). Paste the full OAuth client secret or set clientId:tskey-client-... in Antigravity plugin settings (/plugin or Customizations) and reload MCP.',
}

/** Printable ASCII without whitespace so Authorization and form payloads cannot be broken by pasted content. */
const CREDENTIAL_SHAPE = /^[\x21-\x7e]{1,512}$/

/** Tailscale OAuth client secrets embed the client ID as `tskey-client-<clientId>-<secret>`. */
const OAUTH_SECRET_PATTERN = /^tskey-client-([^-:]+)-([^:]+)$/

/** Unexpanded Antigravity variable placeholder (for example `${TAILSCALE_API_KEY}`). */
const UNEXPANDED_PLACEHOLDER = /^\$\{[A-Z0-9_]+\}$/

const ERROR_BODY_PREVIEW = 500

export function parseCredential(value: unknown): ParsedCredential {
  if (value === undefined || value === null) return { off: 'no-key' }
  if (typeof value !== 'string') return { off: 'bad-key' }
  const trimmed = value.trim()
  if (!trimmed || UNEXPANDED_PLACEHOLDER.test(trimmed)) return { off: 'no-key' }
  if (!CREDENTIAL_SHAPE.test(trimmed)) return { off: 'bad-key' }
  if (trimmed.startsWith('tskey-client-')) {
    const match = OAUTH_SECRET_PATTERN.exec(trimmed)
    if (match?.[1]) {
      return { credential: { kind: 'oauth', clientId: match[1], clientSecret: trimmed } }
    }
    return { off: 'oauth-missing-id' }
  }

  const colon = trimmed.indexOf(':')
  if (colon !== -1) {
    const clientId = trimmed.slice(0, colon)
    const clientSecret = trimmed.slice(colon + 1)
    if (clientId.length > 0 && clientSecret.startsWith('tskey-client-') && !clientSecret.includes(':')) {
      return { credential: { kind: 'oauth', clientId, clientSecret } }
    }
    return { off: 'bad-key' }
  }

  return { credential: { kind: 'api-key', key: trimmed } }
}

/** Masks raw, URL-encoded, and HTTP Basic base64 variants of each secret in `text`. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  const variants = new Set<string>()
  for (const secret of secrets) {
    if (!secret) continue
    variants.add(secret)
    variants.add(encodeURIComponent(secret))
    variants.add(btoa(`${secret}:`))
  }
  if (variants.size === 0) return text
  const ordered = [...variants].sort((a, b) => b.length - a.length)
  let out = text
  for (const variant of ordered) {
    out = out.split(variant).join('[token]')
  }
  return out
}

export function createTokenProvider(
  rawCredential: unknown,
  fetcher: TokenFetch,
  now: () => number = () => Date.now(),
): TokenProvider {
  const parsed = parseCredential(rawCredential)

  if (parsed.off !== undefined) {
    const error = OFF_TEXT[parsed.off]
    return {
      isOAuth: false,
      check: () => error,
      getToken: async () => ({ error, secrets: [], isOAuth: false }),
      invalidate: () => {},
    }
  }

  const cred = parsed.credential
  if (cred.kind === 'api-key') {
    const secrets = [cred.key] as const
    return {
      isOAuth: false,
      check: () => undefined,
      getToken: async () => ({ token: cred.key, secrets, isOAuth: false }),
      invalidate: () => {},
    }
  }

  let cached: { token: string; expiresAt: number } | undefined
  let inFlight: Promise<TokenResult> | undefined

  return {
    isOAuth: true,
    check: () => undefined,
    invalidate(token?: string) {
      if (!token || cached?.token === token) cached = undefined
    },
    async getToken(): Promise<TokenResult> {
      if (cached && now() < cached.expiresAt - OAUTH_REFRESH_SKEW_MS) {
        return { token: cached.token, secrets: [cred.clientSecret, cached.token], isOAuth: true }
      }
      if (inFlight) return inFlight

      inFlight = (async (): Promise<TokenResult> => {
        const body = new URLSearchParams({
          client_id: cred.clientId,
          client_secret: cred.clientSecret,
          grant_type: 'client_credentials',
        }).toString()

        let res: { status: number; ok: boolean; text: string }
        try {
          res = await fetcher(OAUTH_TOKEN_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body,
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            error: maskSecrets(`OAuth token exchange failed: ${message}`, [cred.clientSecret]),
            secrets: [cred.clientSecret],
            isOAuth: true,
          }
        }

        if (!res.ok) {
          const preview = res.text.slice(0, ERROR_BODY_PREVIEW)
          return {
            error: maskSecrets(`OAuth token exchange failed (HTTP ${res.status}): ${preview}`, [cred.clientSecret]),
            secrets: [cred.clientSecret],
            isOAuth: true,
          }
        }

        let payload: { access_token?: unknown; expires_in?: unknown }
        try {
          payload = JSON.parse(res.text) as { access_token?: unknown; expires_in?: unknown }
        } catch {
          return {
            error: 'OAuth token exchange returned an invalid response (expected JSON).',
            secrets: [cred.clientSecret],
            isOAuth: true,
          }
        }

        const token = typeof payload.access_token === 'string' ? payload.access_token.trim() : ''
        if (!token) {
          return {
            error: 'OAuth token exchange returned an invalid response (missing access_token).',
            secrets: [cred.clientSecret],
            isOAuth: true,
          }
        }

        const expiresInSec =
          typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
            ? payload.expires_in
            : DEFAULT_EXPIRES_IN_SEC
        cached = { token, expiresAt: now() + expiresInSec * 1000 }
        return { token, secrets: [cred.clientSecret, token], isOAuth: true }
      })().finally(() => {
        inFlight = undefined
      })

      return inFlight
    },
  }
}
