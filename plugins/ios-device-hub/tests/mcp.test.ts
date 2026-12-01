import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createLifecycleService, LifecycleError } from '../server/lifecycle.ts'
import {
  createBundledHtmlReader,
  createMcpServer,
  folderOf,
  foldersOf,
  PROTOCOL,
  SERVER_VERSION,
  type CallContext,
  type ResourceEntry,
} from '../server/mcp.ts'
import type { CommandResult, SimctlDeps } from '../server/simctl.ts'
import { createStore, type PrefsStore } from '../server/store.ts'
import { createToolDispatcher, HUB_MIME, HUB_URI, SPECS } from '../server/tools.ts'

const MAIN_PATH = fileURLToPath(new URL('../server/main.ts', import.meta.url))
const PLUGIN_JSON_PATH = fileURLToPath(new URL('../plugin.json', import.meta.url))
const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface FakeDeviceRecord {
  udid: string
  name: string
  state: string
  isAvailable: boolean
  availabilityError?: string
  deviceTypeIdentifier: string
  runtimeIdentifier: string
}

function createFakeSimctlHarness(options: {
  platform?: NodeJS.Platform
  helpFailureStderr?: string
  failNextCommand?: { subcommand: string; result: CommandResult }
} = {}) {
  const commandLog: string[][] = []
  const openedGuiUdids: Array<string | undefined> = []
  const tempFiles = new Map<string, Buffer>()
  let nextUuidCounter = 200
  let nextFail = options.failNextCommand

  const deviceTypes = [
    {
      productFamily: 'iPhone',
      bundlePath: '/dt/iPhone 17',
      maxRuntimeVersion: 4294967295,
      maxRuntimeVersionString: '65535.255.255',
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      modelIdentifier: 'iPhone18,3',
      minRuntimeVersionString: '26.0.0',
      minRuntimeVersion: 1703936,
      name: 'iPhone 17',
    },
    {
      productFamily: 'iPhone',
      bundlePath: '/dt/iPhone 18 Pro',
      maxRuntimeVersion: 4294967295,
      maxRuntimeVersionString: '65535.255.255',
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
      modelIdentifier: 'iPhone19,1',
      minRuntimeVersionString: '27.0.0',
      minRuntimeVersion: 1769472,
      name: 'iPhone 18 Pro',
    },
  ]

  const runtimes = [
    {
      isAvailable: true,
      version: '26.5',
      isInternal: false,
      buildversion: '23F79',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [
        {
          bundlePath: '/dt/iPhone 17',
          name: 'iPhone 17',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        },
      ],
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      platform: 'iOS',
      bundlePath: '/rt/iOS-26-5',
      runtimeRoot: '/rt/iOS-26-5/root',
      name: 'iOS 26.5',
    },
    {
      isAvailable: true,
      version: '27.0',
      isInternal: false,
      buildversion: '24A100',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [
        {
          bundlePath: '/dt/iPhone 17',
          name: 'iPhone 17',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        },
        {
          bundlePath: '/dt/iPhone 18 Pro',
          name: 'iPhone 18 Pro',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
        },
      ],
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
      platform: 'iOS',
      bundlePath: '/rt/iOS-27-0',
      runtimeRoot: '/rt/iOS-27-0/root',
      name: 'iOS 27.0',
    },
    {
      isAvailable: false,
      availabilityError: 'runtime profile not found',
      version: '26.4',
      isInternal: false,
      buildversion: '23E200',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [],
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
      platform: 'iOS',
      bundlePath: '/rt/iOS-26-4',
      runtimeRoot: '/rt/iOS-26-4/root',
      name: 'iOS 26.4',
    },
  ]

  let devices: FakeDeviceRecord[] = [
    {
      udid: '11111111-1111-4111-8111-111111111111',
      name: 'iPhone 17',
      state: 'Shutdown',
      isAvailable: true,
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
    },
    {
      udid: '22222222-2222-4222-8222-222222222222',
      name: 'iPhone 17',
      state: 'Booted',
      isAvailable: true,
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
    },
    {
      udid: '33333333-3333-4333-8333-333333333333',
      name: 'Broken Sim',
      state: 'Shutdown',
      isAvailable: false,
      availabilityError: 'runtime profile not found',
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
    },
  ]

  function buildListPayload(scope?: string): string {
    const grouped: Record<string, FakeDeviceRecord[]> = {}
    for (const dev of devices) {
      const list = grouped[dev.runtimeIdentifier] ?? []
      list.push(dev)
      grouped[dev.runtimeIdentifier] = list
    }
    if (scope === 'runtimes') return JSON.stringify({ runtimes })
    if (scope === 'devicetypes') return JSON.stringify({ devicetypes: deviceTypes })
    if (scope === 'devices') return JSON.stringify({ devices: grouped })
    return JSON.stringify({ devicetypes: deviceTypes, runtimes, devices: grouped, pairs: {} })
  }

  const deps: SimctlDeps = {
    platform: options.platform ?? 'darwin',
    async execSimctl(args, execOptions) {
      commandLog.push([...args])
      const subcommand = args[0] ?? ''

      if (nextFail && nextFail.subcommand === subcommand) {
        const result = nextFail.result
        nextFail = undefined
        return result
      }

      if (subcommand === 'help') {
        if (options.helpFailureStderr) {
          return { exitCode: 72, stdout: '', stderr: options.helpFailureStderr }
        }
        return { exitCode: 0, stdout: 'usage: simctl', stderr: '' }
      }

      if (subcommand === 'list') {
        return { exitCode: 0, stdout: buildListPayload(args[2]), stderr: '' }
      }

      if (subcommand === 'boot') {
        const udid = args[1] ?? ''
        const dev = devices.find((d) => d.udid === udid)
        if (!dev) return { exitCode: 148, stdout: '', stderr: `Invalid device: ${udid}` }
        if (dev.state === 'Booted') {
          return { exitCode: 149, stdout: '', stderr: 'Unable to boot device in current state: Booted' }
        }
        dev.state = 'Booted'
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      if (subcommand === 'bootstatus') {
        execOptions?.onStdoutLine?.('Status=2 (Waiting on Data Migration), isTerminal=NO')
        execOptions?.onStdoutLine?.('Status=4 (Finished), isTerminal=YES')
        const dev = devices.find((d) => d.udid === args[1])
        if (dev) dev.state = 'Booted'
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      if (subcommand === 'shutdown') {
        const target = args[1] ?? ''
        const dev = devices.find((d) => d.udid === target)
        if (!dev) return { exitCode: 148, stdout: '', stderr: `Invalid device: ${target}` }
        if (dev.state === 'Shutdown') {
          return { exitCode: 149, stdout: '', stderr: 'Unable to shutdown device in current state: Shutdown' }
        }
        dev.state = 'Shutdown'
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      if (subcommand === 'create') {
        nextUuidCounter += 1
        const udid = `AAAAAAAA-AAAA-4AAA-8AAA-000000000${nextUuidCounter}`
        devices.push({
          udid,
          name: args[1] ?? '',
          state: 'Shutdown',
          isAvailable: true,
          deviceTypeIdentifier: args[2] ?? '',
          runtimeIdentifier: args[3] ?? 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
        })
        return { exitCode: 0, stdout: `${udid}\n`, stderr: '' }
      }

      if (subcommand === 'delete') {
        const target = args[1] ?? ''
        if (target === 'unavailable') {
          devices = devices.filter((d) => d.isAvailable)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        const before = devices.length
        devices = devices.filter((d) => d.udid !== target)
        if (devices.length === before) return { exitCode: 148, stdout: '', stderr: `Invalid device: ${target}` }
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      if (subcommand === 'erase') {
        const dev = devices.find((d) => d.udid === args[1])
        if (!dev) return { exitCode: 148, stdout: '', stderr: 'Invalid device' }
        if (dev.state !== 'Shutdown') {
          return { exitCode: 149, stdout: '', stderr: 'Unable to erase contents and settings in current state: Booted' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      if (subcommand === 'rename') {
        const dev = devices.find((d) => d.udid === args[1])
        if (!dev) return { exitCode: 148, stdout: '', stderr: 'Invalid device' }
        dev.name = args[2] ?? dev.name
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      if (subcommand === 'io' && args[2] === 'screenshot') {
        const outputPath = args[args.length - 1] ?? ''
        tempFiles.set(outputPath, PNG_MAGIC_BYTES)
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      return { exitCode: 1, stdout: '', stderr: `Unexpected simctl subcommand: ${subcommand}` }
    },
    async openSimulatorApp(udid) {
      openedGuiUdids.push(udid)
      return { exitCode: 0, stdout: '', stderr: '' }
    },
    async readTempPngAndRemove(filePath) {
      const buf = tempFiles.get(filePath)
      tempFiles.delete(filePath)
      if (!buf) throw new Error(`Temp screenshot not found: ${filePath}`)
      return buf.toString('base64')
    },
    createTempPngPath() {
      return `/virtual/tmp/mcp-shot-${tempFiles.size + 1}.png`
    },
  }

  return {
    deps,
    commandLog,
    openedGuiUdids,
    tempFiles,
    setFailNextCommand(subcommand: string, result: CommandResult) {
      nextFail = { subcommand, result }
    },
  }
}

function createInMemorySession(options: {
  deps?: SimctlDeps
  dataDir?: string
  resources?: readonly ResourceEntry[]
  callOverride?: (name: string, input: Record<string, unknown>, context: CallContext) => Promise<{ text: string; isError?: boolean; structuredContent?: Record<string, unknown> }>
} = {}) {
  const out: Record<string, unknown>[] = []
  const logs: string[] = []
  const store = createStore(options.dataDir)
  const deps = options.deps ?? createFakeSimctlHarness().deps
  const lifecycle = createLifecycleService(deps, store)
  const dispatcher = createToolDispatcher({ deps, lifecycle, store })

  const mcp = createMcpServer({
    name: 'ios-device-hub',
    version: SERVER_VERSION,
    tools: SPECS,
    resources: options.resources ?? [
      {
        uri: HUB_URI,
        name: 'iOS Device Hub',
        description: 'Interactive iOS Simulator lifecycle manager and status hub.',
        mimeType: HUB_MIME,
        _meta: { ui: { prefersBorder: false } },
        read: async () => '<!DOCTYPE html><html><body>fallback</body></html>',
      },
    ],
    write: (line) => out.push(JSON.parse(line) as Record<string, unknown>),
    log: (text) => logs.push(text),
    call: options.callOverride ?? ((name, input, context) => dispatcher.call(name, input, context)),
    rootsTimeoutMs: 250,
  })

  const send = (message: Record<string, unknown>) =>
    mcp.receive(JSON.stringify({ jsonrpc: '2.0', ...message }))

  const byId = (id: number | string) => out.find((m) => m.id === id)

  return { out, logs, store, mcp, send, byId }
}

interface SpawnedMcpClient {
  request(method: string, params?: Record<string, unknown>, id?: number | string): Promise<Record<string, unknown>>
  notify(method: string, params?: Record<string, unknown>): void
  sendRaw(raw: string): Promise<Record<string, unknown>>
  getNotifications(): Record<string, unknown>[]
  close(): Promise<number | null>
  stderrLines: string[]
}

function spawnMcpClient(args: string[], env: NodeJS.ProcessEnv = process.env): SpawnedMcpClient {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [MAIN_PATH, ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  const stderrLines: string[] = []
  const notifications: Record<string, unknown>[] = []
  const waiters = new Map<string | number, (msg: Record<string, unknown>) => void>()
  const anonymousWaiters: Array<(msg: Record<string, unknown>) => void> = []
  let nextId = 1

  const stdoutRl = createInterface({ input: child.stdout, crlfDelay: Infinity })
  stdoutRl.on('line', (line) => {
    if (!line.trim()) return
    const parsed = JSON.parse(line) as Record<string, unknown>
    const id = parsed.id as string | number | null | undefined
    if (id === undefined && typeof parsed.method === 'string') {
      notifications.push(parsed)
      return
    }
    if (id !== undefined && id !== null && waiters.has(id)) {
      const resolve = waiters.get(id)!
      waiters.delete(id)
      resolve(parsed)
      return
    }
    const nextAnon = anonymousWaiters.shift()
    if (nextAnon) {
      nextAnon(parsed)
    }
  })

  const stderrRl = createInterface({ input: child.stderr, crlfDelay: Infinity })
  stderrRl.on('line', (line) => {
    stderrLines.push(line)
  })

  function waitWithTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 10_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${label}; stderr=${stderrLines.join(' | ')}`))
      }, timeoutMs)
      timer.unref()
      promise.then(
        (val) => {
          clearTimeout(timer)
          resolve(val)
        },
        (err) => {
          clearTimeout(timer)
          reject(err)
        },
      )
    })
  }

  return {
    stderrLines,
    getNotifications: () => [...notifications],
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`)
    },
    request(method, params, explicitId) {
      const id = explicitId ?? nextId++
      const p = new Promise<Record<string, unknown>>((resolve) => {
        waiters.set(id, resolve)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`)
      return waitWithTimeout(p, `${method} (id=${String(id)})`)
    },
    sendRaw(raw) {
      const p = new Promise<Record<string, unknown>>((resolve) => {
        anonymousWaiters.push(resolve)
      })
      child.stdin.write(`${raw}\n`)
      return waitWithTimeout(p, `raw message ${raw}`)
    },
    async close() {
      stdoutRl.close()
      stderrRl.close()
      if (child.exitCode !== null || child.signalCode !== null) {
        return child.exitCode
      }
      const exitPromise = new Promise<number | null>((resolve) => {
        child.once('exit', (code) => resolve(code))
      })
      child.stdin.end()
      const timeout = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Ignore if already exited
        }
      }, 3_000)
      timeout.unref()
      const code = await exitPromise
      clearTimeout(timeout)
      return code
    },
  }
}

describe('ios-device-hub MCP server (in-memory + dispatcher)', () => {
  test('reads SERVER_VERSION from plugin.json and exposes protocol, tools/list UI metadata, and resources', async () => {
    const manifest = JSON.parse(readFileSync(PLUGIN_JSON_PATH, 'utf8')) as { version: string }
    assert.equal(SERVER_VERSION, manifest.version)

    const { send, byId } = createInMemorySession()
    await send({ id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {} } })
    await send({ method: 'notifications/initialized' })
    await send({ id: 2, method: 'ping' })
    await send({ id: 3, method: 'tools/list' })
    await send({ id: 4, method: 'resources/list' })
    await send({ id: 5, method: 'resources/read', params: { uri: HUB_URI } })
    await send({ id: 6, method: 'resources/read', params: { uri: 'ui://ios-device-hub/missing.html' } })
    await send({ id: 7, method: 'resources/templates/list' })
    await send({ id: 8, method: 'prompts/list' })

    assert.deepEqual(byId(1)?.result, {
      protocolVersion: PROTOCOL,
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'ios-device-hub', version: manifest.version },
    })
    assert.deepEqual(byId(2)?.result, {})

    const toolsResult = byId(3)?.result as {
      tools: Array<{ name: string; inputSchema: unknown; _meta?: Record<string, unknown> }>
    }
    assert.deepEqual(
      toolsResult.tools.map((t) => t.name),
      [
        'ios_simulator_list',
        'ios_simulator_start',
        'ios_simulator_stop',
        'ios_simulator_create',
        'ios_simulator_delete',
        'ios_simulator_manage',
        'ios_device_hub',
        'ios_ui_snapshot',
        'ios_ui_prefs_update',
        'ios_ui_screenshot',
      ],
    )
    assert.deepEqual(toolsResult.tools[0]?.inputSchema, SPECS[0]?.inputSchema)

    const hubTool = toolsResult.tools.find((t) => t.name === 'ios_device_hub')
    assert.deepEqual(hubTool?._meta, {
      ui: { resourceUri: HUB_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'iOS Device Hub' },
          { type: 'global', title: 'iOS Device Hub' },
        ],
      },
    })

    for (const appTool of toolsResult.tools.filter((t) => t.name.startsWith('ios_ui_'))) {
      assert.deepEqual(appTool._meta, { ui: { visibility: ['app'] } })
    }
    for (const modelTool of toolsResult.tools.filter((t) => !t.name.startsWith('ios_ui_'))) {
      const uiMeta = modelTool._meta?.ui as { visibility?: unknown } | undefined
      assert.equal(uiMeta?.visibility, undefined)
    }

    const resourcesRes = byId(4)?.result as { resources: Array<{ uri: string; mimeType: string }> }
    assert.equal(resourcesRes.resources.length, 1)
    assert.equal(resourcesRes.resources[0]?.uri, HUB_URI)
    assert.equal(resourcesRes.resources[0]?.mimeType, HUB_MIME)

    const readRes = byId(5)?.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }
    assert.equal(readRes.contents[0]?.uri, HUB_URI)
    assert.equal(readRes.contents[0]?.mimeType, HUB_MIME)
    assert.ok(readRes.contents[0]?.text.includes('<!DOCTYPE html>'))

    assert.equal((byId(6)?.error as { code: number }).code, -32602)
    assert.deepEqual(byId(7)?.result, { resourceTemplates: [] })
    assert.deepEqual(byId(8)?.result, { prompts: [] })
  })

  test('executes all 10 tools end-to-end with progress notifications, prefs, and screenshot image blocks', async () => {
    const harness = createFakeSimctlHarness()
    const { out, send, byId } = createInMemorySession({ deps: harness.deps })
    await send({ id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {} } })

    // 1. ios_simulator_list
    await send({
      id: 2,
      method: 'tools/call',
      params: { name: 'ios_simulator_list', arguments: { includeRuntimes: true, includeDeviceTypes: true } },
    })
    const listResult = byId(2)?.result as {
      content: Array<{ text: string }>
      structuredContent: { counts: { total: number }; runtimes: unknown[]; deviceTypes: unknown[] }
    }
    const listSC = listResult.structuredContent
    assert.equal(listSC.counts.total, 3)
    assert.equal(listSC.runtimes.length, 3)
    assert.equal(listSC.deviceTypes.length, 2)
    assert.match(listResult.content[0]?.text ?? '', /11111111-1111-4111-8111-111111111111/)
    assert.match(listResult.content[0]?.text ?? '', /iOS 26\.5/)

    // 2. ios_simulator_create
    await send({
      id: 3,
      method: 'tools/call',
      params: { name: 'ios_simulator_create', arguments: { name: 'CI Test Phone', deviceType: 'iPhone 17' } },
    })
    const createSC = (byId(3)?.result as { structuredContent: { udid: string; runtime: string } }).structuredContent
    assert.equal(createSC.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-27-0')
    const createdUdid = createSC.udid

    // 3. ios_simulator_start with waitForBoot + progressToken + openGui
    await send({
      id: 4,
      method: 'tools/call',
      params: {
        name: 'ios_simulator_start',
        arguments: { udid: createdUdid, waitForBoot: true, openGui: true },
        _meta: { progressToken: 'boot-tok-1' },
      },
    })
    const startSC = (byId(4)?.result as { structuredContent: { bootWaited: boolean; guiOpened: boolean; device: { state: string } } }).structuredContent
    assert.equal(startSC.bootWaited, true)
    assert.equal(startSC.guiOpened, true)
    assert.equal(startSC.device.state, 'Booted')
    const bootProgress = out
      .filter((m) => m.method === 'notifications/progress' && (m.params as { progressToken?: unknown }).progressToken === 'boot-tok-1')
      .map((m) => m.params as { progress: number; message: string })
    assert.equal(bootProgress.length, 2)
    assert.deepEqual(
      bootProgress.map((p) => p.progress),
      [1, 2],
    )

    // 4. ios_simulator_manage (runtimes, devicetypes, bootstatus, rename, open_gui, screenshot, erase)
    await send({ id: 5, method: 'tools/call', params: { name: 'ios_simulator_manage', arguments: { action: 'runtimes', availableOnly: true } } })
    assert.equal((byId(5)?.result as { structuredContent: { runtimes: unknown[] } }).structuredContent.runtimes.length, 2)

    await send({ id: 6, method: 'tools/call', params: { name: 'ios_simulator_manage', arguments: { action: 'devicetypes' } } })
    assert.equal((byId(6)?.result as { structuredContent: { deviceTypes: unknown[] } }).structuredContent.deviceTypes.length, 2)

    await send({
      id: 7,
      method: 'tools/call',
      params: {
        name: 'ios_simulator_manage',
        arguments: { action: 'bootstatus', udid: createdUdid },
        _meta: { progressToken: 'bs-tok-2' },
      },
    })
    assert.equal(
      out.filter((m) => m.method === 'notifications/progress' && (m.params as { progressToken?: unknown }).progressToken === 'bs-tok-2').length,
      2,
    )

    await send({
      id: 8,
      method: 'tools/call',
      params: { name: 'ios_simulator_manage', arguments: { action: 'rename', udid: createdUdid, newName: 'Renamed Test Phone' } },
    })
    assert.equal((byId(8)?.result as { structuredContent: { device: { name: string } } }).structuredContent.device.name, 'Renamed Test Phone')

    await send({
      id: 9,
      method: 'tools/call',
      params: { name: 'ios_simulator_manage', arguments: { action: 'open_gui', udid: createdUdid } },
    })
    assert.equal(harness.openedGuiUdids.at(-1), createdUdid)

    await send({
      id: 10,
      method: 'tools/call',
      params: { name: 'ios_simulator_manage', arguments: { action: 'screenshot', udid: createdUdid } },
    })
    const manageShot = byId(10)?.result as {
      content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
      structuredContent: { mimeType: string; byteLength: number; pngBase64?: string }
    }
    assert.equal(manageShot.content[0]?.type, 'text')
    assert.equal(manageShot.content[1]?.type, 'image')
    assert.equal(manageShot.content[1]?.mimeType, 'image/png')
    assert.equal(manageShot.structuredContent.mimeType, 'image/png')
    assert.equal(manageShot.structuredContent.pngBase64, undefined)
    assert.ok(manageShot.structuredContent.byteLength >= 8)
    assert.equal(
      Buffer.from(manageShot.content[1]?.data ?? '', 'base64').subarray(0, 4).toString('hex'),
      '89504e47',
    )

    // 5. ios_ui_screenshot (app-only)
    await send({
      id: 11,
      method: 'tools/call',
      params: { name: 'ios_ui_screenshot', arguments: { udid: createdUdid } },
    })
    const uiShotSC = (byId(11)?.result as { structuredContent: { udid: string; mimeType: string; pngBase64: string } }).structuredContent
    assert.equal(uiShotSC.udid, createdUdid)
    assert.equal(uiShotSC.mimeType, 'image/png')
    assert.equal(Buffer.from(uiShotSC.pngBase64, 'base64').subarray(0, 4).toString('hex'), '89504e47')

    // 6. ios_ui_prefs_update & ios_ui_snapshot & ios_device_hub
    await send({
      id: 12,
      method: 'tools/call',
      params: {
        name: 'ios_ui_prefs_update',
        arguments: {
          pinnedUdids: [createdUdid],
          defaultRuntime: 'iOS 27.0',
          lastFilter: { state: 'Booted', runtime: 'iOS 27.0', query: 'Renamed' },
        },
      },
    })
    const prefsSC = (byId(12)?.result as { structuredContent: { prefs: { pinnedUdids: string[]; defaultRuntime: string; lastFilter: Record<string, string> } } }).structuredContent
    assert.deepEqual(prefsSC.prefs.pinnedUdids, [createdUdid])
    assert.equal(prefsSC.prefs.defaultRuntime, 'iOS 27.0')
    assert.deepEqual(prefsSC.prefs.lastFilter, { state: 'Booted', runtime: 'iOS 27.0', query: 'Renamed' })

    await send({ id: 13, method: 'tools/call', params: { name: 'ios_ui_snapshot', arguments: {} } })
    const uiSnapSC = (byId(13)?.result as { structuredContent: { hostSupported: boolean; prefs: { pinnedUdids: string[] }; counts: { total: number } } }).structuredContent
    assert.equal(uiSnapSC.hostSupported, true)
    assert.deepEqual(uiSnapSC.prefs.pinnedUdids, [createdUdid])
    assert.equal(uiSnapSC.counts.total, 4)

    await send({ id: 14, method: 'tools/call', params: { name: 'ios_device_hub', arguments: { query: 'Renamed' } } })
    const hubSC = (byId(14)?.result as { structuredContent: { hostSupported: boolean; devices: Array<{ udid: string }> } }).structuredContent
    assert.equal(hubSC.hostSupported, true)
    assert.deepEqual(hubSC.devices.map((d) => d.udid), [createdUdid])

    // 7. ios_simulator_stop + manage erase + ios_simulator_delete (also unpins)
    await send({ id: 15, method: 'tools/call', params: { name: 'ios_simulator_stop', arguments: { udid: createdUdid } } })
    assert.equal((byId(15)?.result as { structuredContent: { stopped: Array<{ state: string }> } }).structuredContent.stopped[0]?.state, 'Shutdown')

    await send({ id: 16, method: 'tools/call', params: { name: 'ios_simulator_manage', arguments: { action: 'erase', udid: createdUdid } } })
    assert.equal((byId(16)?.result as { structuredContent: { action: string } }).structuredContent.action, 'erase')

    await send({ id: 17, method: 'tools/call', params: { name: 'ios_simulator_delete', arguments: { udid: createdUdid } } })
    assert.deepEqual(
      (byId(17)?.result as { structuredContent: { deleted: Array<{ udid: string }> } }).structuredContent.deleted.map((d) => d.udid),
      [createdUdid],
    )
    await send({ id: 18, method: 'tools/call', params: { name: 'ios_ui_snapshot', arguments: {} } })
    assert.deepEqual((byId(18)?.result as { structuredContent: { prefs: { pinnedUdids: string[] } } }).structuredContent.prefs.pinnedUdids, [])
  })

  test('returns structured isError responses with [CODE] and secret redaction, while Hub/Snapshot degrade gracefully when host unsupported', async () => {
    // Unsupported platform checks
    const linuxHarness = createFakeSimctlHarness({ platform: 'linux' })
    const linuxSession = createInMemorySession({ deps: linuxHarness.deps })
    await linuxSession.send({
      id: 1,
      method: 'tools/call',
      params: { name: 'ios_ui_prefs_update', arguments: { pinnedUdids: ['11111111-1111-4111-8111-111111111111'] } },
    })
    await linuxSession.send({ id: 2, method: 'tools/call', params: { name: 'ios_device_hub', arguments: {} } })
    await linuxSession.send({ id: 3, method: 'tools/call', params: { name: 'ios_ui_snapshot', arguments: {} } })
    await linuxSession.send({ id: 4, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })

    const hubRes = linuxSession.byId(2)?.result as { isError?: boolean; structuredContent: { hostSupported: boolean; prefs: { pinnedUdids: string[] } } }
    assert.equal(hubRes.isError, undefined)
    assert.equal(hubRes.structuredContent.hostSupported, false)
    assert.deepEqual(hubRes.structuredContent.prefs.pinnedUdids, ['11111111-1111-4111-8111-111111111111'])

    const snapRes = linuxSession.byId(3)?.result as { isError?: boolean; structuredContent: { hostSupported: boolean; prefs: { pinnedUdids: string[] } } }
    assert.equal(snapRes.isError, undefined)
    assert.equal(snapRes.structuredContent.hostSupported, false)
    assert.deepEqual(snapRes.structuredContent.prefs.pinnedUdids, ['11111111-1111-4111-8111-111111111111'])

    const listErr = linuxSession.byId(4)?.result as { isError: boolean; content: Array<{ text: string }>; structuredContent: { error: { code: string } } }
    assert.equal(listErr.isError, true)
    assert.ok(listErr.content[0]?.text.includes('[UNSUPPORTED_PLATFORM]'))
    assert.equal(listErr.structuredContent.error.code, 'UNSUPPORTED_PLATFORM')

    // Darwin error taxonomy + secret redaction
    const darwinHarness = createFakeSimctlHarness()
    const darwinSession = createInMemorySession({ deps: darwinHarness.deps })

    // AMBIGUOUS_NAME
    await darwinSession.send({ id: 10, method: 'tools/call', params: { name: 'ios_simulator_start', arguments: { name: 'iPhone 17' } } })
    const ambig = darwinSession.byId(10)?.result as { isError: boolean; content: Array<{ text: string }>; structuredContent: { error: { code: string; candidates: unknown[] } } }
    assert.equal(ambig.isError, true)
    assert.ok(ambig.content[0]?.text.includes('[AMBIGUOUS_NAME]'))
    assert.equal(ambig.structuredContent.error.code, 'AMBIGUOUS_NAME')
    assert.equal(ambig.structuredContent.error.candidates.length, 2)

    // INVALID_STATE (screenshot on Shutdown)
    await darwinSession.send({
      id: 11,
      method: 'tools/call',
      params: { name: 'ios_ui_screenshot', arguments: { udid: '11111111-1111-4111-8111-111111111111' } },
    })
    const stateErr = darwinSession.byId(11)?.result as { isError: boolean; content: Array<{ text: string }>; structuredContent: { error: { code: string } } }
    assert.equal(stateErr.isError, true)
    assert.ok(stateErr.content[0]?.text.includes('[INVALID_STATE]'))
    assert.equal(stateErr.structuredContent.error.code, 'INVALID_STATE')

    // Secret redaction on COMMAND_FAILED
    darwinHarness.setFailNextCommand('list', {
      exitCode: 1,
      stdout: '',
      stderr: 'fatal: Authorization: Bearer top-secret-bearer-token-value and glpat-secret-token-123456.suffix',
    })
    await darwinSession.send({ id: 12, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })
    const secretErr = darwinSession.byId(12)?.result as {
      isError: boolean
      content: Array<{ text: string }>
      structuredContent: { error: { code: string; message: string } }
    }
    assert.equal(secretErr.isError, true)
    assert.ok(secretErr.content[0]?.text.includes('[COMMAND_FAILED]'))
    assert.ok(!secretErr.content[0]?.text.includes('top-secret-bearer-token-value'))
    assert.ok(!secretErr.content[0]?.text.includes('glpat-secret-token-123456'))
    assert.ok(!secretErr.structuredContent.error.message.includes('top-secret-bearer-token-value'))
    assert.ok(!secretErr.structuredContent.error.message.includes('glpat-secret-token-123456'))
    assert.ok(secretErr.content[0]?.text.includes('glpat-***'))
  })

  test('handles JSON-RPC protocol errors, unhandled call exceptions, roots, and createBundledHtmlReader caching/fallback', async () => {
    const { out, mcp, send, byId } = createInMemorySession({
      callOverride: async () => {
        throw new Error('internal-secret-that-must-not-leak')
      },
    })
    await mcp.receive('{not json')
    await mcp.receive('null')
    await mcp.receive('[]')
    await mcp.receive('42')
    await send({ id: 1, method: 'unknown/method' })
    await send({ id: 2, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } })
    await send({ id: 3, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })

    assert.equal((out[0]?.error as { code: number }).code, -32700)
    assert.equal((out[1]?.error as { code: number }).code, -32600)
    assert.equal((out[2]?.error as { code: number }).code, -32600)
    assert.equal((out[3]?.error as { code: number }).code, -32600)
    assert.equal((byId(1)?.error as { code: number }).code, -32601)
    assert.equal((byId(2)?.error as { code: number }).code, -32602)

    const threwRes = byId(3)?.result as { isError: boolean; content: Array<{ text: string }> }
    assert.equal(threwRes.isError, true)
    assert.ok(!threwRes.content[0]?.text.includes('internal-secret-that-must-not-leak'))

    // createBundledHtmlReader fallback, cache across overwrites, and override
    const dir = mkdtempSync(join(tmpdir(), 'ios-hub-html-test-'))
    try {
      const missingPath = join(dir, 'missing.html')
      const bundlePath = join(dir, 'app.html')
      const overridePath = join(dir, 'override.html')

      const fallbackReader = createBundledHtmlReader(missingPath, () => undefined, '<html>fallback</html>')
      assert.equal(await fallbackReader(), '<html>fallback</html>')

      writeFileSync(bundlePath, '<html>v1</html>', 'utf8')
      writeFileSync(overridePath, '<html>override-1</html>', 'utf8')
      let override: string | undefined
      const cachedReader = createBundledHtmlReader(bundlePath, () => override, '<html>fallback</html>')
      assert.equal(await cachedReader(), '<html>v1</html>')

      writeFileSync(bundlePath, '<html>v2</html>', 'utf8')
      assert.equal(await cachedReader(), '<html>v1</html>')

      override = overridePath
      assert.equal(await cachedReader(), '<html>override-1</html>')

      override = undefined
      assert.equal(await cachedReader(), '<html>v1</html>')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('validates JSON-RPC method/arguments, state enums, prefs updates, and guarded checkHostSupport degradation', async () => {
    // 1. Non-string / empty JSON-RPC method -> -32600 (and notification ignored)
    const harness = createFakeSimctlHarness()
    const { out, send, byId, mcp } = createInMemorySession({ deps: harness.deps })
    const outBeforeNotify = out.length
    await mcp.receive(JSON.stringify({ jsonrpc: '2.0', method: 123 }))
    assert.equal(out.length, outBeforeNotify)

    await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 123 }))
    await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 2, method: null }))
    await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 3, method: '' }))
    assert.equal((byId(1)?.error as { code: number }).code, -32600)
    assert.equal((byId(2)?.error as { code: number }).code, -32600)
    assert.equal((byId(3)?.error as { code: number }).code, -32600)

    // 2. Non-object tools/call arguments -> -32602; omitted arguments -> {}
    const invalidArgs: unknown[] = ['str', 123, ['array'], true, null]
    for (let i = 0; i < invalidArgs.length; i++) {
      const id = 10 + i
      await send({
        id,
        method: 'tools/call',
        params: { name: 'ios_simulator_list', arguments: invalidArgs[i] },
      })
      const err = byId(id)?.error as { code: number; message: string } | undefined
      assert.equal(err?.code, -32602)
      assert.match(err?.message ?? '', /arguments must be an object/i)
    }

    await send({ id: 20, method: 'tools/call', params: { name: 'ios_simulator_list' } })
    const omittedArgsRes = byId(20)?.result as {
      isError?: boolean
      structuredContent: { counts: { total: number } }
    }
    assert.equal(omittedArgsRes.isError, undefined)
    assert.equal(omittedArgsRes.structuredContent.counts.total, 3)

    // 3. ios_simulator_list runtime state enum validation (while Hub/Snapshot allow '')
    await send({ id: 30, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: { state: 'Bogus' } } })
    const badListState = byId(30)?.result as {
      isError: boolean
      structuredContent: { error: { code: string } }
    }
    assert.equal(badListState.isError, true)
    assert.equal(badListState.structuredContent.error.code, 'INVALID_IDENTIFIER')

    await send({ id: 31, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: { state: '' } } })
    assert.equal((byId(31)?.result as { isError: boolean }).isError, true)

    await send({ id: 32, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: { state: 'Booted' } } })
    const bootedListRes = byId(32)?.result as {
      isError?: boolean
      structuredContent: { counts: { total: number } }
    }
    assert.equal(bootedListRes.isError, undefined)
    assert.equal(bootedListRes.structuredContent.counts.total, 1)

    await send({ id: 33, method: 'tools/call', params: { name: 'ios_device_hub', arguments: { state: '' } } })
    assert.equal((byId(33)?.result as { isError?: boolean }).isError, undefined)
    await send({ id: 34, method: 'tools/call', params: { name: 'ios_ui_snapshot', arguments: { state: '' } } })
    assert.equal((byId(34)?.result as { isError?: boolean }).isError, undefined)

    // 4. ios_ui_prefs_update validation for pinnedUdids items and lastFilter.state
    await send({
      id: 40,
      method: 'tools/call',
      params: { name: 'ios_ui_prefs_update', arguments: { pinnedUdids: [''] } },
    })
    const emptyPinErr = byId(40)?.result as { isError: boolean; structuredContent: { error: { code: string } } }
    assert.equal(emptyPinErr.isError, true)
    assert.equal(emptyPinErr.structuredContent.error.code, 'INVALID_IDENTIFIER')

    await send({
      id: 41,
      method: 'tools/call',
      params: { name: 'ios_ui_prefs_update', arguments: { pinnedUdids: ['   '] } },
    })
    assert.equal((byId(41)?.result as { isError: boolean }).isError, true)

    await send({
      id: 42,
      method: 'tools/call',
      params: { name: 'ios_ui_prefs_update', arguments: { lastFilter: { state: 'Bogus' } } },
    })
    const badFilterErr = byId(42)?.result as { isError: boolean; structuredContent: { error: { code: string } } }
    assert.equal(badFilterErr.isError, true)
    assert.equal(badFilterErr.structuredContent.error.code, 'INVALID_IDENTIFIER')

    await send({
      id: 43,
      method: 'tools/call',
      params: {
        name: 'ios_ui_prefs_update',
        arguments: { pinnedUdids: [], lastFilter: { state: '', query: 'iPhone' } },
      },
    })
    const clearPrefsRes = byId(43)?.result as {
      isError?: boolean
      structuredContent: { prefs: { pinnedUdids: string[]; lastFilter: { state?: string; query?: string } } }
    }
    assert.equal(clearPrefsRes.isError, undefined)
    assert.deepEqual(clearPrefsRes.structuredContent.prefs.pinnedUdids, [])
    assert.deepEqual(clearPrefsRes.structuredContent.prefs.lastFilter, { query: 'iPhone' })

    // 5. UNSUPPORTED_PLATFORM degrades Hub/Snapshot gracefully, while transient COMMAND_FAILED / invalid state returns isError: true
    const throwingDeps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        if (args[0] === 'list') {
          throw new LifecycleError('UNSUPPORTED_PLATFORM', 'Missing Xcode Bearer secret-help-token')
        }
        return harness.deps.execSimctl(args)
      },
      openSimulatorApp: harness.deps.openSimulatorApp,
    }
    const throwSession = createInMemorySession({ deps: throwingDeps })
    await throwSession.send({ id: 50, method: 'tools/call', params: { name: 'ios_device_hub', arguments: {} } })
    await throwSession.send({ id: 51, method: 'tools/call', params: { name: 'ios_ui_snapshot', arguments: {} } })

    for (const id of [50, 51]) {
      const res = throwSession.byId(id)?.result as {
        isError?: boolean
        structuredContent: { hostSupported: boolean; hostSupportReason: string }
      }
      assert.equal(res.isError, undefined)
      assert.equal(res.structuredContent.hostSupported, false)
      assert.ok(!res.structuredContent.hostSupportReason.includes('secret-help-token'))
      assert.match(res.structuredContent.hostSupportReason, /Missing Xcode/)
    }

    // H4: Transient timeout in buildHubSnapshot returns isError: true ([COMMAND_FAILED]), NOT hostSupported: false
    const timeoutSession = createInMemorySession({
      deps: {
        ...harness.deps,
        async execSimctl(args) {
          if (args[0] === 'list') {
            return { exitCode: 124, timedOut: true, stdout: '', stderr: 'xcrun simctl list timed out' }
          }
          return harness.deps.execSimctl(args)
        },
      },
    })
    await timeoutSession.send({ id: 52, method: 'tools/call', params: { name: 'ios_ui_snapshot', arguments: {} } })
    const timeoutRes = timeoutSession.byId(52)?.result as {
      isError?: boolean
      structuredContent: { error?: { code: string } }
    }
    assert.equal(timeoutRes.isError, true)
    assert.equal(timeoutRes.structuredContent.error?.code, 'COMMAND_FAILED')

    // M10: Invalid non-empty state in ios_device_hub is rejected with INVALID_IDENTIFIER
    await send({ id: 53, method: 'tools/call', params: { name: 'ios_device_hub', arguments: { state: 'Bogus' } } })
    const badHubState = byId(53)?.result as { isError?: boolean; structuredContent: { error?: { code: string } } }
    assert.equal(badHubState.isError, true)
    assert.equal(badHubState.structuredContent.error?.code, 'INVALID_IDENTIFIER')

    // M9: Delta pinUdid/unpinUdid updates and conflict rejection
    await send({
      id: 54,
      method: 'tools/call',
      params: { name: 'ios_ui_prefs_update', arguments: { pinUdid: '11111111-1111-4111-8111-111111111111' } },
    })
    assert.deepEqual(
      (byId(54)?.result as { structuredContent: { prefs: { pinnedUdids: string[] } } }).structuredContent.prefs.pinnedUdids,
      ['11111111-1111-4111-8111-111111111111'],
    )
    await send({
      id: 55,
      method: 'tools/call',
      params: {
        name: 'ios_ui_prefs_update',
        arguments: { pinnedUdids: ['A'], pinUdid: 'B' },
      },
    })
    assert.equal((byId(55)?.result as { isError: boolean }).isError, true)

    // M3 & L6: tools/list includes annotations and notifications/cancelled aborts in-flight call signal
    await send({ id: 56, method: 'tools/list' })
    const toolsList = (byId(56)?.result as { tools: Array<{ name: string; annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean } }> }).tools
    assert.equal(toolsList.find((t) => t.name === 'ios_simulator_delete')?.annotations?.destructiveHint, true)
    assert.equal(toolsList.find((t) => t.name === 'ios_simulator_list')?.annotations?.readOnlyHint, true)

    // H3: runtimes & devicetypes include compact details in content[0].text
    await send({ id: 57, method: 'tools/call', params: { name: 'ios_simulator_manage', arguments: { action: 'runtimes' } } })
    assert.match((byId(57)?.result as { content: Array<{ text: string }> }).content[0]?.text ?? '', /SimRuntime\.iOS-26-5/)
    await send({ id: 58, method: 'tools/call', params: { name: 'ios_simulator_manage', arguments: { action: 'devicetypes' } } })
    assert.match((byId(58)?.result as { content: Array<{ text: string }> }).content[0]?.text ?? '', /SimDeviceType\.iPhone-17/)

    let abortedSignal: AbortSignal | undefined
    let resolveEntered: (() => void) | undefined
    const callEntered = new Promise<void>((r) => {
      resolveEntered = r
    })
    const cancelSentMessages: string[] = []
    const cancelMcp = createMcpServer({
      tools: SPECS,
      write: (line) => cancelSentMessages.push(line),
      call: (_name, _input, ctx) => {
        abortedSignal = ctx.signal
        resolveEntered?.()
        return new Promise((resolve) => {
          ctx.signal?.addEventListener(
            'abort',
            () => resolve({ text: 'aborted' }),
            { once: true },
          )
        })
      },
    })
    await cancelMcp.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL } }))
    const pendingCall = cancelMcp.receive(
      JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } }),
    )
    await callEntered
    await cancelMcp.receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 77 } }))
    await pendingCall
    assert.equal(abortedSignal?.aborted, true)
    assert.equal(
      cancelSentMessages.some((m) => (JSON.parse(m) as { id?: number }).id === 77),
      false,
    )

    const failingStore: PrefsStore = {
      async load() {
        throw new Error('EACCES Bearer store-secret-456')
      },
      async update() {
        throw new Error('EACCES')
      },
      async togglePin() {
        throw new Error('EACCES')
      },
      async unpin() {
        throw new Error('EACCES')
      },
    }
    const storeErrDispatcher = createToolDispatcher({ deps: throwingDeps, store: failingStore })
    const storeErrReply = await storeErrDispatcher.call(
      'ios_device_hub',
      {},
      { cwd: undefined, cwds: [], progress: () => {} },
    )
    assert.equal(storeErrReply.isError, true)
    assert.ok(storeErrReply.text.includes('[COMMAND_FAILED]'))
    assert.ok(!storeErrReply.text.includes('store-secret-456'))
  })

  test('ios_ui_prefs_update schema advertises nullable defaultRuntime and lastFilter and tools/call accepts null clearing', async () => {
    const { send, byId } = createInMemorySession()
    await send({ id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {} } })
    await send({ id: 2, method: 'tools/list' })

    const tools = (byId(2)?.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools
    const prefsSpec = tools.find((t) => t.name === 'ios_ui_prefs_update')
    assert.ok(prefsSpec)
    const specFromArray = SPECS.find((s) => s.name === 'ios_ui_prefs_update')
    assert.deepEqual(prefsSpec.inputSchema, specFromArray?.inputSchema)

    const props = prefsSpec.inputSchema.properties as {
      defaultRuntime: { type: unknown }
      lastFilter: {
        type: unknown
        properties: { state: { type: unknown }; runtime: { type: unknown }; query: { type: unknown } }
      }
    }
    assert.deepEqual(props.defaultRuntime.type, ['string', 'null'])
    assert.deepEqual(props.lastFilter.type, ['object', 'null'])
    assert.deepEqual(props.lastFilter.properties.state.type, ['string', 'null'])
    assert.deepEqual(props.lastFilter.properties.runtime.type, ['string', 'null'])
    assert.deepEqual(props.lastFilter.properties.query.type, ['string', 'null'])

    await send({
      id: 3,
      method: 'tools/call',
      params: {
        name: 'ios_ui_prefs_update',
        arguments: {
          defaultRuntime: 'iOS 26.5',
          lastFilter: { state: 'Booted', runtime: 'iOS 26.5', query: 'iPhone' },
        },
      },
    })
    assert.equal((byId(3)?.result as { isError?: boolean }).isError, undefined)

    await send({
      id: 4,
      method: 'tools/call',
      params: {
        name: 'ios_ui_prefs_update',
        arguments: {
          defaultRuntime: null,
          lastFilter: { state: null, runtime: null, query: null },
        },
      },
    })
    const res4 = byId(4)?.result as {
      isError?: boolean
      structuredContent: { prefs: { defaultRuntime?: string; lastFilter: Record<string, unknown> } }
    }
    assert.equal(res4.isError, undefined)
    assert.equal(res4.structuredContent.prefs.defaultRuntime, undefined)
    assert.deepEqual(res4.structuredContent.prefs.lastFilter, {})

    await send({
      id: 5,
      method: 'tools/call',
      params: {
        name: 'ios_ui_prefs_update',
        arguments: { lastFilter: null },
      },
    })
    const res5 = byId(5)?.result as {
      isError?: boolean
      structuredContent: { prefs: { lastFilter: Record<string, unknown> } }
    }
    assert.equal(res5.isError, undefined)
    assert.deepEqual(res5.structuredContent.prefs.lastFilter, {})
  })

  test('mcp server covers foldersOf/folderOf, roots/list caching & list_changed & timeout, resource read throw, invalid reply shape, and tools type validation', async () => {
    const dirA = '/tmp/ios-hub-root-a'
    const dirB = '/tmp/ios-hub-root-b'
    const uriA = pathToFileURL(dirA).href
    const uriB = pathToFileURL(dirB).href
    assert.deepEqual(
      foldersOf({
        roots: [
          { uri: uriA },
          { uri: uriA },
          { uri: 'https://example.com/ignored' },
          { uri: 'file://%' },
          { uri: 123 },
          { uri: uriB },
        ],
      }),
      [dirA, dirB],
    )
    assert.equal(foldersOf({ roots: 'not-an-array' }).length, 0)
    assert.equal(foldersOf(undefined).length, 0)
    assert.equal(folderOf({ roots: [{ uri: uriB }] }), dirB)
    assert.equal(folderOf(null), undefined)

    // roots/list concurrent sharing, notifications/roots/list_changed invalidation, resource throw, invalid reply shape
    const out: Record<string, unknown>[] = []
    const logs: string[] = []
    const observedContexts: CallContext[] = []
    let replyMode: 'ok' | 'invalid-shape' = 'ok'
    let rootsRequests = 0

    const mcp = createMcpServer({
      name: 'ios-device-hub',
      version: '0.1.0',
      tools: SPECS,
      resources: [
        {
          uri: HUB_URI,
          name: 'Broken Resource',
          mimeType: HUB_MIME,
          read: async () => {
            throw new Error('resource-secret glpat-secret1234567890')
          },
        },
      ],
      write: (line) => {
        const msg = JSON.parse(line) as Record<string, unknown>
        out.push(msg)
        if (msg.method === 'roots/list') {
          rootsRequests += 1
        }
      },
      log: (text) => logs.push(text),
      rootsTimeoutMs: 40,
      call: async (_name, _input, context) => {
        observedContexts.push(context)
        if (replyMode === 'invalid-shape') {
          return 'not-an-object' as unknown as { text: string }
        }
        return { text: 'ok' }
      },
    })

    const send = (message: Record<string, unknown>) =>
      mcp.receive(JSON.stringify({ jsonrpc: '2.0', ...message }))

    await send({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL, capabilities: { roots: {} } },
    })

    // Two concurrent tools/call share one in-flight roots/list request
    const p1 = send({ id: 2, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })
    const p2 = send({ id: 3, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(rootsRequests, 1)
    const rootsReq = out.find((m) => m.method === 'roots/list') as { id: string }
    await mcp.receive(JSON.stringify({ jsonrpc: '2.0', id: rootsReq.id, result: { roots: [{ uri: uriA }] } }))
    await Promise.all([p1, p2])
    assert.equal(observedContexts[0]?.cwd, dirA)
    assert.deepEqual(observedContexts[1]?.cwds, [dirA])

    // Subsequent call uses cached roots without issuing a second roots/list
    await send({ id: 4, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })
    assert.equal(rootsRequests, 1)

    // notifications/roots/list_changed invalidates cache, and rootsTimeoutMs fallback triggers
    await mcp.receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' }))
    await send({ id: 5, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })
    assert.equal(rootsRequests, 2)

    // Throwing resource handler -> -32603 + redacted log
    await send({ id: 6, method: 'resources/read', params: { uri: HUB_URI } })
    const resErr = out.find((m) => m.id === 6)?.error as { code: number; message: string }
    assert.equal(resErr.code, -32603)
    assert.ok(logs.some((l) => l.includes('glpat-***') && !l.includes('glpat-secret1234567890')))

    // Invalid reply shape from deps.call -> COMMAND_FAILED generic error
    replyMode = 'invalid-shape'
    await send({ id: 7, method: 'tools/call', params: { name: 'ios_simulator_list', arguments: {} } })
    const badReply = out.find((m) => m.id === 7)?.result as {
      isError: boolean
      structuredContent: { error: { code: string } }
    }
    assert.equal(badReply.isError, true)
    assert.equal(badReply.structuredContent.error.code, 'COMMAND_FAILED')

    // Direct tools.ts argument validation & unknown tool -> INVALID_IDENTIFIER
    const dispatcher = createToolDispatcher({ deps: createFakeSimctlHarness().deps })
    const ctx: CallContext = { cwd: undefined, cwds: [], progress: () => {} }
    for (const [toolName, args] of [
      ['ios_simulator_list', { state: 123 }],
      ['ios_simulator_list', { availableOnly: 'yes' }],
      ['ios_simulator_create', { name: 123, deviceType: 'iPhone 17' }],
      ['ios_ui_prefs_update', { pinnedUdids: 'not-array' }],
      ['ios_ui_prefs_update', { pinnedUdids: [123] }],
      ['ios_ui_prefs_update', { defaultRuntime: 42 }],
      ['ios_ui_prefs_update', { lastFilter: 'bad-filter' }],
      ['nonexistent_tool', {}],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = await dispatcher.call(toolName, args, ctx)
      assert.equal(r.isError, true)
      assert.equal((r.structuredContent?.error as { code: string }).code, 'INVALID_IDENTIFIER')
    }
  })
})

describe('ios-device-hub spawned stdio MCP server (cross-platform, zero real simulators)', () => {
  test('serves initialize, tools/list, resources/read fallback & override, and persists prefs across respawn', async () => {
    const manifest = JSON.parse(readFileSync(PLUGIN_JSON_PATH, 'utf8')) as { version: string }
    const root = mkdtempSync(join(tmpdir(), 'ios-hub-stdio-'))
    const dataDir = join(root, 'data')
    const overrideHtmlPath = join(root, 'override-app.html')
    writeFileSync(overrideHtmlPath, '<!DOCTYPE html><html><body>custom-override</body></html>', 'utf8')

    // Build an env where xcrun is unavailable even on macOS
    const strippedEnv: NodeJS.ProcessEnv = { ...process.env, PATH: '/nonexistent' }
    delete strippedEnv.IOS_DEVICE_HUB_APP_HTML

    const client1 = spawnMcpClient([`--data-dir=${dataDir}`], strippedEnv)
    try {
      const initRes = await client1.request('initialize', { protocolVersion: PROTOCOL, capabilities: {} })
      assert.deepEqual((initRes.result as { serverInfo: { name: string; version: string } }).serverInfo, {
        name: 'ios-device-hub',
        version: manifest.version,
      })
      client1.notify('notifications/initialized')

      const pingRes = await client1.request('ping')
      assert.deepEqual(pingRes.result, {})

      const invalidReq = await client1.sendRaw('null')
      assert.equal((invalidReq.error as { code: number }).code, -32600)

      const listToolsRes = await client1.request('tools/list')
      const tools = (listToolsRes.result as { tools: Array<{ name: string }> }).tools
      assert.equal(tools.length, 10)

      const unknownToolRes = await client1.request('tools/call', { name: 'ios_does_not_exist', arguments: {} })
      assert.equal((unknownToolRes.error as { code: number }).code, -32602)

      const resourcesRes = await client1.request('resources/list')
      assert.equal((resourcesRes.result as { resources: Array<{ uri: string }> }).resources[0]?.uri, HUB_URI)

      const readHtmlRes = await client1.request('resources/read', { uri: HUB_URI })
      const htmlContent = (readHtmlRes.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }).contents[0]!
      assert.equal(htmlContent.uri, HUB_URI)
      assert.equal(htmlContent.mimeType, HUB_MIME)
      assert.ok(htmlContent.text.includes('<!DOCTYPE html>'))

      // Persist preferences
      const updatePrefsRes = await client1.request('tools/call', {
        name: 'ios_ui_prefs_update',
        arguments: {
          pinnedUdids: ['AAAAAAAA-1111-4111-8111-111111111111'],
          defaultRuntime: 'iOS 27.0',
          lastFilter: { state: 'Booted', query: 'iPhone' },
        },
      })
      assert.equal((updatePrefsRes.result as { isError?: boolean }).isError, undefined)

      // Unsupported host degrades gracefully on Hub / Snapshot and returns [UNSUPPORTED_PLATFORM] on lifecycle list
      const hubRes = await client1.request('tools/call', { name: 'ios_device_hub', arguments: {} })
      assert.equal((hubRes.result as { isError?: boolean }).isError, undefined)
      assert.equal(
        (hubRes.result as { structuredContent: { hostSupported: boolean } }).structuredContent.hostSupported,
        false,
      )

      const listErr = await client1.request('tools/call', { name: 'ios_simulator_list', arguments: {} })
      const listErrPayload = listErr.result as {
        isError: boolean
        content: Array<{ text: string }>
        structuredContent: { error: { code: string } }
      }
      assert.equal(listErrPayload.isError, true)
      assert.ok(listErrPayload.content[0]?.text.includes('[UNSUPPORTED_PLATFORM]'))
      assert.equal(listErrPayload.structuredContent.error.code, 'UNSUPPORTED_PLATFORM')
    } finally {
      await client1.close()
    }

    // Respawn with IOS_DEVICE_HUB_APP_HTML override and verify persisted prefs survive
    const client2 = spawnMcpClient([`--data-dir=${dataDir}`], {
      ...strippedEnv,
      IOS_DEVICE_HUB_APP_HTML: overrideHtmlPath,
    })
    try {
      await client2.request('initialize', { protocolVersion: PROTOCOL, capabilities: {} })
      const readOverrideRes = await client2.request('resources/read', { uri: HUB_URI })
      assert.equal(
        (readOverrideRes.result as { contents: Array<{ text: string }> }).contents[0]?.text,
        '<!DOCTYPE html><html><body>custom-override</body></html>',
      )

      const snapRes = await client2.request('tools/call', { name: 'ios_ui_snapshot', arguments: {} })
      const snapSC = (snapRes.result as {
        structuredContent: {
          hostSupported: boolean
          prefs: { pinnedUdids: string[]; defaultRuntime?: string; lastFilter: { state?: string; query?: string } }
        }
      }).structuredContent
      assert.equal(snapSC.hostSupported, false)
      assert.deepEqual(snapSC.prefs.pinnedUdids, ['AAAAAAAA-1111-4111-8111-111111111111'])
      assert.equal(snapSC.prefs.defaultRuntime, 'iOS 27.0')
      assert.deepEqual(snapSC.prefs.lastFilter, { state: 'Booted', query: 'iPhone' })
    } finally {
      await client2.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  if (process.platform === 'darwin') {
    test('darwin PATH-shimmed spawned stdio E2E executes full lifecycle without touching real xcrun', async () => {
      const root = mkdtempSync(join(tmpdir(), 'ios-hub-darwin-shim-'))
      const binDir = join(root, 'bin')
      const dataDir = join(root, 'data')
      const stateFile = join(root, 'simctl-state.json')
      mkdirSync(binDir, { recursive: true })

      writeFileSync(
        stateFile,
        JSON.stringify({
          deviceTypes: [
            {
              productFamily: 'iPhone',
              bundlePath: '/dt/iPhone 17',
              maxRuntimeVersion: 4294967295,
              maxRuntimeVersionString: '65535.255.255',
              identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
              modelIdentifier: 'iPhone18,3',
              minRuntimeVersionString: '26.0.0',
              minRuntimeVersion: 1703936,
              name: 'iPhone 17',
            },
          ],
          runtimes: [
            {
              isAvailable: true,
              version: '26.5',
              isInternal: false,
              buildversion: '23F79',
              supportedArchitectures: ['arm64'],
              supportedDeviceTypes: [
                {
                  bundlePath: '/dt/iPhone 17',
                  name: 'iPhone 17',
                  productFamily: 'iPhone',
                  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                },
              ],
              identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
              platform: 'iOS',
              bundlePath: '/rt/iOS-26-5',
              runtimeRoot: '/rt/iOS-26-5/root',
              name: 'iOS 26.5',
            },
          ],
          devices: [],
        }),
        'utf8',
      )

      const xcrunScriptPath = join(binDir, 'xcrun.mjs')
      writeFileSync(
        xcrunScriptPath,
        `import { readFileSync, writeFileSync } from 'node:fs';
const statePath = process.env.FAKE_SIMCTL_STATE;
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === '--find' && args[1] === 'simctl') {
  console.log('/fake/simctl');
  process.exit(0);
}
if (args[0] !== 'simctl') {
  console.error('unexpected xcrun args: ' + args.join(' '));
  process.exit(1);
}
const sub = args[1];
if (sub === 'help') {
  console.log('usage: simctl');
  process.exit(0);
}
if (sub === 'list') {
  const grouped = { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': state.devices };
  console.log(JSON.stringify({ devicetypes: state.deviceTypes, runtimes: state.runtimes, devices: grouped, pairs: {} }));
  process.exit(0);
}
if (sub === 'create') {
  const udid = '99999999-9999-4999-8999-999999999999';
  state.devices.push({
    udid,
    name: args[2],
    state: 'Shutdown',
    isAvailable: true,
    deviceTypeIdentifier: args[3],
    runtimeIdentifier: args[4] || 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
  });
  writeFileSync(statePath, JSON.stringify(state));
  console.log(udid);
  process.exit(0);
}
if (sub === 'boot') {
  const dev = state.devices.find((d) => d.udid === args[2]);
  if (!dev) { console.error('Invalid device'); process.exit(148); }
  dev.state = 'Booted';
  writeFileSync(statePath, JSON.stringify(state));
  process.exit(0);
}
if (sub === 'bootstatus') {
  console.log('Status=2 (Waiting on Data Migration), isTerminal=NO');
  console.log('Status=4 (Finished), isTerminal=YES');
  process.exit(0);
}
if (sub === 'shutdown') {
  const dev = state.devices.find((d) => d.udid === args[2]);
  if (!dev) { console.error('Invalid device'); process.exit(148); }
  dev.state = 'Shutdown';
  writeFileSync(statePath, JSON.stringify(state));
  process.exit(0);
}
if (sub === 'delete') {
  state.devices = state.devices.filter((d) => d.udid !== args[2]);
  writeFileSync(statePath, JSON.stringify(state));
  process.exit(0);
}
if (sub === 'io' && args[3] === 'screenshot') {
  const outPath = args[args.length - 1];
  writeFileSync(outPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  process.exit(0);
}
console.error('unexpected simctl subcommand: ' + sub);
process.exit(1);
`,
        'utf8',
      )

      const xcrunShimPath = join(binDir, 'xcrun')
      writeFileSync(
        xcrunShimPath,
        `#!/bin/sh\nexec "${process.execPath}" "${xcrunScriptPath}" "$@"\n`,
        'utf8',
      )
      chmodSync(xcrunShimPath, 0o755)

      const openShimPath = join(binDir, 'open')
      writeFileSync(openShimPath, '#!/bin/sh\nexit 0\n', 'utf8')
      chmodSync(openShimPath, 0o755)

      const client = spawnMcpClient([`--data-dir=${dataDir}`], {
        ...process.env,
        PATH: `${binDir}:/bin`,
        FAKE_SIMCTL_STATE: stateFile,
      })

      try {
        await client.request('initialize', { protocolVersion: PROTOCOL, capabilities: {} })
        client.notify('notifications/initialized')

        const hubRes = await client.request('tools/call', { name: 'ios_device_hub', arguments: {} })
        assert.equal(
          (hubRes.result as { structuredContent: { hostSupported: boolean } }).structuredContent.hostSupported,
          true,
        )

        const createRes = await client.request('tools/call', {
          name: 'ios_simulator_create',
          arguments: { name: 'Shim Phone', deviceType: 'iPhone 17' },
        })
        const udid = (createRes.result as { structuredContent: { udid: string } }).structuredContent.udid
        assert.equal(udid, '99999999-9999-4999-8999-999999999999')

        const startRes = await client.request('tools/call', {
          name: 'ios_simulator_start',
          arguments: { udid, waitForBoot: true, openGui: true },
          _meta: { progressToken: 'darwin-shim-boot' },
        })
        const startSC = (startRes.result as { structuredContent: { bootWaited: boolean; guiOpened: boolean } }).structuredContent
        assert.equal(startSC.bootWaited, true)
        assert.equal(startSC.guiOpened, true)

        const progressCount = client
          .getNotifications()
          .filter(
            (n) =>
              n.method === 'notifications/progress' &&
              (n.params as { progressToken?: unknown }).progressToken === 'darwin-shim-boot',
          ).length
        assert.equal(progressCount, 2)

        const shotRes = await client.request('tools/call', {
          name: 'ios_simulator_manage',
          arguments: { action: 'screenshot', udid },
        })
        const shotPayload = shotRes.result as {
          content: Array<{ type: string; mimeType?: string; data?: string }>
          structuredContent: { mimeType: string; byteLength: number; pngBase64?: string }
        }
        assert.equal(shotPayload.content[1]?.type, 'image')
        assert.equal(shotPayload.structuredContent.pngBase64, undefined)
        assert.ok(shotPayload.structuredContent.byteLength >= 8)
        assert.equal(
          Buffer.from(shotPayload.content[1]?.data ?? '', 'base64').subarray(0, 4).toString('hex'),
          '89504e47',
        )

        const uiShotRes = await client.request('tools/call', {
          name: 'ios_ui_screenshot',
          arguments: { udid },
        })
        assert.equal(
          (uiShotRes.result as { structuredContent: { mimeType: string } }).structuredContent.mimeType,
          'image/png',
        )

        await client.request('tools/call', { name: 'ios_simulator_stop', arguments: { udid } })
        const delRes = await client.request('tools/call', { name: 'ios_simulator_delete', arguments: { udid } })
        assert.equal(
          (delRes.result as { structuredContent: { deleted: Array<{ udid: string }> } }).structuredContent.deleted[0]?.udid,
          udid,
        )
      } finally {
        await client.close()
        rmSync(root, { recursive: true, force: true })
      }
    })
  }

  test('supports space-separated --data-dir <dir> CLI flag and exits promptly on SIGTERM during hanging bootstatus', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ios-hub-sigterm-'))
    const dataDir = join(root, 'spaced data')
    const binDir = join(root, 'bin')
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(binDir, { recursive: true })

    try {
      // 1. Verify space-separated `--data-dir <dir>` across all platforms
      const client = spawnMcpClient(['--data-dir', dataDir], { ...process.env, PATH: '/nonexistent' })
      try {
        await client.request('initialize', { protocolVersion: PROTOCOL, capabilities: {} })
        client.notify('notifications/initialized')
        const upd = await client.request('tools/call', {
          name: 'ios_ui_prefs_update',
          arguments: { defaultRuntime: 'iOS 26.5' },
        })
        assert.equal((upd.result as { isError?: boolean }).isError, undefined)
        assert.equal(existsSync(join(dataDir, 'ios-device-hub-state.json')), true)
      } finally {
        await client.close()
      }

      // 2. On darwin, verify SIGTERM aborts in-flight hanging bootstatus child process within <1500ms with exit code 0
      if (process.platform === 'darwin') {
        const xcrunScript = join(binDir, 'xcrun-hang.mjs')
        writeFileSync(
          xcrunScript,
          `const args = process.argv.slice(2);
if (args[1] === 'list') {
  console.log(JSON.stringify({
    devicetypes: [],
    runtimes: [{
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      name: 'iOS 26.5',
      platform: 'iOS',
      version: '26.5',
      buildversion: '23F79',
      isAvailable: true,
      isInternal: false,
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [],
      bundlePath: '/rt',
      runtimeRoot: '/rt/root',
    }],
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [{
        udid: '88888888-8888-4888-8888-888888888888',
        name: 'HangSim',
        state: 'Booting',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      }],
    },
    pairs: {},
  }));
  process.exit(0);
}
if (args[1] === 'bootstatus') {
  console.log('Status=1 (Waiting), isTerminal=NO');
  setInterval(() => {}, 1000);
} else {
  process.exit(0);
}`,
          'utf8',
        )
        const xcrunShim = join(binDir, 'xcrun')
        writeFileSync(xcrunShim, `#!/bin/sh\nexec "${process.execPath}" "${xcrunScript}" "$@"\n`, 'utf8')
        chmodSync(xcrunShim, 0o755)

        const child = spawn(process.execPath, [MAIN_PATH, '--data-dir', dataDir], {
          env: { ...process.env, PATH: `${binDir}:/bin` },
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
        let sawProgress = false
        let resolveProgress!: () => void
        const progressReady = new Promise<void>((resolve) => {
          resolveProgress = resolve
        })
        let resolveInit!: () => void
        const initReady = new Promise<void>((resolve) => {
          resolveInit = resolve
        })
        rl.on('line', (line) => {
          if (!line.trim()) return
          const msg = JSON.parse(line) as { id?: number; method?: string }
          if (msg.id === 1) resolveInit()
          if (msg.method === 'notifications/progress' && !sawProgress) {
            sawProgress = true
            resolveProgress()
          }
        })

        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {} } })}\n`,
        )
        await initReady
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
        )
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'ios_simulator_manage',
              arguments: { action: 'bootstatus', udid: '88888888-8888-4888-8888-888888888888' },
              _meta: { progressToken: 'hang-bootstatus' },
            },
          })}\n`,
        )

        await progressReady
        const exitPromise = new Promise<{ code: number | null; elapsed: number }>((resolve) => {
          const startedAt = Date.now()
          child.once('exit', (code) => {
            resolve({ code, elapsed: Date.now() - startedAt })
          })
          child.kill('SIGTERM')
        })

        const { code, elapsed } = await exitPromise
        rl.close()
        assert.equal(code, 0)
        assert.ok(elapsed < 1500, `Expected server to exit in <1500ms on SIGTERM, took ${elapsed}ms`)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
