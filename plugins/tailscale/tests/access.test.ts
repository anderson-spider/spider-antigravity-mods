import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_EXPIRES_IN_SEC,
  OAUTH_REFRESH_SKEW_MS,
  OAUTH_TOKEN_URL,
  OFF_TEXT,
  createTokenProvider,
  maskSecrets,
  parseCredential,
  type TokenFetch,
} from '../server/access.ts'

test('parseCredential accepts API keys and rejects missing, placeholder, and malformed values', () => {
  assert.deepEqual(parseCredential(undefined), { off: 'no-key' })
  assert.deepEqual(parseCredential(null), { off: 'no-key' })
  assert.deepEqual(parseCredential('   '), { off: 'no-key' })
  assert.deepEqual(parseCredential('${TAILSCALE_API_KEY}'), { off: 'no-key' })
  assert.deepEqual(parseCredential(123), { off: 'bad-key' })
  assert.deepEqual(parseCredential('tskey-api has spaces'), { off: 'bad-key' })
  assert.deepEqual(parseCredential('tskey-api\nline'), { off: 'bad-key' })
  assert.deepEqual(parseCredential('  tskey-api-example-123  '), {
    credential: { kind: 'api-key', key: 'tskey-api-example-123' },
  })
})

test('parseCredential extracts embedded OAuth clientId, supports explicit clientId:secret, and rejects malformed values', () => {
  assert.deepEqual(parseCredential('tskey-client-kExampleCNTRL-secret123'), {
    credential: {
      kind: 'oauth',
      clientId: 'kExampleCNTRL',
      clientSecret: 'tskey-client-kExampleCNTRL-secret123',
    },
  })
  assert.deepEqual(parseCredential('tskey-client-only'), { off: 'oauth-missing-id' })
  assert.deepEqual(parseCredential('tskey-client--secret'), { off: 'oauth-missing-id' })
  assert.deepEqual(parseCredential('tskey-client-kExampleCNTRL-'), { off: 'oauth-missing-id' })
  assert.deepEqual(parseCredential(':tskey-client-example-123'), { off: 'bad-key' })
  assert.deepEqual(parseCredential('kExampleCNTRL:not-oauth'), { off: 'bad-key' })
  assert.deepEqual(parseCredential('kExampleCNTRL:tskey-client-a:b'), { off: 'bad-key' })
  assert.deepEqual(parseCredential('kExampleCNTRL:tskey-client-example-123'), {
    credential: {
      kind: 'oauth',
      clientId: 'kExampleCNTRL',
      clientSecret: 'tskey-client-example-123',
    },
  })
})

test('createTokenProvider auto-extracts client_id from bare tskey-client secrets during OAuth exchange', async () => {
  let seenBody: string | undefined
  const provider = createTokenProvider('tskey-client-kAutoCNTRL-secret1', async (url, init) => {
    assert.equal(url, OAUTH_TOKEN_URL)
    seenBody = init.body
    return { status: 200, ok: true, text: JSON.stringify({ access_token: 'tskey-api-auto-1', expires_in: 3600 }) }
  })
  assert.equal(provider.isOAuth, true)
  const res = await provider.getToken()
  assert.equal(res.token, 'tskey-api-auto-1')
  const params = new URLSearchParams(seenBody)
  assert.equal(params.get('client_id'), 'kAutoCNTRL')
  assert.equal(params.get('client_secret'), 'tskey-client-kAutoCNTRL-secret1')
  assert.equal(params.get('grant_type'), 'client_credentials')
})

test('maskSecrets masks raw, URL-encoded, and HTTP Basic variants', () => {
  const secret = 'tskey-api-test/+=1'
  const text = `raw=${secret} enc=${encodeURIComponent(secret)} basic=${btoa(`${secret}:`)}`
  assert.equal(maskSecrets(text, [secret, '']), 'raw=[token] enc=[token] basic=[token]')
})

test('createTokenProvider returns static API keys without network calls', async () => {
  let calls = 0
  const fetcher: TokenFetch = async () => {
    calls++
    return { status: 200, ok: true, text: '{}' }
  }
  const provider = createTokenProvider('tskey-api-example-1', fetcher)
  assert.equal(provider.isOAuth, false)
  assert.equal(provider.check(), undefined)
  const first = await provider.getToken()
  assert.deepEqual(first, {
    token: 'tskey-api-example-1',
    secrets: ['tskey-api-example-1'],
    isOAuth: false,
  })
  assert.equal(calls, 0)
})

test('createTokenProvider exchanges, caches, deduplicates, refreshes, and invalidates OAuth tokens', async () => {
  let clock = 1_000_000
  let counter = 0
  const seen: Array<{ url: string; body?: string; headers: Record<string, string> }> = []

  const fetcher: TokenFetch = async (url, init) => {
    seen.push({ url, body: init.body, headers: init.headers })
    counter++
    return {
      status: 200,
      ok: true,
      text: JSON.stringify({ access_token: `tskey-api-issued-${counter}`, expires_in: 3600 }),
    }
  }

  const provider = createTokenProvider('kClientCNTRL:tskey-client-secret-1', fetcher, () => clock)
  assert.equal(provider.isOAuth, true)
  assert.equal(provider.check(), undefined)

  // Concurrent calls share a single token exchange.
  const [a, b] = await Promise.all([provider.getToken(), provider.getToken()])
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.url, OAUTH_TOKEN_URL)
  assert.equal(seen[0]?.headers['Content-Type'], 'application/x-www-form-urlencoded')
  const params = new URLSearchParams(seen[0]?.body)
  assert.equal(params.get('client_id'), 'kClientCNTRL')
  assert.equal(params.get('client_secret'), 'tskey-client-secret-1')
  assert.equal(params.get('grant_type'), 'client_credentials')
  assert.equal(a.token, 'tskey-api-issued-1')
  assert.equal(b.token, 'tskey-api-issued-1')

  // Still cached well before skew window.
  clock += 1_000_000
  const c = await provider.getToken()
  assert.equal(c.token, 'tskey-api-issued-1')
  assert.equal(seen.length, 1)

  // Past skew window triggers refresh.
  clock = 1_000_000 + DEFAULT_EXPIRES_IN_SEC * 1000 - OAUTH_REFRESH_SKEW_MS + 1
  const d = await provider.getToken()
  assert.equal(d.token, 'tskey-api-issued-2')
  assert.equal(seen.length, 2)

  // Invalidate ignores mismatched token, clears matching token.
  provider.invalidate('tskey-api-issued-1')
  assert.equal((await provider.getToken()).token, 'tskey-api-issued-2')
  assert.equal(seen.length, 2)

  provider.invalidate('tskey-api-issued-2')
  const e = await provider.getToken()
  assert.equal(e.token, 'tskey-api-issued-3')
  assert.equal(seen.length, 3)
})

test('createTokenProvider masks client_secret in OAuth failure paths', async () => {
  const secret = 'tskey-client-secret-xyz'

  const httpFail = createTokenProvider(`k1:${secret}`, async () => ({
    status: 401,
    ok: false,
    text: `invalid client_secret=${secret}`,
  }))
  const res1 = await httpFail.getToken()
  assert.ok(res1.error)
  assert.ok(!res1.error.includes(secret))
  assert.ok(res1.error.includes('HTTP 401'))

  const throwFail = createTokenProvider(`k1:${secret}`, async () => {
    throw new Error(`network error with ${secret}`)
  })
  const res2 = await throwFail.getToken()
  assert.ok(res2.error)
  assert.ok(!res2.error.includes(secret))
  assert.ok(res2.error.includes('network error with [token]'))

  const badJson = createTokenProvider(`k1:${secret}`, async () => ({
    status: 200,
    ok: true,
    text: 'not-json',
  }))
  const res3 = await badJson.getToken()
  assert.match(res3.error ?? '', /expected JSON/)

  const missingToken = createTokenProvider(`k1:${secret}`, async () => ({
    status: 200,
    ok: true,
    text: '{}',
  }))
  const res4 = await missingToken.getToken()
  assert.match(res4.error ?? '', /missing access_token/)
})

test('createTokenProvider surfaces OFF_TEXT for invalid or missing credentials', async () => {
  const provider = createTokenProvider('tskey-client-only', async () => ({ status: 200, ok: true, text: '{}' }))
  assert.equal(provider.check(), OFF_TEXT['oauth-missing-id'])
  assert.deepEqual(await provider.getToken(), {
    error: OFF_TEXT['oauth-missing-id'],
    secrets: [],
    isOAuth: false,
  })
})
