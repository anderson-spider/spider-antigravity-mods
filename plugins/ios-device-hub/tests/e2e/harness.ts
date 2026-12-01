import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  ENV_CAPTURE_ENV_VARS,
  ENV_FAULT_FILE,
  ENV_LOG_FILE,
  ENV_STATE_FILE,
  atomicWriteJson,
  createDefaultFakeSimState,
  normalizeFaultStore,
  readJsonSafe,
  withFileLock,
  type FakeCommandLogEntry,
  type FakeFaultRule,
  type FakeFaultStore,
  type FakeOpenCallEntry,
  type FakeSimDevice,
  type FakeSimDeviceState,
  type FakeSimDeviceType,
  type FakeSimPair,
  type FakeSimPairEndpoint,
  type FakeSimPlatform,
  type FakeSimRuntime,
  type FakeSimState,
  type FakeProductFamily,
  type FakeSupportedDeviceTypeRef,
} from './fake-xcrun.ts'

export type {
  FakeCommandLogEntry,
  FakeFaultRule,
  FakeFaultStore,
  FakeOpenCallEntry,
  FakeProductFamily,
  FakeSimDevice,
  FakeSimDeviceState,
  FakeSimDeviceType,
  FakeSimPair,
  FakeSimPairEndpoint,
  FakeSimPlatform,
  FakeSimRuntime,
  FakeSimState,
  FakeSupportedDeviceTypeRef,
}
export { createDefaultFakeSimState }

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const FAKE_XCRUN_PATH = path.join(THIS_DIR, 'fake-xcrun.ts')
const DEFAULT_SERVER_ENTRYPOINT = fileURLToPath(new URL('../../server/main.ts', import.meta.url))
const DEFAULT_PROTOCOL_VERSION = '2025-06-18'

export interface FakeSimSeed {
  state?: Partial<FakeSimState>
  faults?: FakeFaultRule[]
  captureEnvKeys?: string[]
  initialDataFiles?: Record<string, string>
}

export interface FakeSimEnv {
  readonly rootDir: string
  readonly dataDir: string
  readonly shimDir: string
  readonly stateFilePath: string
  readonly faultConfigPath: string
  readonly commandLogPath: string
  readonly captureEnvKeys: string[]
  getState(): Promise<FakeSimState>
  setState(next: Partial<FakeSimState>): Promise<void>
  setFault(fault: FakeFaultRule): Promise<void>
  setFaults(faults: FakeFaultRule[]): Promise<void>
  clearFaults(): Promise<void>
  resetFaults(): Promise<void>
  getCommandLog(): Promise<FakeCommandLogEntry[]>
  getOpenCalls(): Promise<FakeOpenCallEntry[]>
  clearCommandLog(): Promise<void>
  cleanup(): Promise<void>
}

export interface ProgressNotification {
  progressToken: string | number
  progress: number
  total?: number
  message?: string
}

export interface InitializeResult {
  protocolVersion: string
  capabilities: Record<string, unknown>
  serverInfo: { name: string; version: string }
}

export interface ToolInfo {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  _meta?: Record<string, unknown>
}

export interface ResourceInfo {
  uri: string
  name: string
  description?: string
  mimeType: string
  _meta?: Record<string, unknown>
}

export interface ResourceContent {
  uri: string
  mimeType?: string
  text?: string
  blob?: string
  _meta?: Record<string, unknown>
}

export interface ParsedToolCallResult<TStructured = Record<string, unknown>> {
  isError: boolean
  text: string
  content: Array<{ type: string; text?: string; [k: string]: unknown }>
  structuredContent: TStructured | undefined
  progressNotifications: ProgressNotification[]
  raw: Record<string, unknown>
}

export interface ParsedToolError {
  code: string | undefined
  message: string
  structuredContent: Record<string, unknown> | undefined
  text: string
}

export interface StartMcpServerOptions {
  env?: FakeSimEnv
  dataDir?: string
  extraEnv?: Record<string, string | undefined>
  stripXcrunFromPath?: boolean
  entrypoint?: string
  serverPath?: string
  roots?: string[]
  requestTimeoutMs?: number
  cliArgs?: string[]
  cwd?: string
}

export interface McpClient {
  readonly pid: number | undefined
  initialize(opts?: {
    protocolVersion?: string
    capabilities?: Record<string, unknown>
    clientInfo?: { name: string; version: string }
  }): Promise<InitializeResult>
  sendRawLine(line: string): void
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  notify(method: string, params?: Record<string, unknown>): void
  ping(): Promise<Record<string, unknown>>
  listTools(): Promise<ToolInfo[]>
  callTool<TStructured = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
    opts?: { progressToken?: string | number | false; timeoutMs?: number },
  ): Promise<ParsedToolCallResult<TStructured>>
  listResources(): Promise<ResourceInfo[]>
  readResource(uri: string): Promise<ResourceContent[]>
  getStderr(): string
  getExitCode(): number | null
  getProtocolError(): Error | undefined
  close(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

function mergeFakeSimState(base: FakeSimState, patch?: Partial<FakeSimState>): FakeSimState {
  return {
    devicetypes: patch?.devicetypes ?? base.devicetypes,
    runtimes: patch?.runtimes ?? base.runtimes,
    devices: patch?.devices ?? base.devices,
    pairs: patch?.pairs ?? base.pairs,
    openCalls: patch?.openCalls ?? base.openCalls,
    commandLog: patch?.commandLog ?? base.commandLog,
  }
}

export function getServerEntrypointPath(): string {
  return DEFAULT_SERVER_ENTRYPOINT
}

export function hasServerEntrypoint(entryPath?: string): boolean {
  return fs.existsSync(entryPath ?? DEFAULT_SERVER_ENTRYPOINT)
}

export function requireServerOrSkip(t: TestContext, entryPath?: string): boolean {
  const resolved = entryPath ?? DEFAULT_SERVER_ENTRYPOINT
  if (hasServerEntrypoint(resolved)) {
    return true
  }
  if (process.env.E2E_REQUIRE_SERVER === '1') {
    throw new Error(`Required MCP server entrypoint not found at ${resolved} (E2E_REQUIRE_SERVER=1)`)
  }
  t.skip(`MCP server entrypoint not found at ${resolved}`)
  return false
}

export async function createFakeSimEnv(seed: FakeSimSeed = {}): Promise<FakeSimEnv> {
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ios-device-hub-e2e-'))
  const dataDir = path.join(rootDir, 'data')
  const shimDir = path.join(rootDir, 'bin')
  const stateFilePath = path.join(rootDir, 'state.json')
  const faultConfigPath = path.join(rootDir, 'faults.json')
  const commandLogPath = path.join(rootDir, 'command-log.json')

  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(shimDir, { recursive: true })

  if (seed.initialDataFiles) {
    for (const [relPath, content] of Object.entries(seed.initialDataFiles)) {
      const target = path.join(dataDir, relPath)
      await fsp.mkdir(path.dirname(target), { recursive: true })
      await fsp.writeFile(target, content, 'utf8')
    }
  }

  const initialState = mergeFakeSimState(createDefaultFakeSimState(), seed.state)
  atomicWriteJson(stateFilePath, initialState)

  const initialFaultStore: FakeFaultStore = normalizeFaultStore({
    rules: seed.faults ? [...seed.faults] : [],
    callCounts: {},
    nextRuleId: 1,
  })
  atomicWriteJson(faultConfigPath, initialFaultStore)
  atomicWriteJson(commandLogPath, [])

  const nodeBin = shQuote(process.execPath)
  const fakeScript = shQuote(FAKE_XCRUN_PATH)

  const xcrunShimPath = path.join(shimDir, 'xcrun')
  await fsp.writeFile(
    xcrunShimPath,
    `#!/bin/sh\nexec ${nodeBin} ${fakeScript} --shim-mode=xcrun "$@"\n`,
    { mode: 0o755 },
  )
  await fsp.chmod(xcrunShimPath, 0o755)

  const openShimPath = path.join(shimDir, 'open')
  await fsp.writeFile(
    openShimPath,
    `#!/bin/sh\nexec ${nodeBin} ${fakeScript} --shim-mode=open "$@"\n`,
    { mode: 0o755 },
  )
  await fsp.chmod(openShimPath, 0o755)

  const captureEnvKeys = seed.captureEnvKeys ? [...seed.captureEnvKeys] : []

  const clearFaultsImpl = async (): Promise<void> => {
    withFileLock(faultConfigPath, () => {
      atomicWriteJson(faultConfigPath, { rules: [], callCounts: {}, nextRuleId: 1 } satisfies FakeFaultStore)
    })
  }

  return {
    rootDir,
    dataDir,
    shimDir,
    stateFilePath,
    faultConfigPath,
    commandLogPath,
    captureEnvKeys,
    async getState() {
      return withFileLock(stateFilePath, () =>
        readJsonSafe<FakeSimState>(stateFilePath, createDefaultFakeSimState()),
      )
    },
    async setState(next) {
      withFileLock(stateFilePath, () => {
        const current = readJsonSafe<FakeSimState>(stateFilePath, createDefaultFakeSimState())
        const merged = mergeFakeSimState(current, next)
        atomicWriteJson(stateFilePath, merged)
      })
    },
    async setFault(fault) {
      withFileLock(faultConfigPath, () => {
        const raw = readJsonSafe<FakeFaultStore | FakeFaultRule[]>(faultConfigPath, {
          rules: [],
          callCounts: {},
          nextRuleId: 1,
        })
        const current = normalizeFaultStore(raw)
        let nextId = current.nextRuleId ?? 1
        let assigned: FakeFaultRule
        if (typeof fault.id === 'string' && fault.id.length > 0) {
          assigned = { ...fault }
          const match = /^rule-(\d+)$/.exec(fault.id)
          if (match?.[1]) {
            const parsed = Number.parseInt(match[1], 10)
            if (Number.isFinite(parsed) && parsed >= nextId) {
              nextId = parsed + 1
            }
          }
        } else {
          assigned = { ...fault, id: `rule-${nextId}` }
          nextId += 1
        }
        current.nextRuleId = nextId
        current.rules.push(assigned)
        atomicWriteJson(faultConfigPath, current)
      })
    },
    async setFaults(faults) {
      withFileLock(faultConfigPath, () => {
        atomicWriteJson(
          faultConfigPath,
          normalizeFaultStore({ rules: [...faults], callCounts: {}, nextRuleId: 1 }),
        )
      })
    },
    clearFaults: clearFaultsImpl,
    resetFaults: clearFaultsImpl,
    async getCommandLog() {
      return withFileLock(stateFilePath, () => {
        const state = readJsonSafe<FakeSimState>(stateFilePath, createDefaultFakeSimState())
        return state.commandLog
      })
    },
    async getOpenCalls() {
      return withFileLock(stateFilePath, () => {
        const state = readJsonSafe<FakeSimState>(stateFilePath, createDefaultFakeSimState())
        return state.openCalls
      })
    },
    async clearCommandLog() {
      withFileLock(stateFilePath, () => {
        const state = readJsonSafe<FakeSimState>(stateFilePath, createDefaultFakeSimState())
        state.commandLog = []
        state.openCalls = []
        atomicWriteJson(stateFilePath, state)
      })
      withFileLock(commandLogPath, () => {
        atomicWriteJson(commandLogPath, [])
      })
    },
    async cleanup() {
      await fsp.rm(rootDir, { recursive: true, force: true })
    },
  }
}

function buildStrippedPath(basePath: string | undefined, nodeOnlyDir: string): string {
  const parts = (basePath ?? '').split(path.delimiter).filter(Boolean)
  const kept = parts.filter((dir) => {
    try {
      return !fs.existsSync(path.join(dir, 'xcrun'))
    } catch {
      return true
    }
  })
  return [nodeOnlyDir, ...kept].join(path.delimiter)
}

export async function startMcpServer(options: StartMcpServerOptions = {}): Promise<McpClient> {
  const entryPath = options.entrypoint ?? options.serverPath ?? DEFAULT_SERVER_ENTRYPOINT
  const dataDir = options.dataDir ?? options.env?.dataDir
  const defaultTimeoutMs = options.requestTimeoutMs ?? 15_000

  const childEnv: NodeJS.ProcessEnv = { ...process.env }
  let tempNodeBinDir: string | undefined

  if (options.env) {
    childEnv[ENV_STATE_FILE] = options.env.stateFilePath
    childEnv[ENV_FAULT_FILE] = options.env.faultConfigPath
    childEnv[ENV_LOG_FILE] = options.env.commandLogPath
    if (options.env.captureEnvKeys.length > 0) {
      childEnv[ENV_CAPTURE_ENV_VARS] = JSON.stringify(options.env.captureEnvKeys)
    }
  }

  if (options.stripXcrunFromPath) {
    tempNodeBinDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ios-e2e-node-bin-'))
    const nodeLink = path.join(tempNodeBinDir, 'node')
    await fsp.symlink(process.execPath, nodeLink)
    childEnv.PATH = buildStrippedPath(childEnv.PATH, tempNodeBinDir)
  } else if (options.env) {
    const existingPath = childEnv.PATH ?? ''
    childEnv.PATH = existingPath ? `${options.env.shimDir}${path.delimiter}${existingPath}` : options.env.shimDir
  }

  if (options.extraEnv) {
    for (const [k, v] of Object.entries(options.extraEnv)) {
      if (v === undefined) {
        delete childEnv[k]
      } else {
        childEnv[k] = v
      }
    }
  }

  const spawnArgs = [entryPath]
  if (dataDir) {
    spawnArgs.push(`--data-dir=${dataDir}`)
  }
  if (options.cliArgs) {
    spawnArgs.push(...options.cliArgs)
  }

  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, spawnArgs, {
    cwd: options.cwd ?? process.cwd(),
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let nextId = 1
  let nextProgressId = 1
  let stderr = ''
  let exitCode: number | null = null
  let protocolError: Error | undefined
  let stdinError: Error | undefined
  let spawnError: Error | undefined
  let closing = false
  const roots = options.roots ? [...options.roots] : undefined

  const pending = new Map<
    number,
    {
      resolve: (msg: Record<string, unknown>) => void
      reject: (err: Error) => void
      timer: NodeJS.Timeout
      method: string
    }
  >()
  const progressCollectors = new Map<string | number, ProgressNotification[]>()

  const isIgnorableStreamError = (err: unknown): boolean => {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' || code === 'ECONNRESET'
  }

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk
  })

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })

  const rejectAllPending = (reason: string): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(`${reason}. stderr: ${stderr}`))
    }
    pending.clear()
  }

  const recordProtocolError = (reason: string): void => {
    if (!protocolError) {
      protocolError = new Error(`${reason}. stderr: ${stderr}`)
    }
    rejectAllPending(reason)
  }

  const writeToStdin = (payload: string): boolean => {
    if (closing || child.stdin.destroyed || child.stdin.writableEnded || !child.stdin.writable) {
      return false
    }
    try {
      child.stdin.write(payload, (err) => {
        if (err) {
          stdinError = err
          if (!(closing && isIgnorableStreamError(err))) {
            rejectAllPending(`MCP server stdin write error: ${err.message}`)
          }
        }
      })
      return true
    } catch (err) {
      const asErr = err instanceof Error ? err : new Error(String(err))
      stdinError = asErr
      if (!(closing && isIgnorableStreamError(asErr))) {
        rejectAllPending(`MCP server stdin write error: ${asErr.message}`)
      }
      return false
    }
  }

  child.on('error', (err) => {
    spawnError = err
    rejectAllPending(`MCP server process error: ${err.message}`)
  })

  child.stdin.on('error', (err) => {
    stdinError = err
    if (closing && isIgnorableStreamError(err)) {
      return
    }
    rejectAllPending(`MCP server stdin error: ${err.message}`)
  })

  rl.on('line', (line) => {
    if (!line.trim()) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (err) {
      recordProtocolError(`Non-JSON line on MCP stdout: ${line} (${String(err)})`)
      return
    }
    if (!isRecord(parsed)) {
      recordProtocolError(`Unexpected non-object JSON-RPC message: ${line}`)
      return
    }

    if (parsed.method === 'roots/list' && parsed.id !== undefined && parsed.id !== null) {
      const response = {
        jsonrpc: '2.0',
        id: parsed.id,
        result: {
          roots: (roots ?? []).map((dir) => ({
            uri: pathToFileURL(dir).href,
            name: path.basename(dir),
          })),
        },
      }
      writeToStdin(`${JSON.stringify(response)}\n`)
      return
    }

    if (parsed.method === 'notifications/progress' && isRecord(parsed.params)) {
      const token = parsed.params.progressToken
      const progress = parsed.params.progress
      if ((typeof token === 'string' || typeof token === 'number') && typeof progress === 'number') {
        const list = progressCollectors.get(token)
        if (list) {
          const note: ProgressNotification = {
            progressToken: token,
            progress,
            ...(typeof parsed.params.total === 'number' ? { total: parsed.params.total } : {}),
            ...(typeof parsed.params.message === 'string' ? { message: parsed.params.message } : {}),
          }
          list.push(note)
        }
      }
      return
    }

    if (typeof parsed.id === 'number') {
      const waiter = pending.get(parsed.id)
      if (waiter) {
        clearTimeout(waiter.timer)
        pending.delete(parsed.id)
        waiter.resolve(parsed)
      }
    }
  })

  child.on('exit', (code, signal) => {
    exitCode = code
    if (pending.size > 0) {
      rejectAllPending(`MCP server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`)
    }
  })

  const sendRequest = (
    method: string,
    params?: Record<string, unknown>,
    timeoutMs: number = defaultTimeoutMs,
  ): Promise<Record<string, unknown>> => {
    if (protocolError) {
      return Promise.reject(new Error(`${protocolError.message} (latest stderr: ${stderr})`))
    }
    if (spawnError) {
      return Promise.reject(new Error(`Cannot send ${method}: MCP server process error: ${spawnError.message}`))
    }
    if (child.exitCode !== null || child.killed) {
      return Promise.reject(new Error(`Cannot send ${method}: MCP server already exited (code=${String(child.exitCode)})`))
    }
    if (stdinError || child.stdin.destroyed || child.stdin.writableEnded || !child.stdin.writable) {
      const detail = stdinError ? stdinError.message : 'stdin stream closed'
      return Promise.reject(new Error(`Cannot send ${method}: MCP server stdin unavailable (${detail}). stderr: ${stderr}`))
    }
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${method} (id=${id}). stderr: ${stderr}`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer, method })
      const payload: Record<string, unknown> = { jsonrpc: '2.0', id, method }
      if (params !== undefined) {
        payload.params = params
      }
      writeToStdin(`${JSON.stringify(payload)}\n`)
    })
  }

  const sendNotification = (method: string, params?: Record<string, unknown>): void => {
    const payload: Record<string, unknown> = { jsonrpc: '2.0', method }
    if (params !== undefined) {
      payload.params = params
    }
    writeToStdin(`${JSON.stringify(payload)}\n`)
  }

  return {
    get pid() {
      return child.pid
    },
    sendRawLine(line: string) {
      writeToStdin(line.endsWith('\n') ? line : `${line}\n`)
    },
    request: sendRequest,
    notify: sendNotification,
    async ping() {
      return sendRequest('ping', {})
    },
    async initialize(opts) {
      const capabilities: Record<string, unknown> = opts?.capabilities ? { ...opts.capabilities } : {}
      if (roots !== undefined && capabilities.roots === undefined) {
        capabilities.roots = { listChanged: true }
      }
      const res = await sendRequest('initialize', {
        protocolVersion: opts?.protocolVersion ?? DEFAULT_PROTOCOL_VERSION,
        capabilities,
        clientInfo: opts?.clientInfo ?? { name: 'ios-device-hub-e2e', version: '1.0.0' },
      })
      if (isRecord(res.error)) {
        throw new Error(`initialize failed: ${JSON.stringify(res.error)}`)
      }
      if (!isRecord(res.result)) {
        throw new Error(`initialize missing result: ${JSON.stringify(res)}`)
      }
      sendNotification('notifications/initialized')
      return res.result as unknown as InitializeResult
    },
    async listTools() {
      const res = await sendRequest('tools/list', {})
      if (isRecord(res.error)) {
        throw new Error(`tools/list failed: ${JSON.stringify(res.error)}`)
      }
      if (!isRecord(res.result) || !Array.isArray(res.result.tools)) {
        throw new Error(`tools/list invalid result: ${JSON.stringify(res)}`)
      }
      return res.result.tools as ToolInfo[]
    },
    async callTool<TStructured = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
      opts?: { progressToken?: string | number | false; timeoutMs?: number },
    ) {
      const token =
        opts?.progressToken === false
          ? undefined
          : (opts?.progressToken ?? `e2e-progress-${nextProgressId++}`)

      const collected: ProgressNotification[] = []
      if (token !== undefined) {
        progressCollectors.set(token, collected)
      }

      try {
        const params: Record<string, unknown> = {
          name,
          arguments: args,
          ...(token !== undefined ? { _meta: { progressToken: token } } : {}),
        }
        const res = await sendRequest('tools/call', params, opts?.timeoutMs ?? defaultTimeoutMs)
        return parseToolResult<TStructured>(res, [...collected])
      } finally {
        if (token !== undefined) {
          progressCollectors.delete(token)
        }
      }
    },
    async listResources() {
      const res = await sendRequest('resources/list', {})
      if (isRecord(res.error)) {
        throw new Error(`resources/list failed: ${JSON.stringify(res.error)}`)
      }
      if (!isRecord(res.result) || !Array.isArray(res.result.resources)) {
        throw new Error(`resources/list invalid result: ${JSON.stringify(res)}`)
      }
      return res.result.resources as ResourceInfo[]
    },
    async readResource(uri: string) {
      const res = await sendRequest('resources/read', { uri })
      if (isRecord(res.error)) {
        throw new Error(`resources/read failed: ${JSON.stringify(res.error)}`)
      }
      if (!isRecord(res.result) || !Array.isArray(res.result.contents)) {
        throw new Error(`resources/read invalid result: ${JSON.stringify(res)}`)
      }
      return res.result.contents as ResourceContent[]
    },
    getStderr() {
      return stderr
    },
    getExitCode() {
      return exitCode
    },
    getProtocolError() {
      return protocolError
    },
    async close() {
      closing = true
      rl.close()
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
      }
      pending.clear()

      if (child.exitCode === null && !child.killed) {
        try {
          if (!child.stdin.destroyed && !child.stdin.writableEnded) {
            child.stdin.end()
          }
        } catch {
          // ignore already-closed stdin
        }
        await new Promise<void>((resolve) => {
          const termTimer = setTimeout(() => {
            if (child.exitCode === null) {
              child.kill('SIGTERM')
            }
          }, 500)
          const killTimer = setTimeout(() => {
            if (child.exitCode === null) {
              child.kill('SIGKILL')
            }
            resolve()
          }, 2_000)
          termTimer.unref()
          killTimer.unref()
          child.once('exit', () => {
            clearTimeout(termTimer)
            clearTimeout(killTimer)
            resolve()
          })
        })
      }

      if (tempNodeBinDir) {
        await fsp.rm(tempNodeBinDir, { recursive: true, force: true })
      }
    },
  }
}

export function parseToolResult<TStructured = Record<string, unknown>>(
  res: Record<string, unknown>,
  progressNotifications: ProgressNotification[] = [],
): ParsedToolCallResult<TStructured> {
  if (isRecord(res.error)) {
    const code = typeof res.error.code === 'number' ? res.error.code : 'unknown'
    const message = typeof res.error.message === 'string' ? res.error.message : JSON.stringify(res.error)
    throw new Error(`JSON-RPC error (${code}): ${message}`)
  }

  const payload = isRecord(res.result) ? res.result : res
  const rawContent = Array.isArray(payload.content) ? payload.content : []
  const content: Array<{ type: string; text?: string; [k: string]: unknown }> = []
  const textParts: string[] = []

  for (const item of rawContent) {
    if (!isRecord(item) || typeof item.type !== 'string') continue
    const normalized: { type: string; text?: string; [k: string]: unknown } = { ...item, type: item.type }
    content.push(normalized)
    if (item.type === 'text' && typeof item.text === 'string') {
      textParts.push(item.text)
    }
  }

  const structuredContent = isRecord(payload.structuredContent)
    ? (payload.structuredContent as TStructured)
    : undefined

  return {
    isError: Boolean(payload.isError),
    text: textParts.join('\n'),
    content,
    structuredContent,
    progressNotifications: [...progressNotifications],
    raw: res,
  }
}

export function assertToolError(
  res: ParsedToolCallResult<unknown> | Record<string, unknown>,
  expectedCode?: string | RegExp,
  expectedMessage?: string | RegExp,
): ParsedToolError {
  const parsed: ParsedToolCallResult<unknown> =
    'isError' in res && 'raw' in res && Array.isArray((res as ParsedToolCallResult<unknown>).content)
      ? (res as ParsedToolCallResult<unknown>)
      : parseToolResult(res as Record<string, unknown>)

  assert.equal(parsed.isError, true, `Expected tool result isError=true, got false. text=${parsed.text}`)

  const sc = isRecord(parsed.structuredContent) ? parsed.structuredContent : undefined
  let code: string | undefined
  if (sc && typeof sc.code === 'string' && sc.code.length > 0) {
    code = sc.code
  } else if (sc && isRecord(sc.error) && typeof sc.error.code === 'string' && sc.error.code.length > 0) {
    code = sc.error.code
  } else {
    const bracketMatch = /\[([A-Z][A-Z0-9_]+)\]/.exec(parsed.text)
    if (bracketMatch?.[1]) {
      code = bracketMatch[1]
    }
  }

  if (expectedCode !== undefined) {
    assert.ok(code !== undefined, `Expected error code matching ${String(expectedCode)}, but none found in text or structuredContent`)
    if (typeof expectedCode === 'string') {
      assert.equal(code, expectedCode, `Expected error code ${expectedCode}, got ${code}. text=${parsed.text}`)
    } else {
      assert.match(code, expectedCode, `Expected error code matching ${expectedCode}, got ${code}`)
    }
  }

  if (expectedMessage !== undefined) {
    if (typeof expectedMessage === 'string') {
      assert.ok(
        parsed.text.includes(expectedMessage),
        `Expected error text to include "${expectedMessage}", got "${parsed.text}"`,
      )
    } else {
      assert.match(parsed.text, expectedMessage)
    }
  }

  return {
    code,
    message: parsed.text,
    structuredContent: sc,
    text: parsed.text,
  }
}
