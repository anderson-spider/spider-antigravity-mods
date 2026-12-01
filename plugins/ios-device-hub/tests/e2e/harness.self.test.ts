import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  ENV_CAPTURE_ENV_VARS,
  ENV_FAULT_FILE,
  ENV_LOG_FILE,
  ENV_STATE_FILE,
  crc32,
  versionToNumber,
  type FakeSimDevice,
  type FakeSimDeviceType,
  type FakeSimPair,
  type FakeSimRuntime,
} from './fake-xcrun.ts'
import {
  assertToolError,
  createFakeSimEnv,
  hasServerEntrypoint,
  parseToolResult,
  requireServerOrSkip,
  startMcpServer,
  type FakeSimEnv,
} from './harness.ts'

interface ExecOutput {
  exitCode: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function execShim(
  env: FakeSimEnv,
  bin: 'xcrun' | 'open',
  args: string[],
  opts: { cwd?: string; extraEnv?: Record<string, string | undefined>; timeoutMs?: number } = {},
): Promise<ExecOutput> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      [ENV_STATE_FILE]: env.stateFilePath,
      [ENV_FAULT_FILE]: env.faultConfigPath,
      [ENV_LOG_FILE]: env.commandLogPath,
      PATH: process.env.PATH ? `${env.shimDir}${path.delimiter}${process.env.PATH}` : env.shimDir,
    }
    if (env.captureEnvKeys.length > 0) {
      childEnv[ENV_CAPTURE_ENV_VARS] = JSON.stringify(env.captureEnvKeys)
    }
    if (opts.extraEnv) {
      for (const [k, v] of Object.entries(opts.extraEnv)) {
        if (v === undefined) delete childEnv[k]
        else childEnv[k] = v
      }
    }

    const child = spawn(bin, args, {
      cwd: opts.cwd ?? env.rootDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    let timer: NodeJS.Timeout | undefined
    if (opts.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, opts.timeoutMs)
      timer.unref()
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      reject(err)
    })
    child.on('exit', (exitCode, signal) => {
      if (timer) clearTimeout(timer)
      resolve({ exitCode, signal, stdout, stderr, timedOut })
    })
  })
}

function verifyValidPng(buf: Buffer): void {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.length >= 8 + 12 * 3, `PNG buffer too short: ${buf.length}`)
  assert.deepEqual(buf.subarray(0, 8), sig, 'Missing PNG 8-byte signature')

  const chunks: string[] = []
  let offset = 8
  while (offset < buf.length) {
    assert.ok(offset + 12 <= buf.length, `Truncated PNG chunk header at ${offset}`)
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const dataStart = offset + 8
    const dataEnd = dataStart + len
    assert.ok(dataEnd + 4 <= buf.length, `Truncated PNG chunk data for ${type}`)
    const expectedCrc = buf.readUInt32BE(dataEnd)
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd))
    assert.equal(actualCrc, expectedCrc, `Invalid CRC32 for chunk ${type}`)
    chunks.push(type)
    offset = dataEnd + 4
    if (type === 'IEND') break
  }

  assert.equal(offset, buf.length, 'Trailing bytes after IEND chunk')
  assert.deepEqual(chunks, ['IHDR', 'IDAT', 'IEND'])
}

async function writeMockMcpServer(dir: string): Promise<string> {
  const serverFile = path.join(dir, 'mock-mcp-server.mjs')
  const script = `
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const dataDirArg = process.argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length) ?? null

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n')
}

let rootsSupported = false
const pendingClientRequests = new Map()
let nextServerReqId = 1

function requestRoots() {
  const id = 'srv-' + (nextServerReqId++)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingClientRequests.delete(id)
      reject(new Error('roots/list timeout'))
    }, 3000)
    pendingClientRequests.set(id, { resolve, reject, timer })
    send({ id, method: 'roots/list', params: {} })
  })
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    send({ id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }

  if ((msg.id !== undefined && msg.id !== null) && !msg.method && pendingClientRequests.has(msg.id)) {
    const waiter = pendingClientRequests.get(msg.id)
    pendingClientRequests.delete(msg.id)
    clearTimeout(waiter.timer)
    waiter.resolve(msg.result)
    return
  }

  if (msg.id === undefined || msg.id === null) {
    return
  }

  const id = msg.id
  const method = msg.method
  const params = msg.params ?? {}

  if (method === 'initialize') {
    rootsSupported = Boolean(params.capabilities && params.capabilities.roots)
    send({
      id,
      result: {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'mock-ios-device-hub', version: '0.1.0-test' },
      },
    })
    return
  }

  if (method === 'ping') {
    send({ id, result: {} })
    return
  }

  if (method === 'tools/list') {
    send({
      id,
      result: {
        tools: [
          {
            name: 'mock_echo',
            description: 'Echoes args and dataDir',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'mock_progress',
            description: 'Emits progress notifications',
            inputSchema: { type: 'object', properties: { delayMs: { type: 'number' }, label: { type: 'string' } } },
          },
          {
            name: 'mock_error',
            description: 'Returns tool error',
            inputSchema: { type: 'object', properties: { useBracketOnly: { type: 'boolean' } } },
          },
          {
            name: 'mock_run_xcrun',
            description: 'Invokes xcrun from PATH',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'mock_roots',
            description: 'Requests roots/list from client',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    })
    return
  }

  if (method === 'resources/list') {
    send({
      id,
      result: {
        resources: [
          {
            uri: 'ui://ios-device-hub/app.html',
            name: 'iOS Device Hub UI',
            mimeType: 'text/html;profile=mcp-app',
          },
        ],
      },
    })
    return
  }

  if (method === 'resources/read') {
    if (params.uri !== 'ui://ios-device-hub/app.html') {
      send({ id, error: { code: -32602, message: 'Unknown resource' } })
      return
    }
    send({
      id,
      result: {
        contents: [{ uri: params.uri, mimeType: 'text/html;profile=mcp-app', text: '<html><body>ok</body></html>' }],
      },
    })
    return
  }

  if (method === 'tools/call') {
    const name = params.name
    const args = params.arguments ?? {}
    const token = params._meta && params._meta.progressToken

    void (async () => {
      if (name === 'mock_echo') {
        send({
          id,
          result: {
            content: [{ type: 'text', text: 'ok:' + JSON.stringify(args) }],
            structuredContent: { dataDir: dataDirArg, args },
          },
        })
        return
      }

      if (name === 'mock_progress') {
        const delayMs = typeof args.delayMs === 'number' ? args.delayMs : 20
        const label = typeof args.label === 'string' ? args.label : 'step'
        for (let step = 1; step <= 3; step += 1) {
          if (token !== undefined) {
            send({
              method: 'notifications/progress',
              params: { progressToken: token, progress: step, total: 3, message: label + '-' + step },
            })
          }
          await new Promise((r) => setTimeout(r, delayMs))
        }
        send({
          id,
          result: {
            content: [{ type: 'text', text: 'done:' + label }],
            structuredContent: { label, steps: 3 },
          },
        })
        return
      }

      if (name === 'mock_error') {
        if (args.useBracketOnly) {
          send({
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: '[INVALID_IDENTIFIER] Simulator not found' }],
            },
          })
          return
        }
        send({
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: '[INVALID_STATE] Simulator is already Booted' }],
            structuredContent: { code: 'INVALID_STATE', udid: '1111' },
          },
        })
        return
      }

      if (name === 'mock_run_xcrun') {
        try {
          const res = await execFileAsync('xcrun', ['simctl', 'list', '--json', 'runtimes'])
          const parsed = JSON.parse(res.stdout)
          send({
            id,
            result: {
              content: [{ type: 'text', text: 'runtimes:' + parsed.runtimes.length }],
              structuredContent: { count: parsed.runtimes.length },
            },
          })
        } catch (err) {
          send({
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: '[UNSUPPORTED_PLATFORM] ' + String(err) }],
              structuredContent: { code: 'UNSUPPORTED_PLATFORM' },
            },
          })
        }
        return
      }

      if (name === 'mock_roots') {
        if (!rootsSupported) {
          send({
            id,
            result: {
              content: [{ type: 'text', text: 'no-roots' }],
              structuredContent: { roots: [] },
            },
          })
          return
        }
        const rootsRes = await requestRoots()
        send({
          id,
          result: {
            content: [{ type: 'text', text: 'roots:' + rootsRes.roots.length }],
            structuredContent: rootsRes,
          },
        })
        return
      }

      send({ id, error: { code: -32602, message: 'Unknown tool: ' + name } })
    })()
    return
  }

  send({ id, error: { code: -32601, message: 'Method not found: ' + method } })
})
`
  await fsp.writeFile(serverFile, script, 'utf8')
  return serverFile
}

describe('E2E-M1 fake-xcrun and open PATH shims', () => {
  it('supports xcrun --version, --find simctl, and unknown utility error', async () => {
    const env = await createFakeSimEnv()
    try {
      const ver = await execShim(env, 'xcrun', ['--version'])
      assert.equal(ver.exitCode, 0)
      assert.match(ver.stdout, /xcrun version 72/)

      const find = await execShim(env, 'xcrun', ['--find', 'simctl'])
      assert.equal(find.exitCode, 0)
      assert.match(find.stdout, /simctl/)

      const unknown = await execShim(env, 'xcrun', ['nonexistent-tool'])
      assert.equal(unknown.exitCode, 72)
      assert.match(unknown.stderr, /unable to find utility/)
    } finally {
      await env.cleanup()
    }
  })

  it('lists full JSON, sections, available filter, and search query with realistic seed data', async () => {
    const env = await createFakeSimEnv()
    try {
      const full = await execShim(env, 'xcrun', ['simctl', 'list', '--json'])
      assert.equal(full.exitCode, 0)
      const data = JSON.parse(full.stdout) as {
        devicetypes: FakeSimDeviceType[]
        runtimes: FakeSimRuntime[]
        devices: Record<string, FakeSimDevice[]>
        pairs: Record<string, unknown>
      }
      assert.deepEqual(Object.keys(data).sort(), ['devices', 'devicetypes', 'pairs', 'runtimes'])

      const families = new Set(data.devicetypes.map((dt) => dt.productFamily))
      assert.deepEqual([...families].sort(), ['Apple TV', 'Apple Vision', 'Apple Watch', 'iPad', 'iPhone'])
      assert.ok(data.runtimes.some((r) => r.name === 'iOS 26.4' && r.isAvailable))
      assert.ok(data.runtimes.some((r) => r.name === 'iOS 26.5' && r.isAvailable))
      assert.ok(data.runtimes.some((r) => r.name === 'iOS 27.0' && r.isAvailable))
      assert.ok(data.runtimes.some((r) => !r.isAvailable))

      const allDevices = Object.values(data.devices).flat()
      assert.ok(allDevices.some((d) => d.state === 'Booted'))
      assert.ok(allDevices.some((d) => d.state === 'Shutdown'))
      assert.ok(allDevices.some((d) => d.state === 'Creating'))
      assert.ok(allDevices.some((d) => !d.isAvailable))
      assert.equal(allDevices.filter((d) => d.name === 'Shared Test iPhone').length, 2)

      const runtimesAvail = await execShim(env, 'xcrun', ['simctl', 'list', '-j', 'runtimes', 'available'])
      assert.equal(runtimesAvail.exitCode, 0)
      const rtJson = JSON.parse(runtimesAvail.stdout) as { runtimes: FakeSimRuntime[] }
      assert.deepEqual(Object.keys(rtJson), ['runtimes'])
      assert.ok(rtJson.runtimes.every((r) => r.isAvailable))

      const devicesQuery = await execShim(env, 'xcrun', ['simctl', 'list', '--json', 'devices', 'iPhone 18'])
      assert.equal(devicesQuery.exitCode, 0)
      const dqJson = JSON.parse(devicesQuery.stdout) as { devices: Record<string, FakeSimDevice[]> }
      const matched = Object.values(dqJson.devices).flat()
      assert.equal(matched.length, 1)
      assert.equal(matched[0]?.name, 'iPhone 18 Pro')
    } finally {
      await env.cleanup()
    }
  })

  it('creates simulators with short/full IDs, defaults to newest runtime, allows duplicates, and validates exits 145/146/147', async () => {
    const env = await createFakeSimEnv()
    try {
      const c1 = await execShim(env, 'xcrun', ['simctl', 'create', 'CI Runner', 'iPhone 17'])
      assert.equal(c1.exitCode, 0)
      const udid1 = c1.stdout.trim()
      assert.match(udid1, /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/)

      const c2 = await execShim(env, 'xcrun', [
        'simctl',
        'create',
        'CI Runner',
        'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
      ])
      assert.equal(c2.exitCode, 0)
      const udid2 = c2.stdout.trim()
      assert.notEqual(udid1, udid2)

      const state = await env.getState()
      const ios27Devices = state.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0'] ?? []
      assert.equal(ios27Devices.filter((d) => d.name === 'CI Runner').length, 2)

      const badRt = await execShim(env, 'xcrun', ['simctl', 'create', 'Bad RT', 'iPhone 16', 'iOS 18.0'])
      assert.equal(badRt.exitCode, 145)
      assert.match(badRt.stderr, /Invalid runtime/)

      const badDt = await execShim(env, 'xcrun', ['simctl', 'create', 'Bad DT', 'iPhone 99', 'iOS 26.4'])
      assert.equal(badDt.exitCode, 146)
      assert.match(badDt.stderr, /Invalid device type/)

      const incompatible = await execShim(env, 'xcrun', ['simctl', 'create', 'Too Old', 'iPhone 18 Pro', 'iOS 26.4'])
      assert.equal(incompatible.exitCode, 147)
      assert.match(incompatible.stderr, /SimError, code=403/)
    } finally {
      await env.cleanup()
    }
  })

  it('handles boot, bootstatus streaming + -b, shutdown, erase, rename, and delete transitions & error codes', async () => {
    const env = await createFakeSimEnv()
    try {
      const targetUdid = '22222222-2222-4222-8222-222222222201' // iPhone 17 Pro, Shutdown

      // boot & already booted (149)
      const bootOk = await execShim(env, 'xcrun', ['simctl', 'boot', targetUdid, '--arch=arm64'])
      assert.equal(bootOk.exitCode, 0)
      const bootDup = await execShim(env, 'xcrun', ['simctl', 'boot', targetUdid])
      assert.equal(bootDup.exitCode, 149)
      assert.match(bootDup.stderr, /code=405/)

      const bootMissing = await execShim(env, 'xcrun', ['simctl', 'boot', '00000000-0000-0000-0000-000000000000'])
      assert.equal(bootMissing.exitCode, 148)

      // bootstatus streaming
      const bs = await execShim(env, 'xcrun', ['simctl', 'bootstatus', targetUdid])
      assert.equal(bs.exitCode, 0)
      assert.match(bs.stdout, /Status=2/)
      assert.match(bs.stdout, /Status=4/)
      assert.match(bs.stdout, /Status=4294967295, isTerminal=YES/)

      // erase rejected while Booted (149)
      const eraseBooted = await execShim(env, 'xcrun', ['simctl', 'erase', targetUdid])
      assert.equal(eraseBooted.exitCode, 149)

      // rename
      const renamed = await execShim(env, 'xcrun', ['simctl', 'rename', targetUdid, 'Golden Pro'])
      assert.equal(renamed.exitCode, 0)
      let state = await env.getState()
      assert.ok(Object.values(state.devices).flat().some((d) => d.udid === targetUdid && d.name === 'Golden Pro'))

      // shutdown single & already shutdown (149) & shutdown all + shutdown booted silent no-op
      const sdOk = await execShim(env, 'xcrun', ['simctl', 'shutdown', targetUdid])
      assert.equal(sdOk.exitCode, 0)
      const sdDup = await execShim(env, 'xcrun', ['simctl', 'shutdown', targetUdid])
      assert.equal(sdDup.exitCode, 149)

      const sdAll = await execShim(env, 'xcrun', ['simctl', 'shutdown', 'all'])
      assert.equal(sdAll.exitCode, 0)
      const sdBootedNoop = await execShim(env, 'xcrun', ['simctl', 'shutdown', 'booted'])
      assert.equal(sdBootedNoop.exitCode, 0)
      assert.equal(sdBootedNoop.stdout, '')
      assert.equal(sdBootedNoop.stderr, '')

      const bootBootedNone = await execShim(env, 'xcrun', ['simctl', 'boot', 'booted'])
      assert.equal(bootBootedNone.exitCode, 148)

      // bootstatus -b boots Shutdown simulator
      const bsBoot = await execShim(env, 'xcrun', ['simctl', 'bootstatus', targetUdid, '-b'])
      assert.equal(bsBoot.exitCode, 0)
      state = await env.getState()
      assert.equal(Object.values(state.devices).flat().find((d) => d.udid === targetUdid)?.state, 'Booted')

      // delete works even while Booted
      const delBooted = await execShim(env, 'xcrun', ['simctl', 'delete', targetUdid])
      assert.equal(delBooted.exitCode, 0)
      state = await env.getState()
      assert.equal(Object.values(state.devices).flat().some((d) => d.udid === targetUdid), false)

      // erase on Shutdown works
      const shutdownUdid = '11111111-1111-4111-8111-111111111102'
      const eraseOk = await execShim(env, 'xcrun', ['simctl', 'erase', shutdownUdid])
      assert.equal(eraseOk.exitCode, 0)

      // delete unavailable & delete all & invalid delete
      const delUnavail = await execShim(env, 'xcrun', ['simctl', 'delete', 'unavailable'])
      assert.equal(delUnavail.exitCode, 0)
      state = await env.getState()
      assert.ok(Object.values(state.devices).flat().every((d) => d.isAvailable))

      const delInvalid = await execShim(env, 'xcrun', ['simctl', 'delete', 'DOES-NOT-EXIST'])
      assert.equal(delInvalid.exitCode, 148)

      const delAll = await execShim(env, 'xcrun', ['simctl', 'delete', 'all'])
      assert.equal(delAll.exitCode, 0)
      state = await env.getState()
      assert.equal(Object.values(state.devices).flat().length, 0)
    } finally {
      await env.cleanup()
    }
  })

  it('writes valid PNG on Booted screenshot, writes literal "-" in cwd, and hangs on Shutdown screenshot', async () => {
    const env = await createFakeSimEnv()
    try {
      const bootedUdid = '11111111-1111-4111-8111-111111111101'
      const shutdownUdid = '11111111-1111-4111-8111-111111111102'
      const pngPath = path.join(env.rootDir, 'shot.png')

      const ok = await execShim(env, 'xcrun', ['simctl', 'io', bootedUdid, 'screenshot', '--type=png', pngPath])
      assert.equal(ok.exitCode, 0)
      const pngBytes = await fsp.readFile(pngPath)
      verifyValidPng(pngBytes)

      const dashCwd = path.join(env.rootDir, 'dash-cwd')
      await fsp.mkdir(dashCwd, { recursive: true })
      const dashRes = await execShim(env, 'xcrun', ['simctl', 'io', bootedUdid, 'screenshot', '-'], { cwd: dashCwd })
      assert.equal(dashRes.exitCode, 0)
      const dashBytes = await fsp.readFile(path.join(dashCwd, '-'))
      verifyValidPng(dashBytes)

      const hangRes = await execShim(env, 'xcrun', ['simctl', 'io', shutdownUdid, 'screenshot', pngPath], {
        timeoutMs: 120,
      })
      assert.equal(hangRes.timedOut, true)
    } finally {
      await env.cleanup()
    }
  })

  it('preserves state under concurrent simctl invocations and records openCalls + commandLog + capturedEnv', async () => {
    const env = await createFakeSimEnv({ captureEnvKeys: ['CUSTOM_KEEP_VAR', 'AWS_SECRET_ACCESS_KEY'] })
    try {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => execShim(env, 'xcrun', ['simctl', 'create', `Concurrent-${i}`, 'iPhone 17'])),
      )
      for (const r of results) {
        assert.equal(r.exitCode, 0)
      }
      const createdUdids = results.map((r) => r.stdout.trim())
      const state = await env.getState()
      const allDevices = Object.values(state.devices).flat()
      for (const udid of createdUdids) {
        assert.ok(allDevices.some((d) => d.udid === udid), `Missing concurrently created UDID ${udid}`)
      }

      const openRes = await execShim(
        env,
        'open',
        ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', createdUdids[0] ?? ''],
        { extraEnv: { CUSTOM_KEEP_VAR: 'kept-value' } },
      )
      assert.equal(openRes.exitCode, 0)

      const openCalls = await env.getOpenCalls()
      assert.equal(openCalls.length, 1)
      assert.equal(openCalls[0]?.app, 'Simulator')
      assert.equal(openCalls[0]?.udid, createdUdids[0])

      const log = await env.getCommandLog()
      assert.equal(log.length, 7)
      const openLog = log.find((entry) => entry.tool === 'open')
      assert.ok(openLog)
      assert.ok(openLog.envKeys.includes('CUSTOM_KEEP_VAR'))
      assert.equal(openLog.capturedEnv?.CUSTOM_KEEP_VAR, 'kept-value')

      await env.clearCommandLog()
      assert.equal((await env.getCommandLog()).length, 0)
      assert.equal((await env.getOpenCalls()).length, 0)
    } finally {
      await env.cleanup()
    }
  })

  it('applies fault injection rules (once, onCall, malformed JSON, secret stderr) and clearFaults', async () => {
    const env = await createFakeSimEnv()
    try {
      await env.setFault({
        subcommand: 'list',
        once: true,
        stdout: '{"broken":',
        exitCode: 0,
      })

      const firstList = await execShim(env, 'xcrun', ['simctl', 'list', '--json'])
      assert.equal(firstList.exitCode, 0)
      assert.throws(() => JSON.parse(firstList.stdout))

      const secondList = await execShim(env, 'xcrun', ['simctl', 'list', '--json'])
      assert.equal(secondList.exitCode, 0)
      assert.doesNotThrow(() => JSON.parse(secondList.stdout))

      await env.setFaults([
        {
          subcommand: 'boot',
          onCall: 2,
          exitCode: 149,
          stderr: 'fatal: glpat-test-secret-1234567890abcdef Bearer secret-token-1234567890abcdef\n',
        },
      ])

      const boot1 = await execShim(env, 'xcrun', ['simctl', 'boot', '11111111-1111-4111-8111-111111111102'])
      assert.equal(boot1.exitCode, 0)

      const boot2 = await execShim(env, 'xcrun', ['simctl', 'boot', '22222222-2222-4222-8222-222222222201'])
      assert.equal(boot2.exitCode, 149)
      assert.match(boot2.stderr, /glpat-test-secret-1234567890abcdef/)

      await env.clearFaults()
      const boot3 = await execShim(env, 'xcrun', ['simctl', 'boot', '22222222-2222-4222-8222-222222222201'])
      assert.equal(boot3.exitCode, 0)
    } finally {
      await env.cleanup()
    }
  })

  it('supports xcrun simctl help with fault injection support', async () => {
    const env = await createFakeSimEnv()
    try {
      const helpRes = await execShim(env, 'xcrun', ['simctl', 'help'])
      assert.equal(helpRes.exitCode, 0)
      assert.match(helpRes.stdout, /Usage: simctl/)
      assert.match(helpRes.stdout, /bootstatus/)

      await env.setFault({ subcommand: 'help', once: true, exitCode: 1, stderr: 'simctl help fault\n' })
      const faulted = await execShim(env, 'xcrun', ['simctl', 'help'])
      assert.equal(faulted.exitCode, 1)
      assert.match(faulted.stderr, /simctl help fault/)

      const recovered = await execShim(env, 'xcrun', ['simctl', 'help'])
      assert.equal(recovered.exitCode, 0)
    } finally {
      await env.cleanup()
    }
  })

  it('transitions Booting simulators to Booted on simctl bootstatus completion', async () => {
    const env = await createFakeSimEnv()
    try {
      const state = await env.getState()
      const ios264 = state.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-4'] ?? []
      const bootingUdid = '55555555-5555-4555-8555-555555555501'
      ios264.push({
        udid: bootingUdid,
        name: 'Booting Sim',
        state: 'Booting',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        isAvailable: true,
        dataPath: `/CoreSimulator/Devices/${bootingUdid}/data`,
        dataPathSize: 1000,
        logPath: `/CoreSimulator/Logs/${bootingUdid}`,
        logPathSize: 100,
      })
      state.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-4'] = ios264
      await env.setState({ devices: state.devices })

      const bs = await execShim(env, 'xcrun', ['simctl', 'bootstatus', bootingUdid])
      assert.equal(bs.exitCode, 0)
      assert.match(bs.stdout, /Status=4294967295, isTerminal=YES/)

      const after = await env.getState()
      const updated = Object.values(after.devices).flat().find((d) => d.udid === bootingUdid)
      assert.equal(updated?.state, 'Booted')
      assert.ok(typeof updated?.lastUsedAt === 'string' && updated.lastUsedAt.length > 0)
    } finally {
      await env.cleanup()
    }
  })

  it('preserves onCall fault identity across once: true rule removals', async () => {
    const env = await createFakeSimEnv()
    try {
      // Same subcommand: rule0 (once: true) followed by rule1 (onCall: 1)
      await env.setFaults([
        { subcommand: 'boot', once: true, exitCode: 91, stderr: 'rule0' },
        { subcommand: 'boot', onCall: 1, exitCode: 92, stderr: 'rule1' },
      ])

      const shutdownUdid = '11111111-1111-4111-8111-111111111102'
      const missingUdid = '00000000-0000-0000-0000-000000000000'

      const call1 = await execShim(env, 'xcrun', ['simctl', 'boot', missingUdid])
      assert.equal(call1.exitCode, 91)
      assert.equal(call1.stderr, 'rule0')

      const call2 = await execShim(env, 'xcrun', ['simctl', 'boot', shutdownUdid])
      assert.equal(call2.exitCode, 92)
      assert.equal(call2.stderr, 'rule1')

      // Cross-subcommand: once rule on list removed before onCall: 2 on boot
      await env.setFaults([
        { subcommand: 'list', once: true, exitCode: 81, stderr: 'list-once' },
        { subcommand: 'boot', onCall: 2, exitCode: 82, stderr: 'boot-second' },
      ])

      const b1 = await execShim(env, 'xcrun', ['simctl', 'boot', shutdownUdid])
      assert.equal(b1.exitCode, 0)

      const l1 = await execShim(env, 'xcrun', ['simctl', 'list', '--json'])
      assert.equal(l1.exitCode, 81)
      assert.equal(l1.stderr, 'list-once')

      const b2 = await execShim(env, 'xcrun', ['simctl', 'boot', shutdownUdid])
      assert.equal(b2.exitCode, 82)
      assert.equal(b2.stderr, 'boot-second')
    } finally {
      await env.cleanup()
    }
  })

  it('computes unsigned versionToNumber and aligns create compatibility + FakeSimPair schema with simctl', async () => {
    assert.equal(versionToNumber('65535.255.255'), 4294967295)
    assert.equal(versionToNumber('26.4.1'), ((26 << 16) | (4 << 8) | 1) >>> 0)

    const env = await createFakeSimEnv()
    try {
      // Default seed still rejects iPhone 18 Pro on iOS 26.4 and iOS 26.5
      const incompat265 = await execShim(env, 'xcrun', ['simctl', 'create', 'Too Old 26.5', 'iPhone 18 Pro', 'iOS 26.5'])
      assert.equal(incompat265.exitCode, 147)

      const state = await env.getState()
      // Custom device type with maxRuntimeVersion = versionToNumber('65535.255.255') and runtime with empty supportedDeviceTypes
      const customDtId = 'com.apple.CoreSimulator.SimDeviceType.Custom-Phone'
      state.devicetypes.push({
        productFamily: 'iPhone',
        bundlePath: '/Library/Developer/CoreSimulator/Profiles/DeviceTypes/Custom Phone.simdevicetype',
        maxRuntimeVersion: versionToNumber('65535.255.255'),
        maxRuntimeVersionString: '65535.255.255',
        identifier: customDtId,
        modelIdentifier: 'iPhone99,1',
        minRuntimeVersionString: '18.0.0',
        minRuntimeVersion: versionToNumber('18.0.0'),
        name: 'Custom Phone',
      })
      state.runtimes.push({
        isAvailable: true,
        version: '26.4.1',
        isInternal: false,
        buildversion: '23E999',
        supportedArchitectures: ['arm64'],
        supportedDeviceTypes: [],
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4-Fallback',
        platform: 'iOS',
        bundlePath: '/Runtimes/iOS-26-4-Fallback.simruntime',
        runtimeRoot: '/Runtimes/iOS-26-4-Fallback.simruntime/Root',
        lastUsage: {},
        name: 'iOS 26.4 Fallback',
      })
      // Non-empty supportedDeviceTypes is authoritative even when minRuntimeVersion is higher
      const ios264 = state.runtimes.find((r) => r.identifier === 'com.apple.CoreSimulator.SimRuntime.iOS-26-4')
      assert.ok(ios264)
      ios264.supportedDeviceTypes.push({
        bundlePath: '/Library/Developer/CoreSimulator/Profiles/DeviceTypes/Custom-Override.simdevicetype',
        name: 'Custom Override',
        productFamily: 'iPhone',
        identifier: 'com.apple.CoreSimulator.SimDeviceType.Custom-Override',
      })
      state.devicetypes.push({
        productFamily: 'iPhone',
        bundlePath: '/Library/Developer/CoreSimulator/Profiles/DeviceTypes/Custom-Override.simdevicetype',
        maxRuntimeVersion: versionToNumber('65535.255.255'),
        maxRuntimeVersionString: '65535.255.255',
        identifier: 'com.apple.CoreSimulator.SimDeviceType.Custom-Override',
        modelIdentifier: 'iPhone99,2',
        minRuntimeVersionString: '99.0.0',
        minRuntimeVersion: versionToNumber('99.0.0'),
        name: 'Custom Override',
      })

      // Seed FakeSimPair using nested watch/phone schema
      const pairId = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'
      const seededPair: FakeSimPair = {
        state: '(active)',
        watch: {
          udid: 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB',
          name: 'Apple Watch Series 11',
          state: 'Shutdown',
        },
        phone: {
          udid: '11111111-1111-4111-8111-111111111101',
          name: 'iPhone 17',
          state: 'Booted',
        },
      }
      await env.setState({
        devicetypes: state.devicetypes,
        runtimes: state.runtimes,
        pairs: { [pairId]: seededPair },
      })

      const fallbackOk = await execShim(env, 'xcrun', [
        'simctl',
        'create',
        'Fallback Sim',
        customDtId,
        'com.apple.CoreSimulator.SimRuntime.iOS-26-4-Fallback',
      ])
      assert.equal(fallbackOk.exitCode, 0)

      const overrideOk = await execShim(env, 'xcrun', [
        'simctl',
        'create',
        'Override Sim',
        'com.apple.CoreSimulator.SimDeviceType.Custom-Override',
        'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
      ])
      assert.equal(overrideOk.exitCode, 0)

      const pairsRes = await execShim(env, 'xcrun', ['simctl', 'list', '--json', 'pairs'])
      assert.equal(pairsRes.exitCode, 0)
      const pairsJson = JSON.parse(pairsRes.stdout) as { pairs: Record<string, FakeSimPair> }
      assert.deepEqual(pairsJson.pairs[pairId], seededPair)
    } finally {
      await env.cleanup()
    }
  })

  it('handles leading-dash simulator names and screenshot paths via explicit flag parsing', async () => {
    const env = await createFakeSimEnv()
    try {
      const cWeird = await execShim(env, 'xcrun', ['simctl', 'create', '--weird', 'iPhone 17'])
      assert.equal(cWeird.exitCode, 0)
      const weirdUdid = cWeird.stdout.trim()

      const bootWeird = await execShim(env, 'xcrun', ['simctl', 'boot', '--weird'])
      assert.equal(bootWeird.exitCode, 0)

      const bsWeird = await execShim(env, 'xcrun', ['simctl', 'bootstatus', '--weird'])
      assert.equal(bsWeird.exitCode, 0)

      const shotCwd = path.join(env.rootDir, 'dash-shots')
      await fsp.mkdir(shotCwd, { recursive: true })
      const shotWeird = await execShim(
        env,
        'xcrun',
        ['simctl', 'io', '--weird', 'screenshot', '--type=png', '--weird.png'],
        { cwd: shotCwd },
      )
      assert.equal(shotWeird.exitCode, 0)
      verifyValidPng(await fsp.readFile(path.join(shotCwd, '--weird.png')))

      // End-of-options `--` allows even `-b` as a device name or `--type=png` as a filename
      const cDashB = await execShim(env, 'xcrun', ['simctl', 'create', '-b', 'iPhone 17'])
      assert.equal(cDashB.exitCode, 0)
      const bootDashB = await execShim(env, 'xcrun', ['simctl', 'boot', '--arch', 'arm64', '--', '-b'])
      assert.equal(bootDashB.exitCode, 0)
      const bsDashB = await execShim(env, 'xcrun', ['simctl', 'bootstatus', '-d', '--', '-b'])
      assert.equal(bsDashB.exitCode, 0)
      const shotDashEnd = await execShim(
        env,
        'xcrun',
        ['simctl', 'io', weirdUdid, 'screenshot', '--', '--type=png'],
        { cwd: shotCwd },
      )
      assert.equal(shotDashEnd.exitCode, 0)
      verifyValidPng(await fsp.readFile(path.join(shotCwd, '--type=png')))
    } finally {
      await env.cleanup()
    }
  })
})

describe('E2E-M1 MCP stdio harness and cleanup', () => {
  it('communicates over NDJSON JSON-RPC 2.0, demultiplexes concurrent progress, handles roots/list, and closes cleanly', async () => {
    const env = await createFakeSimEnv()
    const serverPath = await writeMockMcpServer(env.rootDir)
    const client = await startMcpServer({
      env,
      serverPath,
      roots: [env.rootDir],
    })

    try {
      assert.ok(typeof client.pid === 'number' && client.pid > 0)
      const init = await client.initialize()
      assert.equal(init.serverInfo.name, 'mock-ios-device-hub')
      assert.equal(init.protocolVersion, '2025-06-18')

      const pingRes = await client.ping()
      assert.deepEqual(pingRes.result, {})

      const tools = await client.listTools()
      assert.ok(tools.some((t) => t.name === 'mock_echo'))

      const resources = await client.listResources()
      assert.equal(resources[0]?.uri, 'ui://ios-device-hub/app.html')
      const contents = await client.readResource('ui://ios-device-hub/app.html')
      assert.match(contents[0]?.text ?? '', /<html>/)

      const echo = await client.callTool<{ dataDir: string; args: Record<string, unknown> }>('mock_echo', {
        hello: 'world',
      })
      assert.equal(echo.isError, false)
      assert.equal(echo.structuredContent?.dataDir, env.dataDir)

      // Concurrent progress demultiplexing
      const [p1, p2] = await Promise.all([
        client.callTool<{ label: string }>('mock_progress', { delayMs: 25, label: 'alpha' }),
        client.callTool<{ label: string }>('mock_progress', { delayMs: 10, label: 'beta' }),
      ])
      assert.equal(p1.structuredContent?.label, 'alpha')
      assert.equal(p2.structuredContent?.label, 'beta')
      assert.equal(p1.progressNotifications.length, 3)
      assert.equal(p2.progressNotifications.length, 3)
      assert.ok(p1.progressNotifications.every((n) => n.message?.startsWith('alpha-')))
      assert.ok(p2.progressNotifications.every((n) => n.message?.startsWith('beta-')))
      assert.notEqual(p1.progressNotifications[0]?.progressToken, p2.progressNotifications[0]?.progressToken)

      // roots/list server-initiated request handling
      const rootsRes = await client.callTool<{ roots: Array<{ uri: string }> }>('mock_roots', {})
      assert.equal(rootsRes.structuredContent?.roots.length, 1)

      // xcrun invocation via shim PATH
      const runXcrun = await client.callTool<{ count: number }>('mock_run_xcrun', {})
      assert.equal(runXcrun.isError, false)
      assert.ok((runXcrun.structuredContent?.count ?? 0) >= 4)

      // assertToolError with structuredContent.code and [CODE] fallback
      const errStructured = await client.callTool('mock_error', {})
      const parsedStructured = assertToolError(errStructured, 'INVALID_STATE', 'already Booted')
      assert.equal(parsedStructured.code, 'INVALID_STATE')

      const errBracket = await client.callTool('mock_error', { useBracketOnly: true })
      const parsedBracket = assertToolError(errBracket, 'INVALID_IDENTIFIER', /not found/)
      assert.equal(parsedBracket.code, 'INVALID_IDENTIFIER')

      // JSON-RPC error response vs parseToolResult
      const unknownRpc = await client.request('tools/call', { name: 'does_not_exist', arguments: {} })
      assert.ok(unknownRpc.error)
      assert.throws(() => parseToolResult(unknownRpc), /JSON-RPC error/)

      // Malformed raw NDJSON triggers JSON-RPC -32700
      client.sendRawLine('{bad-json')
      const pingAfter = await client.ping()
      assert.deepEqual(pingAfter.result, {})
      assert.equal(typeof client.getStderr(), 'string')
    } finally {
      await client.close()
      assert.equal(client.getExitCode(), 0)
      await env.cleanup()
    }
    assert.equal(fs.existsSync(env.rootDir), false, 'env.cleanup() must remove rootDir')
  })

  it('strips xcrun from PATH when stripXcrunFromPath is true while keeping node runnable', async () => {
    const env = await createFakeSimEnv()
    const serverPath = await writeMockMcpServer(env.rootDir)
    const client = await startMcpServer({
      env,
      serverPath,
      stripXcrunFromPath: true,
    })

    try {
      await client.initialize()
      const res = await client.callTool('mock_run_xcrun', {})
      assertToolError(res, 'UNSUPPORTED_PLATFORM')
    } finally {
      await client.close()
      await env.cleanup()
    }
  })

  it('handles hasServerEntrypoint and requireServerOrSkip (skip vs E2E_REQUIRE_SERVER=1)', async (t) => {
    const missingPath = path.join(os.tmpdir(), `nonexistent-server-${Date.now()}.ts`)
    assert.equal(hasServerEntrypoint(missingPath), false)

    let skippedReason: string | undefined
    const fakeTestContext = {
      skip(message?: string) {
        skippedReason = message ?? 'skipped'
      },
    } as unknown as Parameters<typeof requireServerOrSkip>[0]

    const prevReq = process.env.E2E_REQUIRE_SERVER
    try {
      delete process.env.E2E_REQUIRE_SERVER
      assert.equal(requireServerOrSkip(fakeTestContext, missingPath), false)
      assert.match(skippedReason ?? '', /entrypoint not found/)

      process.env.E2E_REQUIRE_SERVER = '1'
      assert.throws(() => requireServerOrSkip(fakeTestContext, missingPath), /E2E_REQUIRE_SERVER=1/)
    } finally {
      if (prevReq === undefined) delete process.env.E2E_REQUIRE_SERVER
      else process.env.E2E_REQUIRE_SERVER = prevReq
    }

    // Also verify existing file returns true
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ios-e2e-entry-check-'))
    try {
      const dummyEntry = path.join(tempDir, 'main.ts')
      await fsp.writeFile(dummyEntry, 'export {}\n', 'utf8')
      assert.equal(hasServerEntrypoint(dummyEntry), true)
      assert.equal(requireServerOrSkip(t, dummyEntry), true)
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('survives child process.stdin.destroy() without crashing with unhandled EPIPE', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ios-e2e-epipe-'))
    try {
      const serverPath = path.join(tempDir, 'destroy-stdin-server.mjs')
      await fsp.writeFile(
        serverPath,
        `process.stdin.destroy(); setTimeout(() => process.exit(0), 600);\n`,
        'utf8',
      )

      const client = await startMcpServer({ serverPath, requestTimeoutMs: 2_000 })
      try {
        await new Promise((r) => setTimeout(r, 150))
        client.sendRawLine('{"jsonrpc":"2.0","method":"ping"}')
        client.sendRawLine('{"jsonrpc":"2.0","method":"ping"}')
        await new Promise((r) => setTimeout(r, 30))
        await assert.rejects(() => client.ping(), /stdin|exited/i)
      } finally {
        await client.close()
      }
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('latches early/idle non-JSON and non-object stdout protocol errors and keeps close() safe', async () => {
    const waitForProtocolError = async (
      client: Awaited<ReturnType<typeof startMcpServer>>,
      timeoutMs = 2_000,
    ): Promise<Error> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const err = client.getProtocolError()
        if (err) return err
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error(`Timed out waiting for protocolError (stderr=${client.getStderr()})`)
    }

    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ios-e2e-proto-'))
    try {
      const garbageServerPath = path.join(tempDir, 'early-garbage-server.mjs')
      await fsp.writeFile(
        garbageServerPath,
        `process.stderr.write('startup diagnostic\\n');\n` +
          `process.stdout.write('WARNING: plain text on stdout\\n');\n` +
          `setTimeout(() => process.exit(0), 1500);\n`,
        'utf8',
      )

      const client1 = await startMcpServer({ serverPath: garbageServerPath, requestTimeoutMs: 2_000 })
      try {
        const protoErr = await waitForProtocolError(client1)
        assert.match(protoErr.message, /Non-JSON line on MCP stdout/)
        assert.match(protoErr.message, /startup diagnostic/)

        await assert.rejects(() => client1.initialize(), /Non-JSON line on MCP stdout.*startup diagnostic/s)
        await assert.rejects(() => client1.request('ping', {}), /Non-JSON line on MCP stdout/)
        await assert.rejects(() => client1.listTools(), /Non-JSON line on MCP stdout/)
        await assert.rejects(() => client1.callTool('any', {}), /Non-JSON line on MCP stdout/)
        await assert.rejects(() => client1.listResources(), /Non-JSON line on MCP stdout/)
        await assert.rejects(() => client1.readResource('ui://ios-device-hub/app.html'), /Non-JSON line on MCP stdout/)
      } finally {
        await client1.close()
      }

      const arrayServerPath = path.join(tempDir, 'early-array-server.mjs')
      await fsp.writeFile(
        arrayServerPath,
        `process.stdout.write('[1,2,3]\\n');\nsetTimeout(() => process.exit(0), 1500);\n`,
        'utf8',
      )

      const client2 = await startMcpServer({ serverPath: arrayServerPath, requestTimeoutMs: 2_000 })
      try {
        const protoErr2 = await waitForProtocolError(client2)
        assert.match(protoErr2.message, /Unexpected non-object JSON-RPC message/)
        await assert.rejects(() => client2.initialize(), /Unexpected non-object JSON-RPC message/)
      } finally {
        await client2.close()
      }
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('assertToolError falls back on empty structuredContent.code and ignores leading numeric brackets', () => {
    const emptyCodeRes = parseToolResult({
      jsonrpc: '2.0',
      id: 1,
      result: {
        isError: true,
        content: [{ type: 'text', text: '[INVALID_STATE] empty sc.code' }],
        structuredContent: { code: '' },
      },
    })
    const parsed1 = assertToolError(emptyCodeRes, 'INVALID_STATE', 'empty sc.code')
    assert.equal(parsed1.code, 'INVALID_STATE')

    const emptyNestedCodeRes = parseToolResult({
      jsonrpc: '2.0',
      id: 2,
      result: {
        isError: true,
        content: [{ type: 'text', text: '[2026] [INVALID_STATE] prefixed' }],
        structuredContent: { error: { code: '' } },
      },
    })
    const parsed2 = assertToolError(emptyNestedCodeRes, 'INVALID_STATE', 'prefixed')
    assert.equal(parsed2.code, 'INVALID_STATE')
  })
})
