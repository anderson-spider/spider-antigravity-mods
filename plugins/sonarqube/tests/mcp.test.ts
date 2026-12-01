import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SERVER_VERSION, folderOf, server, type CallContext } from '../server/mcp.ts'
import { SPECS } from '../server/tools.ts'
import { expect, test } from './expect.ts'

function session(opts: { reply?: (name: string) => Promise<{ text: string; isError?: true }> } = {}) {
  const out: Record<string, unknown>[] = []
  const calls: { name: string; input: Record<string, unknown>; context: CallContext }[] = []
  const mcp = server({
    write: (line) => out.push(JSON.parse(line) as Record<string, unknown>),
    call: async (name, input, context) => {
      calls.push({ name, input, context })
      return opts.reply ? opts.reply(name) : { text: `ran ${name}` }
    },
    rootsTimeoutMs: 1_000,
  })
  const send = (message: Record<string, unknown>) => mcp.receive(JSON.stringify({ jsonrpc: '2.0', ...message }))
  return { out, calls, send }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

test('initialize answers the tools capability with plugin.json version, and tools/list lists the eight read-only tools with their schemas', async () => {
  const manifestVersion = (JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')) as { version: string }).version
  expect(SERVER_VERSION).toBe(manifestVersion)

  const { out, send } = session()
  await send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } })
  await send({ method: 'notifications/initialized' })
  await send({ id: 2, method: 'tools/list' })
  await send({ id: 3, method: 'ping' })

  expect(out[0]).toEqual({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'sonarqube', version: SERVER_VERSION } } })
  const tools = (out[1]?.result as { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] }).tools
  expect(tools.map((t) => t.name)).toEqual([
    'sonarqube_quality_gate',
    'sonarqube_measures',
    'sonarqube_file_measures',
    'sonarqube_issues',
    'sonarqube_issue',
    'sonarqube_rule',
    'sonarqube_hotspots',
    'sonarqube_branches',
  ])
  expect(tools[0]?.inputSchema).toEqual(SPECS[0]?.inputSchema)
  for (const tool of tools) {
    expect(tool.inputSchema.properties.environment, tool.name).toEqual({
      type: 'string',
      enum: ['prod', 'stage'],
      description: 'prod (default) or stage.',
    })
  }
  expect(out[2]).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
  expect(out).toHaveLength(3)
})

test('a call answers its text as content, an error with isError, and an unknown tool or method is refused', async () => {
  const { out, calls, send } = session({ reply: async (name) => (name === 'sonarqube_rule' ? { text: 'nope', isError: true } : { text: 'ok' }) })
  await send({ id: 1, method: 'initialize', params: { capabilities: {} } })
  await send({ id: 2, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: { projectKey: 'app' } } })
  await send({ id: 3, method: 'tools/call', params: { name: 'sonarqube_rule', arguments: { ruleKey: 'r1' } } })
  await send({ id: 4, method: 'tools/call', params: { name: 'sonarqube_api', arguments: {} } })
  await send({ id: 5, method: 'server/discover' })
  await settle()

  expect(calls.map((c) => [c.name, c.input])).toEqual([
    ['sonarqube_quality_gate', { projectKey: 'app' }],
    ['sonarqube_rule', { ruleKey: 'r1' }],
  ])
  const by = (id: number) => out.find((m) => m.id === id)
  expect(by(2)?.result).toEqual({ content: [{ type: 'text', text: 'ok' }] })
  expect(by(3)?.result).toEqual({ content: [{ type: 'text', text: 'nope' }], isError: true })
  expect(by(4)?.error).toMatchObject({ code: -32602 })
  expect(by(5)?.error).toMatchObject({ code: -32601 })
})

test('a call that throws still answers, as an error that leaks no detail', async () => {
  const { out, send } = session({ reply: async () => { throw new Error('secret detail') } })
  await send({ id: 1, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: {} } })
  await settle()
  const result = out.find((m) => m.id === 1)?.result as { content: { text: string }[]; isError: true }
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).not.toContain('secret')
})

test("the session's folder comes from the client's roots, asked once and again after they change", async () => {
  const { out, calls, send } = session()
  await send({ id: 1, method: 'initialize', params: { capabilities: { roots: { listChanged: true } } } })
  const call = (id: number) => send({ id, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: {} } })
  const answerRoots = async (path: string) => {
    await settle()
    const asked = out.filter((m) => m.method === 'roots/list').at(-1)!
    await send({ id: asked.id, result: { roots: [{ uri: `file://${path}` }] } })
    await settle()
  }

  void call(2)
  await answerRoots('/work/app')
  void call(3)
  await settle()
  await send({ method: 'notifications/roots/list_changed' })
  void call(4)
  await answerRoots('/work/app%20two')

  expect(calls.map((c) => c.context.cwd)).toEqual(['/work/app', '/work/app', '/work/app two'])
  expect(out.filter((m) => m.method === 'roots/list')).toHaveLength(2)
})

test('non-object JSON lines return Invalid Request and clearing roots resets cwd without spamming roots/list', async () => {
  const { out, calls, send } = session()
  await send({ id: 1, method: 'initialize', params: { capabilities: { roots: { listChanged: true } } } })
  const raw = server({
    write: (line) => out.push(JSON.parse(line) as Record<string, unknown>),
    call: async () => ({ text: 'ok' }),
  })
  await raw.receive('null')
  await raw.receive('[]')
  await raw.receive('42')
  expect(out.filter((m) => (m.error as { code?: number } | undefined)?.code === -32600)).toHaveLength(3)

  const answerRoots = async (roots: { uri: string }[]) => {
    await settle()
    const asked = out.filter((m) => m.method === 'roots/list').at(-1)!
    await send({ id: asked.id, result: { roots } })
    await settle()
  }
  void send({ id: 2, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: {} } })
  await answerRoots([{ uri: 'file:///work/app' }])
  await send({ method: 'notifications/roots/list_changed' })
  void send({ id: 3, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: {} } })
  await answerRoots([])
  void send({ id: 4, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: {} } })
  await settle()

  expect(calls.map((c) => c.context.cwd)).toEqual(['/work/app', undefined, undefined])
  expect(out.filter((m) => m.method === 'roots/list')).toHaveLength(2)
})

test('folderOf reads the first file root and nothing else', () => {
  expect(folderOf({ roots: [{ uri: 'file:///a/b%20c' }, { uri: 'file:///d' }] })).toBe('/a/b c')
  for (const bad of [undefined, {}, { roots: [] }, { roots: [{ uri: 'https://x' }] }, { roots: [{}] }]) expect(folderOf(bad)).toBeUndefined()
})

test('node runs server/main.ts over stdio, handles placeholders, precedence, cwd validation, and prod/stage isolation', async () => {
  const main = fileURLToPath(new URL('../server/main.ts', import.meta.url))
  const root = mkdtempSync(join(tmpdir(), 'sonarqube-mcp-test-'))
  const workDir = join(root, 'work')
  try {
    mkdirSync(workDir, { recursive: true })

    const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.includes('SONAR')))
    const runSession = async (extraEnv: Record<string, string>, requests: string[], expectedLines: number) => {
      const child = spawn(process.execPath, [main], {
        cwd: workDir,
        env: { ...baseEnv, ...extraEnv },
        stdio: ['pipe', 'pipe', 'inherit'],
      })
      const lines: string[] = []
      let buffer = ''
      const ready = new Promise<void>((resolve) => {
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          buffer += chunk
          const parts = buffer.split('\n')
          buffer = parts.pop() ?? ''
          lines.push(...parts.filter(Boolean))
          if (lines.length >= expectedLines) resolve()
        })
      })
      for (const req of requests) child.stdin.write(`${req}\n`)
      await ready
      child.kill()
      return lines.map((l) => JSON.parse(l) as { id?: number | null; result?: unknown; error?: { code?: number } })
    }

    // 1. Unexpanded placeholders alone return unconfigured error; initialize reports SERVER_VERSION; relative cwd fails.
    const unconfigured = await runSession(
      { SONARQUBE_URL: '${SONARQUBE_URL}', SONARQUBE_TOKEN: '${SONARQUBE_TOKEN}' },
      [
        'null',
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: { cwd: 'relative/path' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'sonarqube_quality_gate', arguments: { projectKey: 'app' } } }),
      ],
      5,
    )
    const byId = (list: typeof unconfigured, id: number) => list.find((m) => m.id === id)
    expect(unconfigured[0]?.error?.code).toBe(-32600)
    expect((byId(unconfigured, 1)?.result as { serverInfo: { version: string } }).serverInfo.version).toBe(SERVER_VERSION)
    expect((byId(unconfigured, 2)?.result as { tools: { name: string }[] }).tools).toHaveLength(8)
    expect((byId(unconfigured, 3)?.result as { isError: boolean; content: { text: string }[] }).content[0]?.text).toBe(
      'cwd must be an absolute directory path.',
    )
    const noConfigErr = byId(unconfigured, 4)?.result as { isError: boolean; content: { text: string }[] }
    expect(noConfigErr.isError).toBe(true)
    expect(noConfigErr.content[0]?.text).toContain("Configure SONARQUBE_URL and SONARQUBE_TOKEN in Antigravity's plugin settings")

    // 2. Unexpanded placeholders fall back cleanly to SONAR_URL / SONAR_TOKEN; stage only reads STAGE_*.
    const fallbackSession = await runSession(
      {
        SONARQUBE_URL: '${SONARQUBE_URL}',
        SONARQUBE_TOKEN: '${SONARQUBE_TOKEN}',
        SONAR_URL: 'http://insecure.test',
        SONAR_TOKEN: 'squ_fallback',
      },
      [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sonarqube_rule', arguments: { ruleKey: 'ts:S1' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sonarqube_rule', arguments: { ruleKey: 'ts:S1', environment: 'stage' } } }),
      ],
      3,
    )
    const fallbackErr = byId(fallbackSession, 2)?.result as { isError: boolean; content: { text: string }[] }
    expect(fallbackErr.isError).toBe(true)
    expect(fallbackErr.content[0]?.text).toContain('The SonarQube url must be an https address')

    const stageMissingErr = byId(fallbackSession, 3)?.result as { isError: boolean; content: { text: string }[] }
    expect(stageMissingErr.isError).toBe(true)
    expect(stageMissingErr.content[0]?.text).toContain('No stage SonarQube server is configured')

    // 3. SONARQUBE_* takes precedence over SONAR_*, STAGE_SONARQUBE_* takes precedence over STAGE_SONAR_*,
    //    prod ignores stage env, and invalid environment fails fast.
    const precedenceSession = await runSession(
      {
        SONARQUBE_URL: 'http://prod-primary.test',
        SONARQUBE_TOKEN: 'squ_prod',
        SONAR_URL: 'https://prod-fallback.test',
        SONAR_TOKEN: 'squ_prod_fb',
        STAGE_SONARQUBE_URL: 'http://stage-primary.test',
        STAGE_SONARQUBE_TOKEN: 'squ_stage',
        STAGE_SONAR_URL: 'https://stage-fallback.test',
        STAGE_SONAR_TOKEN: 'squ_stage_fb',
      },
      [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sonarqube_rule', arguments: { ruleKey: 'ts:S1', environment: 'prod' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sonarqube_rule', arguments: { ruleKey: 'ts:S1', environment: 'stage' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'sonarqube_rule', arguments: { ruleKey: 'ts:S1', environment: 'dev' } } }),
      ],
      4,
    )
    const prodPrimaryErr = byId(precedenceSession, 2)?.result as { isError: boolean; content: { text: string }[] }
    expect(prodPrimaryErr.isError).toBe(true)
    expect(prodPrimaryErr.content[0]?.text).toContain('The SonarQube url must be an https address')

    const stagePrimaryErr = byId(precedenceSession, 3)?.result as { isError: boolean; content: { text: string }[] }
    expect(stagePrimaryErr.isError).toBe(true)
    expect(stagePrimaryErr.content[0]?.text).toContain('The stage SonarQube url must be an https address')

    const badEnvErr = byId(precedenceSession, 4)?.result as { isError: boolean; content: { text: string }[] }
    expect(badEnvErr.isError).toBe(true)
    expect(badEnvErr.content[0]?.text).toContain('environment takes prod, stage; got dev.')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
