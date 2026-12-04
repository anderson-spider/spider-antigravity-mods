import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createTokenProvider } from '../server/access.ts'
import type { Fetch } from '../server/api.ts'
import { PROTOCOL, SERVER_VERSION, server } from '../server/mcp.ts'
import { SPECS, runTool } from '../server/tools.ts'

function readManifestVersion(): string {
  const raw = readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')
  return (JSON.parse(raw) as { version: string }).version
}

test('mcp server handles initialize, ping, tools/list, and tools/call', async () => {
  const sent: Array<Record<string, unknown>> = []
  const logs: string[] = []
  const fakeFetch: Fetch = async (url, init) => {
    return {
      status: 200,
      ok: true,
      text: JSON.stringify({ url, method: init.method, devices: [{ id: '1', nodeKey: 'secret-nk' }] }),
      headers: { etag: '"v1"' },
    }
  }
  const auth = createTokenProvider('tskey-api-test-key', fakeFetch)

  const mcp = server({
    write: line => sent.push(JSON.parse(line) as Record<string, unknown>),
    log: text => logs.push(text),
    call: (name, input) => runTool(name, input, { fetch: fakeFetch, auth }),
  })

  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }))
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }))
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }))
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }))
  await mcp.receive(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'tailscale_get', arguments: { path: '/tailnet/-/devices', fields: ['id', 'nodeKey'] } },
    }),
  )
  await mcp.receive(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'tailscale_write', arguments: { method: 'GET', path: '/tailnet/-/devices' } },
    }),
  )

  assert.equal(SERVER_VERSION, readManifestVersion())
  assert.deepEqual(sent[0], {
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'tailscale', version: SERVER_VERSION },
    },
  })
  assert.equal((sent[1]?.result as { protocolVersion: string }).protocolVersion, PROTOCOL)
  assert.deepEqual(sent[2], { jsonrpc: '2.0', id: 3, result: {} })

  const tools = (sent[3]?.result as { tools: Array<{ name: string; annotations?: Record<string, boolean> }> }).tools
  assert.equal(tools.length, SPECS.length)
  assert.deepEqual(
    tools.map(t => t.name),
    ['tailscale_get', 'tailscale_write'],
  )
  assert.equal(tools[0]?.annotations?.readOnlyHint, true)
  assert.equal(tools[1]?.annotations?.destructiveHint, true)

  const readCall = sent[4]?.result as { content: Array<{ text: string }>; isError?: boolean }
  assert.equal(readCall.isError, undefined)
  assert.ok(!readCall.content[0]!.text.includes('secret-nk'))
  assert.ok(readCall.content[0]!.text.includes('"id":"1"'))

  const invalidMethodCall = sent[5]?.result as { content: Array<{ text: string }>; isError?: boolean }
  assert.equal(invalidMethodCall.isError, true)
  assert.match(invalidMethodCall.content[0]!.text, /^Invalid method: GET/)
  assert.equal(logs.length, 0)
})

test('mcp server handles protocol errors, notifications, blank lines, and unexpected throws', async () => {
  const sent: Array<Record<string, unknown>> = []
  const logs: string[] = []
  const mcp = server({
    write: line => sent.push(JSON.parse(line) as Record<string, unknown>),
    log: text => logs.push(text),
    call: async () => {
      throw new Error('boom')
    },
  })

  await mcp.receive('   ')
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  await mcp.receive('{bad json')
  await mcp.receive('[]')
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'unknown/method' }))
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'missing_tool' } }))
  await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tailscale_get', arguments: {} } }))

  assert.equal(sent.length, 5)
  assert.deepEqual(sent[0], { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  assert.deepEqual(sent[1], { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
  assert.deepEqual(sent[2], { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: unknown/method' } })
  assert.deepEqual(sent[3], { jsonrpc: '2.0', id: 2, error: { code: -32602, message: 'Unknown tool: missing_tool' } })
  assert.equal((sent[4]?.result as { isError: boolean }).isError, true)
  assert.equal(logs.length, 1)
  assert.match(logs[0]!, /tailscale_get failed:/)
})
