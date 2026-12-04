import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OAUTH_TOKEN_URL, OFF_TEXT, createTokenProvider } from '../server/access.ts'
import { buildInit, buildUrl, call, forbidden, format, transform, type Fetch } from '../server/api.ts'
import { nodeFetch } from '../server/node.ts'
import { ACCEPTED, ALLOWED_DELETES, REJECTED, REJECTED_GROUPS, TAILNET_DELETES, invalidPathText, urlOf } from './paths.ts'

type Seen = { url: string; init: { method: string; headers: Record<string, string>; body?: string } }

function fakeFetch(text: string, headers?: Record<string, string>) {
  const seen: { last?: Seen } = {}
  const fetch: Fetch = async (url, init) => {
    seen.last = { url, init }
    return { status: 200, ok: true, text, headers }
  }
  return { fetch, seen }
}

const API_KEY = 'tskey-api-test-secret'

const devices = JSON.stringify({
  devices: [
    {
      id: '1',
      hostname: 'a',
      os: 'linux',
      addresses: ['100.1.1.1'],
      machineKey: 'mkey:x',
      nodeKey: 'nodekey:y',
      tailnetLockKey: 'nlpub:z',
      tags: ['tag:t'],
    },
  ],
})

test('call sends Bearer and JSON body', async () => {
  const { fetch, seen } = fakeFetch('{}')
  const r = await call(fetch, API_KEY, { method: 'POST', path: '/device/1/tags', body: { tags: ['tag:a'] } })
  assert.equal(r.isError, false)
  assert.equal(seen.last?.init.headers.Authorization, `Bearer ${API_KEY}`)
  assert.equal(seen.last?.init.headers['Content-Type'], 'application/json')
  assert.equal(seen.last?.init.body, '{"tags":["tag:a"]}')
})

test('call fails without a key', async () => {
  const { fetch } = fakeFetch('')
  const r = await call(fetch, undefined, { method: 'GET', path: '/x' })
  assert.equal(r.isError, true)
  assert.equal(r.text, OFF_TEXT['no-key'])
})

test('call sends If-Match when ifMatch is set and omits it otherwise', async () => {
  const withEtag = fakeFetch('{}')
  await call(withEtag.fetch, API_KEY, { method: 'POST', path: '/tailnet/-/acl', body: '{}', ifMatch: '"abc"' })
  assert.equal(withEtag.seen.last?.init.headers['If-Match'], '"abc"')

  const withoutEtag = fakeFetch('{}')
  await call(withoutEtag.fetch, API_KEY, { method: 'POST', path: '/tailnet/-/acl', body: '{}' })
  assert.equal(withoutEtag.seen.last?.init.headers['If-Match'], undefined)
})

test('string JSON body goes as application/json and HuJSON as application/hujson', async () => {
  const json = fakeFetch('{}')
  await call(json.fetch, API_KEY, { method: 'POST', path: '/tailnet/-/acl', body: '{"acls":[]}' })
  assert.equal(json.seen.last?.init.headers['Content-Type'], 'application/json')

  const hujson = fakeFetch('{}')
  const policy = '{\n  // allow everything\n  "acls": [],\n}'
  await call(hujson.fetch, API_KEY, { method: 'POST', path: '/tailnet/-/acl', body: policy })
  assert.equal(hujson.seen.last?.init.headers['Content-Type'], 'application/hujson')
  assert.equal(hujson.seen.last?.init.body, policy)
})

test('call shows the response ETag when present and omits the line when absent', async () => {
  const withEtag = fakeFetch('{"acls":[]}', { etag: '"e0b2816b418"' })
  const r1 = await call(withEtag.fetch, API_KEY, { method: 'GET', path: '/tailnet/-/acl' })
  assert.equal(r1.text, 'HTTP 200\nETag: "e0b2816b418"\n{"acls":[]}')

  const noEtag = fakeFetch('{}')
  const r2 = await call(noEtag.fetch, API_KEY, { method: 'GET', path: '/tailnet/-/devices' })
  assert.equal(r2.text, 'HTTP 200\n{}')
})

test('call returns an error on 412', async () => {
  const fetch: Fetch = async () => ({ status: 412, ok: false, text: '{"message":"precondition failed"}' })
  const r = await call(fetch, API_KEY, { method: 'POST', path: '/tailnet/-/acl', body: '{}', ifMatch: '"x"' })
  assert.equal(r.isError, true)
  assert.ok(r.text.includes('HTTP 412'))
})

test('redact strips secret fields at any nesting level and leaves look-alikes intact', () => {
  const out1 = JSON.parse(transform(devices, { redact: true }))
  assert.deepEqual(out1.devices[0], { id: '1', hostname: 'a', os: 'linux', addresses: ['100.1.1.1'], tags: ['tag:t'] })

  const out2 = JSON.parse(transform('{"a":{"secret":"s","s3SecretAccessKey":"k","token":"t","ok":1}}', { redact: true }))
  assert.deepEqual(out2, { a: { ok: 1 } })

  const body = '{"authKey":"a","clientSecret":"c","accessToken":"t","keyExpiryDisabled":true,"sshHostKeys":["k"],"hostname":"h"}'
  const out3 = JSON.parse(transform(body, { redact: true }))
  assert.deepEqual(out3, { keyExpiryDisabled: true, sshHostKeys: ['k'], hostname: 'h' })

  assert.equal(transform('not json', { redact: true }), 'not json')
})

test('call with redact filters read responses while writes keep new keys intact', async () => {
  const readFetch = fakeFetch(devices)
  const r1 = await call(readFetch.fetch, API_KEY, { method: 'GET', path: '/tailnet/-/devices', redact: true })
  assert.ok(!r1.text.includes('machineKey'))
  assert.ok(!r1.text.includes('nodeKey'))
  assert.ok(!r1.text.includes('tailnetLockKey'))
  assert.ok(r1.text.includes('"hostname":"a"'))

  const writeFetch = fakeFetch('{"id":"k123","key":"tskey-auth-new-one-time-secret"}')
  const r2 = await call(writeFetch.fetch, API_KEY, { method: 'POST', path: '/tailnet/-/keys', body: {} })
  assert.ok(r2.text.includes('tskey-auth-new-one-time-secret'))
})

test('fields projection runs after redact and handles empty matches', () => {
  const out1 = JSON.parse(transform(devices, { fields: ['hostname', 'addresses'] }))
  assert.deepEqual(out1, { devices: [{ hostname: 'a', addresses: ['100.1.1.1'] }] })

  const out2 = JSON.parse(transform(devices, { redact: true, fields: ['hostname', 'nodeKey'] }))
  assert.deepEqual(out2, { devices: [{ hostname: 'a' }] })

  assert.equal(transform(devices, { fields: ['nothing'] }), '{}')
  assert.equal(transform(devices, { fields: [] }), devices)
})

test('call truncates huge responses and masks configured secrets in output and errors', async () => {
  const longFetch = fakeFetch('x'.repeat(70_000))
  const r1 = await call(longFetch.fetch, API_KEY, { method: 'GET', path: '/tailnet/-/devices' })
  assert.ok(r1.text.includes('use "fields"'))
  assert.ok(r1.text.length < 61_000)

  const echoFetch = fakeFetch(`echoed ${API_KEY}`, { etag: `"${API_KEY}"` })
  const r2 = await call(echoFetch.fetch, API_KEY, { method: 'GET', path: '/tailnet/-/devices' })
  assert.ok(!r2.text.includes(API_KEY))
  assert.equal(r2.text, 'HTTP 200\nETag: "[token]"\nechoed [token]')

  const throwFetch: Fetch = async () => {
    throw new Error(`failed with ${API_KEY}`)
  }
  const r3 = await call(throwFetch, API_KEY, { method: 'GET', path: '/tailnet/-/devices' })
  assert.deepEqual(r3, { text: 'Call failed: failed with [token]', isError: true })
})

test('call checks key before path and path before forbidden without network calls', async () => {
  const { fetch, seen } = fakeFetch('{}')

  assert.deepEqual(await call(fetch, undefined, { method: 'GET', path: '//bad' }), {
    text: OFF_TEXT['no-key'],
    isError: true,
  })
  assert.deepEqual(await call(fetch, '', { method: 'GET', path: '/x' }), {
    text: OFF_TEXT['no-key'],
    isError: true,
  })
  assert.match((await call(fetch, API_KEY, { method: 'DELETE', path: '//tailnet/-' })).text, /^Invalid path/)
  assert.match((await call(fetch, API_KEY, { method: 'DELETE', path: '/tailnet/-' })).text, /^Deleting the entire tailnet/)
  assert.equal(seen.last, undefined)
})

test('call with invalid path or forbidden delete never triggers an OAuth token exchange', async () => {
  let tokenCalls = 0
  const provider = createTokenProvider('k1:tskey-client-abc', async () => {
    tokenCalls++
    return { status: 200, ok: true, text: '{"access_token":"tskey-api-x"}' }
  })
  const { fetch, seen } = fakeFetch('{}')
  const r1 = await call(fetch, provider, { method: 'GET', path: '//bad' })
  const r2 = await call(fetch, provider, { method: 'DELETE', path: '/tailnet/-' })
  assert.equal(r1.isError, true)
  assert.equal(r2.isError, true)
  assert.equal(tokenCalls, 0)
  assert.equal(seen.last, undefined)
})

test('call refreshes OAuth token once on 401 and does not retry API keys on 401', async () => {
  let oauthCalls = 0
  let apiCalls = 0
  const seenAuthHeaders: string[] = []

  const unifiedFetch: Fetch = async (url, init) => {
    if (url === OAUTH_TOKEN_URL) {
      oauthCalls++
      return {
        status: 200,
        ok: true,
        text: JSON.stringify({ access_token: `tskey-api-oauth-${oauthCalls}`, expires_in: 3600 }),
      }
    }
    apiCalls++
    seenAuthHeaders.push(init.headers.Authorization ?? '')
    if (apiCalls === 1) return { status: 401, ok: false, text: '{"message":"expired"}' }
    return { status: 200, ok: true, text: '{"ok":true}' }
  }

  const provider = createTokenProvider('k1:tskey-client-secret', unifiedFetch)
  const res = await call(unifiedFetch, provider, { method: 'GET', path: '/tailnet/-/devices' })
  assert.equal(res.isError, false)
  assert.equal(oauthCalls, 2)
  assert.equal(apiCalls, 2)
  assert.deepEqual(seenAuthHeaders, ['Bearer tskey-api-oauth-1', 'Bearer tskey-api-oauth-2'])

  // Persistent 401 stops after 1 retry.
  let persistentApiCalls = 0
  const always401: Fetch = async url => {
    if (url === OAUTH_TOKEN_URL) {
      oauthCalls++
      return { status: 200, ok: true, text: JSON.stringify({ access_token: `tskey-api-oauth-${oauthCalls}` }) }
    }
    persistentApiCalls++
    return { status: 401, ok: false, text: '{"message":"unauthorized"}' }
  }
  const provider2 = createTokenProvider('k1:tskey-client-secret', always401)
  const r2 = await call(always401, provider2, { method: 'GET', path: '/tailnet/-/devices' })
  assert.equal(r2.isError, true)
  assert.equal(persistentApiCalls, 2)

  // Static API key 401 never retries.
  let staticCalls = 0
  const staticFetch: Fetch = async () => {
    staticCalls++
    return { status: 401, ok: false, text: '{"message":"bad key"}' }
  }
  const r3 = await call(staticFetch, API_KEY, { method: 'GET', path: '/tailnet/-/devices' })
  assert.equal(r3.isError, true)
  assert.equal(staticCalls, 1)
})

test('buildInit and format helpers preserve expected headers and truncation', () => {
  const json = buildInit({ method: 'POST', path: '/x', body: '{"a":1}' }, API_KEY)
  assert.equal(json.headers['Content-Type'], 'application/json')
  const hujson = buildInit({ method: 'POST', path: '/x', body: '{"a":1,}' }, API_KEY)
  assert.equal(hujson.headers['Content-Type'], 'application/hujson')

  const noBody = buildInit({ method: 'GET', path: '/x', ifMatch: 'x' }, API_KEY)
  assert.equal(noBody.headers['Content-Type'], undefined)
  assert.equal(noBody.headers['If-Match'], 'x')

  const ok = format({ status: 200, ok: true, text: 'hi', headers: { etag: '"e"' } }, { method: 'GET', path: '/x' })
  assert.deepEqual(ok, { text: 'HTTP 200\nETag: "e"\nhi', isError: false })
  const long = format({ status: 200, ok: true, text: 'a'.repeat(60_001) }, { method: 'GET', path: '/x' })
  assert.equal(long.text, `HTTP 200\n${'a'.repeat(60_000)}\n…(truncated; use "fields" to request less)`)
})

for (const [group, paths] of Object.entries(REJECTED_GROUPS)) {
  test(`buildUrl refuses ${group}`, () => {
    for (const path of paths) {
      assert.equal(buildUrl(path), undefined, JSON.stringify(path))
    }
  })
}

test('buildUrl maps every accepted path and preserves normalized pathname', () => {
  for (const path of ACCEPTED) {
    assert.equal(buildUrl(path), urlOf(path), path)
  }
  for (const path of [...REJECTED, ...ACCEPTED]) {
    const url = buildUrl(path)
    if (url === undefined) continue
    assert.equal(new URL(url).pathname, '/api/v2' + String(path).split('?')[0], JSON.stringify(path))
  }
})

test('call never fetches rejected paths or whole-tailnet deletes and sends allowed paths', async () => {
  const { fetch: rejectedFetch, seen } = fakeFetch('{}')
  for (const path of REJECTED) {
    for (const method of ['DELETE', 'GET', 'POST']) {
      const r = await call(rejectedFetch, API_KEY, { method, path })
      assert.deepEqual(r, { text: invalidPathText(path), isError: true }, `${method} ${JSON.stringify(path)}`)
    }
  }
  assert.equal(seen.last, undefined)

  for (const path of TAILNET_DELETES) {
    assert.ok(forbidden('DELETE', path), path)
    const r = await call(rejectedFetch, API_KEY, { method: 'DELETE', path })
    assert.equal(r.isError, true)
    assert.match(r.text, /^Deleting the entire tailnet/)
  }
  assert.equal(seen.last, undefined)

  for (const path of ACCEPTED) {
    const ok = fakeFetch('{}')
    const r = await call(ok.fetch, API_KEY, { method: 'GET', path })
    assert.equal(r.isError, false, path)
    assert.equal(ok.seen.last?.url, urlOf(path))
  }

  for (const path of ALLOWED_DELETES) {
    assert.equal(forbidden('DELETE', path), undefined, path)
    const ok = fakeFetch('{}')
    const r = await call(ok.fetch, API_KEY, { method: 'DELETE', path })
    assert.equal(r.isError, false, path)
    assert.equal(ok.seen.last?.url, urlOf(path))
    assert.equal(ok.seen.last?.init.method, 'DELETE')
  }
})

test('nodeFetch sets redirect: manual, passes AbortSignal, and extracts ETag', async () => {
  let seenInit: RequestInit | undefined
  const fakeGlobalFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seenInit = init
    return new Response('{"ok":true}', { status: 302, headers: { etag: '"e1"', location: 'https://evil.example/' } })
  }) as typeof fetch

  const res = await nodeFetch('https://api.tailscale.com/api/v2/tailnet/-/devices', { method: 'GET', headers: {} }, fakeGlobalFetch)
  assert.equal(seenInit?.redirect, 'manual')
  assert.ok(seenInit?.signal instanceof AbortSignal)
  assert.equal(res.status, 302)
  assert.equal(res.headers?.etag, '"e1"')
})
