import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

export type FakeSimDeviceState = 'Booted' | 'Shutdown' | 'Booting' | 'Shutting Down' | 'Creating'
export type FakeSimPlatform = 'iOS' | 'watchOS' | 'tvOS' | 'visionOS'
export type FakeProductFamily = 'iPhone' | 'iPad' | 'Apple Watch' | 'Apple TV' | 'Apple Vision'

export interface FakeSimDevice {
  udid: string
  name: string
  state: FakeSimDeviceState
  deviceTypeIdentifier: string
  isAvailable: boolean
  dataPath: string
  dataPathSize: number
  logPath: string
  logPathSize: number
  lastUsedAt?: string
  availabilityError?: string
}

export interface FakeSupportedDeviceTypeRef {
  bundlePath: string
  name: string
  productFamily: FakeProductFamily
  identifier: string
}

export interface FakeSimRuntime {
  isAvailable: boolean
  version: string
  isInternal: boolean
  buildversion: string
  supportedArchitectures: string[]
  supportedDeviceTypes: FakeSupportedDeviceTypeRef[]
  identifier: string
  platform: FakeSimPlatform
  bundlePath: string
  runtimeRoot: string
  lastUsage: Record<string, string>
  name: string
  availabilityError?: string
}

export interface FakeSimDeviceType {
  productFamily: FakeProductFamily
  bundlePath: string
  maxRuntimeVersion: number
  maxRuntimeVersionString: string
  identifier: string
  modelIdentifier: string
  minRuntimeVersionString: string
  minRuntimeVersion: number
  name: string
}

export interface FakeSimPairEndpoint {
  udid: string
  name: string
  state: string
}

export interface FakeSimPair {
  state: string
  watch?: FakeSimPairEndpoint
  phone?: FakeSimPairEndpoint
}

export interface FakeCommandLogEntry {
  tool: 'xcrun' | 'open'
  args: string[]
  cwd: string
  timestamp: string
  envKeys: string[]
  capturedEnv?: Record<string, string>
}

export interface FakeOpenCallEntry {
  args: string[]
  app?: string
  udid?: string
  timestamp: string
}

export interface FakeSimState {
  devicetypes: FakeSimDeviceType[]
  runtimes: FakeSimRuntime[]
  devices: Record<string, FakeSimDevice[]>
  pairs: Record<string, FakeSimPair>
  openCalls: FakeOpenCallEntry[]
  commandLog: FakeCommandLogEntry[]
}

export interface FakeFaultRule {
  id?: string
  subcommand?: string
  argsMatch?: string
  once?: boolean
  onCall?: number
  exitCode?: number
  stdout?: string
  stderr?: string
  delayMs?: number
  streamLines?: Array<{ text: string; delayMs?: number }>
  hang?: boolean
}

export interface FakeFaultStore {
  rules: FakeFaultRule[]
  callCounts: Record<string, number>
  nextRuleId?: number
}

export const ENV_STATE_FILE = 'IOS_E2E_STATE_FILE'
export const ENV_FAULT_FILE = 'IOS_E2E_FAULT_FILE'
export const ENV_LOG_FILE = 'IOS_E2E_LOG_FILE'
export const ENV_CAPTURE_ENV_VARS = 'IOS_E2E_CAPTURE_ENV_VARS'
export const ENV_SHIM_MODE = 'IOS_E2E_SHIM_MODE'

const LOCK_TIMEOUT_MS = 15_000
const STALE_LOCK_MS = 10_000

const sleepBuf = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(sleepBuf, 0, 0, ms)
}

function sleepAsync(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function withFileLock<T>(targetPath: string, fn: () => T): T {
  const lockDir = `${targetPath}.lock`
  const deadline = Date.now() + LOCK_TIMEOUT_MS

  while (true) {
    try {
      fs.mkdirSync(lockDir)
      break
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') {
        throw err
      }
      try {
        const st = fs.statSync(lockDir)
        if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
          fs.rmSync(lockDir, { recursive: true, force: true })
          continue
        }
      } catch {
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring lock ${lockDir}`)
      }
      sleepSync(5)
    }
  }

  try {
    return fn()
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true })
  }
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, filePath)
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback
  const raw = fs.readFileSync(filePath, 'utf8')
  if (!raw.trim()) return fallback
  return JSON.parse(raw) as T
}

export function versionToNumber(version: string): number {
  const parts = version.split('.').map((p) => Number.parseInt(p, 10))
  const major = Number.isFinite(parts[0]) ? (parts[0] ?? 0) : 0
  const minor = Number.isFinite(parts[1]) ? (parts[1] ?? 0) : 0
  const patch = Number.isFinite(parts[2]) ? (parts[2] ?? 0) : 0
  return (((major & 0xffff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff)) >>> 0
}

function makeDevicePaths(udid: string): { dataPath: string; logPath: string } {
  return {
    dataPath: `/CoreSimulator/Devices/${udid}/data`,
    logPath: `/CoreSimulator/Logs/${udid}`,
  }
}

function makeDeviceType(
  name: string,
  identifier: string,
  productFamily: FakeProductFamily,
  modelIdentifier: string,
  minRuntimeVersionString: string,
): FakeSimDeviceType {
  return {
    productFamily,
    bundlePath: `/Library/Developer/CoreSimulator/Profiles/DeviceTypes/${name}.simdevicetype`,
    maxRuntimeVersion: 4294967295,
    maxRuntimeVersionString: '65535.255.255',
    identifier,
    modelIdentifier,
    minRuntimeVersionString,
    minRuntimeVersion: versionToNumber(minRuntimeVersionString),
    name,
  }
}

function toSupportedRef(dt: FakeSimDeviceType): FakeSupportedDeviceTypeRef {
  return {
    bundlePath: dt.bundlePath,
    name: dt.name,
    productFamily: dt.productFamily,
    identifier: dt.identifier,
  }
}

function expectedPlatformForFamily(family: FakeProductFamily): FakeSimPlatform {
  switch (family) {
    case 'Apple Watch':
      return 'watchOS'
    case 'Apple TV':
      return 'tvOS'
    case 'Apple Vision':
      return 'visionOS'
    case 'iPhone':
    case 'iPad':
      return 'iOS'
  }
}

export function createDefaultFakeSimState(): FakeSimState {
  const devicetypes: FakeSimDeviceType[] = [
    makeDeviceType(
      'iPhone 16',
      'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
      'iPhone',
      'iPhone17,3',
      '18.0.0',
    ),
    makeDeviceType(
      'iPhone 17',
      'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      'iPhone',
      'iPhone18,1',
      '26.0.0',
    ),
    makeDeviceType(
      'iPhone 17 Pro',
      'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
      'iPhone',
      'iPhone18,2',
      '26.0.0',
    ),
    makeDeviceType(
      'iPhone 18 Pro',
      'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
      'iPhone',
      'iPhone19,2',
      '27.0.0',
    ),
    makeDeviceType(
      'iPad Pro 13-inch (M4)',
      'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB',
      'iPad',
      'iPad16,5',
      '17.4.0',
    ),
    makeDeviceType(
      'Apple Watch Series 11 (46mm)',
      'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11-46mm',
      'Apple Watch',
      'Watch7,12',
      '26.0.0',
    ),
    makeDeviceType(
      'Apple TV 4K (3rd generation)',
      'com.apple.CoreSimulator.SimDeviceType.Apple-TV-4K-3rd-generation',
      'Apple TV',
      'AppleTV14,1',
      '16.0.0',
    ),
    makeDeviceType(
      'Apple Vision Pro',
      'com.apple.CoreSimulator.SimDeviceType.Apple-Vision-Pro',
      'Apple Vision',
      'RealityDevice14,1',
      '1.0.0',
    ),
  ]

  const iosPre27Supported = devicetypes
    .filter((dt) => expectedPlatformForFamily(dt.productFamily) === 'iOS' && dt.minRuntimeVersion < versionToNumber('27.0.0'))
    .map(toSupportedRef)
  const ios27Supported = devicetypes
    .filter((dt) => expectedPlatformForFamily(dt.productFamily) === 'iOS')
    .map(toSupportedRef)
  const watchSupported = devicetypes
    .filter((dt) => expectedPlatformForFamily(dt.productFamily) === 'watchOS')
    .map(toSupportedRef)
  const tvSupported = devicetypes
    .filter((dt) => expectedPlatformForFamily(dt.productFamily) === 'tvOS')
    .map(toSupportedRef)
  const visionSupported = devicetypes
    .filter((dt) => expectedPlatformForFamily(dt.productFamily) === 'visionOS')
    .map(toSupportedRef)

  const runtimes: FakeSimRuntime[] = [
    {
      isAvailable: true,
      version: '26.4.1',
      isInternal: false,
      buildversion: '23E254a',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: iosPre27Supported,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
      platform: 'iOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/iOS_23E254a/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.4.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/iOS_23E254a/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.4.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: { arm64: '2026-11-27T19:39:22Z' },
      name: 'iOS 26.4',
    },
    {
      isAvailable: true,
      version: '26.5',
      isInternal: false,
      buildversion: '23F101',
      supportedArchitectures: ['arm64', 'x86_64'],
      supportedDeviceTypes: iosPre27Supported,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      platform: 'iOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/iOS_23F101/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.5.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/iOS_23F101/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.5.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: { arm64: '2026-11-28T10:15:00Z' },
      name: 'iOS 26.5',
    },
    {
      isAvailable: true,
      version: '27.0',
      isInternal: false,
      buildversion: '24A100',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: ios27Supported,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
      platform: 'iOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/iOS_24A100/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 27.0.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/iOS_24A100/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 27.0.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: { arm64: '2026-11-29T08:00:00Z' },
      name: 'iOS 27.0',
    },
    {
      isAvailable: false,
      availabilityError: 'runtime profile not found',
      version: '18.0',
      isInternal: false,
      buildversion: '22A3351',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: devicetypes.filter((dt) => dt.identifier.endsWith('iPhone-16')).map(toSupportedRef),
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
      platform: 'iOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/iOS_22A3351/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 18.0.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/iOS_22A3351/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 18.0.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: {},
      name: 'iOS 18.0',
    },
    {
      isAvailable: true,
      version: '26.4',
      isInternal: false,
      buildversion: '23T250',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: watchSupported,
      identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4',
      platform: 'watchOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/watchOS_23T250/Library/Developer/CoreSimulator/Profiles/Runtimes/watchOS 26.4.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/watchOS_23T250/Library/Developer/CoreSimulator/Profiles/Runtimes/watchOS 26.4.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: {},
      name: 'watchOS 26.4',
    },
    {
      isAvailable: true,
      version: '26.4',
      isInternal: false,
      buildversion: '23K250',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: tvSupported,
      identifier: 'com.apple.CoreSimulator.SimRuntime.tvOS-26-4',
      platform: 'tvOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/tvOS_23K250/Library/Developer/CoreSimulator/Profiles/Runtimes/tvOS 26.4.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/tvOS_23K250/Library/Developer/CoreSimulator/Profiles/Runtimes/tvOS 26.4.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: {},
      name: 'tvOS 26.4',
    },
    {
      isAvailable: true,
      version: '26.4',
      isInternal: false,
      buildversion: '23N250',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: visionSupported,
      identifier: 'com.apple.CoreSimulator.SimRuntime.xrOS-26-4',
      platform: 'visionOS',
      bundlePath: '/Library/Developer/CoreSimulator/Volumes/xrOS_23N250/Library/Developer/CoreSimulator/Profiles/Runtimes/visionOS 26.4.simruntime',
      runtimeRoot: '/Library/Developer/CoreSimulator/Volumes/xrOS_23N250/Library/Developer/CoreSimulator/Profiles/Runtimes/visionOS 26.4.simruntime/Contents/Resources/RuntimeRoot',
      lastUsage: {},
      name: 'visionOS 26.4',
    },
  ]

  const devices: Record<string, FakeSimDevice[]> = {
    'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [
      {
        ...makeDevicePaths('11111111-1111-4111-8111-111111111101'),
        udid: '11111111-1111-4111-8111-111111111101',
        name: 'iPhone 17',
        state: 'Booted',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        isAvailable: true,
        dataPathSize: 512_000_000,
        logPathSize: 128_000,
        lastUsedAt: '2026-11-29T12:00:00Z',
      },
      {
        ...makeDevicePaths('11111111-1111-4111-8111-111111111102'),
        udid: '11111111-1111-4111-8111-111111111102',
        name: 'iPhone 16',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
        isAvailable: true,
        dataPathSize: 256_000_000,
        logPathSize: 64_000,
      },
      {
        ...makeDevicePaths('11111111-1111-4111-8111-111111111103'),
        udid: '11111111-1111-4111-8111-111111111103',
        name: 'Shared Test iPhone',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        isAvailable: true,
        dataPathSize: 128_000_000,
        logPathSize: 32_000,
      },
      {
        ...makeDevicePaths('11111111-1111-4111-8111-111111111104'),
        udid: '11111111-1111-4111-8111-111111111104',
        name: 'Provisioning Sim',
        state: 'Creating',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        isAvailable: true,
        dataPathSize: 0,
        logPathSize: 0,
      },
    ],
    'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
      {
        ...makeDevicePaths('22222222-2222-4222-8222-222222222201'),
        udid: '22222222-2222-4222-8222-222222222201',
        name: 'iPhone 17 Pro',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
        isAvailable: true,
        dataPathSize: 384_000_000,
        logPathSize: 48_000,
      },
      {
        ...makeDevicePaths('22222222-2222-4222-8222-222222222202'),
        udid: '22222222-2222-4222-8222-222222222202',
        name: 'Shared Test iPhone',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        isAvailable: true,
        dataPathSize: 128_000_000,
        logPathSize: 16_000,
      },
      {
        ...makeDevicePaths('22222222-2222-4222-8222-222222222203'),
        udid: '22222222-2222-4222-8222-222222222203',
        name: 'iPad Pro 13-inch (M4)',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB',
        isAvailable: true,
        dataPathSize: 200_000_000,
        logPathSize: 20_000,
      },
    ],
    'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [
      {
        ...makeDevicePaths('33333333-3333-4333-8333-333333333301'),
        udid: '33333333-3333-4333-8333-333333333301',
        name: 'iPhone 18 Pro',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
        isAvailable: true,
        dataPathSize: 100_000_000,
        logPathSize: 10_000,
      },
    ],
    'com.apple.CoreSimulator.SimRuntime.iOS-18-0': [
      {
        ...makeDevicePaths('44444444-4444-4444-8444-444444444401'),
        udid: '44444444-4444-4444-8444-444444444401',
        name: 'Legacy iPhone 16',
        state: 'Shutdown',
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
        isAvailable: false,
        availabilityError: 'runtime profile not found',
        dataPathSize: 64_000_000,
        logPathSize: 8_000,
      },
    ],
  }

  return {
    devicetypes,
    runtimes,
    devices,
    pairs: {},
    openCalls: [],
    commandLog: [],
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    const byte = buf[i] ?? 0
    const entry = CRC_TABLE[(c ^ byte) & 0xff] ?? 0
    c = (entry ^ (c >>> 8)) >>> 0
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

export function buildValid1x1Png(): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0) // width
  ihdr.writeUInt32BE(1, 4) // height
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace
  const idatData = deflateSync(Buffer.from([0, 0, 0, 0, 255]))
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idatData),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

function normalizeState(raw: Partial<FakeSimState> | undefined): FakeSimState {
  const defaults = createDefaultFakeSimState()
  return {
    devicetypes: raw?.devicetypes ?? defaults.devicetypes,
    runtimes: raw?.runtimes ?? defaults.runtimes,
    devices: raw?.devices ?? defaults.devices,
    pairs: raw?.pairs ?? {},
    openCalls: raw?.openCalls ?? [],
    commandLog: raw?.commandLog ?? [],
  }
}

function parseCaptureEnvKeys(raw: string | undefined): string[] {
  if (!raw) return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        return parsed.filter((v): v is string => typeof v === 'string' && v.length > 0)
      }
    } catch {
      return []
    }
  }
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function buildCommandLogEntry(tool: 'xcrun' | 'open', args: string[]): FakeCommandLogEntry {
  const envKeys = Object.keys(process.env).sort()
  const captureKeys = parseCaptureEnvKeys(process.env[ENV_CAPTURE_ENV_VARS])
  const entry: FakeCommandLogEntry = {
    tool,
    args: [...args],
    cwd: process.cwd(),
    timestamp: new Date().toISOString(),
    envKeys,
  }
  if (captureKeys.length > 0) {
    const capturedEnv: Record<string, string> = {}
    for (const k of captureKeys) {
      const val = process.env[k]
      if (val !== undefined) {
        capturedEnv[k] = val
      }
    }
    entry.capturedEnv = capturedEnv
  }
  return entry
}

function loadStateLocked(stateFile: string): FakeSimState {
  const loaded = readJsonSafe<Partial<FakeSimState> | undefined>(stateFile, undefined)
  return normalizeState(loaded)
}

function appendLogAndOpen(
  stateFile: string,
  logFile: string | undefined,
  logEntry: FakeCommandLogEntry,
  openEntry?: FakeOpenCallEntry,
): void {
  withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    state.commandLog.push(logEntry)
    if (openEntry) {
      state.openCalls.push(openEntry)
    }
    atomicWriteJson(stateFile, state)
  })

  if (logFile) {
    withFileLock(logFile, () => {
      const logs = readJsonSafe<FakeCommandLogEntry[]>(logFile, [])
      logs.push(logEntry)
      atomicWriteJson(logFile, logs)
    })
  }
}

function matchesArgs(rule: FakeFaultRule, args: string[]): boolean {
  if (!rule.argsMatch) return true
  const joined = args.join(' ')
  try {
    return new RegExp(rule.argsMatch).test(joined)
  } catch {
    return joined.includes(rule.argsMatch)
  }
}

export function normalizeFaultStore(raw: FakeFaultStore | FakeFaultRule[] | undefined): FakeFaultStore {
  const rawRules = Array.isArray(raw) ? raw : (raw?.rules ?? [])
  const callCounts = !Array.isArray(raw) && raw?.callCounts ? { ...raw.callCounts } : {}
  let nextRuleId =
    !Array.isArray(raw) && typeof raw?.nextRuleId === 'number' && Number.isFinite(raw.nextRuleId) && raw.nextRuleId >= 1
      ? Math.floor(raw.nextRuleId)
      : 1

  for (const rule of rawRules) {
    if (rule?.id) {
      const match = /^rule-(\d+)$/.exec(rule.id)
      if (match?.[1]) {
        const parsed = Number.parseInt(match[1], 10)
        if (Number.isFinite(parsed) && parsed >= nextRuleId) {
          nextRuleId = parsed + 1
        }
      }
    }
  }

  const rules: FakeFaultRule[] = []
  for (const rule of rawRules) {
    if (!rule) continue
    if (typeof rule.id === 'string' && rule.id.length > 0) {
      rules.push({ ...rule })
    } else {
      const id = `rule-${nextRuleId}`
      nextRuleId += 1
      rules.push({ ...rule, id })
    }
  }

  return { rules, callCounts, nextRuleId }
}

function matchAndConsumeFault(
  faultFile: string | undefined,
  subcommand: string,
  args: string[],
): FakeFaultRule | undefined {
  if (!faultFile) return undefined
  return withFileLock(faultFile, () => {
    const raw = readJsonSafe<FakeFaultStore | FakeFaultRule[]>(faultFile, { rules: [], callCounts: {}, nextRuleId: 1 })
    const hadRawIds = !Array.isArray(raw) && (raw.rules ?? []).every((r) => typeof r?.id === 'string' && r.id.length > 0)
    const store = normalizeFaultStore(raw)

    let matchedRule: FakeFaultRule | undefined
    const remainingRules: FakeFaultRule[] = []
    let countIncremented = false

    for (const rule of store.rules) {
      if (matchedRule) {
        remainingRules.push(rule)
        continue
      }
      const subMatches = !rule.subcommand || rule.subcommand === '*' || rule.subcommand === subcommand
      if (!subMatches || !matchesArgs(rule, args)) {
        remainingRules.push(rule)
        continue
      }

      const ruleId = rule.id ?? ''
      const nextCount = (store.callCounts[ruleId] ?? 0) + 1
      store.callCounts[ruleId] = nextCount
      countIncremented = true

      if (rule.onCall !== undefined && nextCount !== rule.onCall) {
        remainingRules.push(rule)
        continue
      }

      matchedRule = rule
      if (!rule.once) {
        remainingRules.push(rule)
      }
    }

    if (matchedRule || remainingRules.length !== store.rules.length || countIncremented || !hadRawIds) {
      store.rules = remainingRules
      atomicWriteJson(faultFile, store)
    }

    return matchedRule
  })
}

async function applyFaultRule(rule: FakeFaultRule): Promise<number | undefined> {
  if (rule.delayMs && rule.delayMs > 0) {
    await sleepAsync(rule.delayMs)
  }
  if (rule.streamLines) {
    for (const item of rule.streamLines) {
      if (item.delayMs && item.delayMs > 0) {
        await sleepAsync(item.delayMs)
      }
      process.stdout.write(item.text.endsWith('\n') ? item.text : `${item.text}\n`)
    }
  }
  if (rule.hang) {
    await new Promise<never>(() => {})
  }
  if (rule.stdout !== undefined) {
    process.stdout.write(rule.stdout)
  }
  if (rule.stderr !== undefined) {
    process.stderr.write(rule.stderr)
  }
  if (rule.exitCode !== undefined) {
    return rule.exitCode
  }
  if (rule.stdout !== undefined || rule.streamLines !== undefined) {
    return 0
  }
  return undefined
}

interface ResolvedDeviceRef {
  runtimeId: string
  index: number
  device: FakeSimDevice
}

function findDeviceRefs(state: FakeSimState, target: string): ResolvedDeviceRef[] {
  const upperTarget = target.toUpperCase()
  const udidMatches: ResolvedDeviceRef[] = []
  const nameMatches: ResolvedDeviceRef[] = []

  for (const [runtimeId, list] of Object.entries(state.devices)) {
    for (let i = 0; i < list.length; i += 1) {
      const device = list[i]
      if (!device) continue
      if (target.toLowerCase() === 'booted') {
        if (device.state === 'Booted') {
          udidMatches.push({ runtimeId, index: i, device })
        }
        continue
      }
      if (device.udid.toUpperCase() === upperTarget) {
        udidMatches.push({ runtimeId, index: i, device })
      } else if (device.name === target) {
        nameMatches.push({ runtimeId, index: i, device })
      }
    }
  }

  return udidMatches.length > 0 ? udidMatches : nameMatches
}

function isRuntimeCompatibleWithDeviceType(runtime: FakeSimRuntime, dt: FakeSimDeviceType): boolean {
  if (Array.isArray(runtime.supportedDeviceTypes) && runtime.supportedDeviceTypes.length > 0) {
    return runtime.supportedDeviceTypes.some((ref) => ref.identifier === dt.identifier)
  }
  const expectedPlatform = expectedPlatformForFamily(dt.productFamily)
  if (runtime.platform !== expectedPlatform) return false
  const rtVer = versionToNumber(runtime.version)
  return rtVer >= dt.minRuntimeVersion && rtVer <= dt.maxRuntimeVersion
}

function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0
    const vb = pb[i] ?? 0
    if (va !== vb) return vb - va
  }
  return 0
}

function handleList(state: FakeSimState, args: string[]): number {
  let json = false
  const positionals: string[] = []
  for (const arg of args) {
    if (arg === '-j' || arg === '--json') {
      json = true
    } else if (arg === '-e' || arg === '--no-escape-slashes' || arg === '-v') {
      // recognized simctl list flags
    } else if (arg.startsWith('--json-fd=') || arg.startsWith('--json-output=')) {
      json = true
    } else {
      positionals.push(arg)
    }
  }

  const validSections = new Set(['devices', 'runtimes', 'devicetypes', 'pairs'])
  let section: string | undefined
  let filterTerm: string | undefined

  const firstPos = positionals[0]
  if (firstPos && validSections.has(firstPos)) {
    section = firstPos
    filterTerm = positionals[1]
  } else if (firstPos) {
    filterTerm = firstPos
  }

  const isAvailableOnly = filterTerm === 'available'
  const query = !isAvailableOnly && filterTerm ? filterTerm.toLowerCase() : undefined

  const filterDevice = (d: FakeSimDevice, runtimeId: string): boolean => {
    if (isAvailableOnly) return d.isAvailable
    if (!query) return true
    return (
      d.name.toLowerCase().includes(query) ||
      d.udid.toLowerCase().includes(query) ||
      d.deviceTypeIdentifier.toLowerCase().includes(query) ||
      runtimeId.toLowerCase().includes(query)
    )
  }

  const filterRuntime = (r: FakeSimRuntime): boolean => {
    if (isAvailableOnly) return r.isAvailable
    if (!query) return true
    return (
      r.name.toLowerCase().includes(query) ||
      r.identifier.toLowerCase().includes(query) ||
      r.version.toLowerCase().includes(query) ||
      r.platform.toLowerCase().includes(query)
    )
  }

  const filterDeviceType = (dt: FakeSimDeviceType): boolean => {
    if (!query) return true
    return (
      dt.name.toLowerCase().includes(query) ||
      dt.identifier.toLowerCase().includes(query) ||
      dt.productFamily.toLowerCase().includes(query)
    )
  }

  const filteredDevices: Record<string, FakeSimDevice[]> = {}
  for (const [rtId, list] of Object.entries(state.devices)) {
    filteredDevices[rtId] = list.filter((d) => filterDevice(d, rtId))
  }
  const filteredRuntimes = state.runtimes.filter(filterRuntime)
  const filteredDeviceTypes = state.devicetypes.filter(filterDeviceType)

  if (!json) {
    process.stdout.write('== Device Types ==\n')
    for (const dt of filteredDeviceTypes) {
      process.stdout.write(`${dt.name} (${dt.identifier})\n`)
    }
    process.stdout.write('== Runtimes ==\n')
    for (const rt of filteredRuntimes) {
      process.stdout.write(`${rt.name} (${rt.version} - ${rt.buildversion}) - ${rt.identifier}${rt.isAvailable ? '' : ' (unavailable)'}\n`)
    }
    process.stdout.write('== Devices ==\n')
    for (const [rtId, list] of Object.entries(filteredDevices)) {
      process.stdout.write(`-- ${rtId} --\n`)
      for (const d of list) {
        process.stdout.write(`    ${d.name} (${d.udid}) (${d.state})${d.isAvailable ? '' : ' (unavailable)'}\n`)
      }
    }
    return 0
  }

  let payload: Record<string, unknown>
  if (section === 'devices') {
    payload = { devices: filteredDevices }
  } else if (section === 'runtimes') {
    payload = { runtimes: filteredRuntimes }
  } else if (section === 'devicetypes') {
    payload = { devicetypes: filteredDeviceTypes }
  } else if (section === 'pairs') {
    payload = { pairs: state.pairs }
  } else {
    payload = {
      devicetypes: filteredDeviceTypes,
      runtimes: filteredRuntimes,
      devices: filteredDevices,
      pairs: state.pairs,
    }
  }

  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  return 0
}

function handleCreate(stateFile: string, args: string[]): number {
  const name = args[0]
  const deviceTypeArg = args[1]
  const runtimeArg = args[2]

  if (name === undefined || name.length === 0 || !deviceTypeArg) {
    process.stderr.write('Usage: simctl create <name> <device type id> [<runtime id>]\n')
    return 64
  }

  return withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    const dt = state.devicetypes.find((item) => item.identifier === deviceTypeArg || item.name === deviceTypeArg)
    if (!dt) {
      process.stderr.write(`Invalid device type: ${deviceTypeArg}\n`)
      return 146
    }

    let targetRuntime: FakeSimRuntime | undefined
    if (runtimeArg !== undefined) {
      targetRuntime = state.runtimes.find(
        (rt) => rt.identifier === runtimeArg || rt.name === runtimeArg || rt.bundlePath === runtimeArg,
      )
      if (!targetRuntime || !targetRuntime.isAvailable) {
        process.stderr.write(`Invalid runtime: ${runtimeArg}\n`)
        return 145
      }
      if (!isRuntimeCompatibleWithDeviceType(targetRuntime, dt)) {
        process.stderr.write(
          'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=403):\nIncompatible device\n',
        )
        return 147
      }
    } else {
      const expectedPlatform = expectedPlatformForFamily(dt.productFamily)
      const availablePlatformRuntimes = state.runtimes.filter((rt) => rt.isAvailable && rt.platform === expectedPlatform)
      if (availablePlatformRuntimes.length === 0) {
        process.stderr.write(`No available runtime for platform: ${expectedPlatform}\n`)
        return 145
      }
      const compatible = availablePlatformRuntimes
        .filter((rt) => isRuntimeCompatibleWithDeviceType(rt, dt))
        .sort((a, b) => compareVersionsDesc(a.version, b.version))
      targetRuntime = compatible[0]
      if (!targetRuntime) {
        process.stderr.write(
          'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=403):\nIncompatible device\n',
        )
        return 147
      }
    }

    const udid = randomUUID().toUpperCase()
    const newDevice: FakeSimDevice = {
      ...makeDevicePaths(udid),
      udid,
      name,
      state: 'Shutdown',
      deviceTypeIdentifier: dt.identifier,
      isAvailable: true,
      dataPathSize: 0,
      logPathSize: 0,
    }
    const existingList = state.devices[targetRuntime.identifier] ?? []
    existingList.push(newDevice)
    state.devices[targetRuntime.identifier] = existingList
    atomicWriteJson(stateFile, state)
    process.stdout.write(`${udid}\n`)
    return 0
  })
}

function handleBoot(stateFile: string, args: string[]): number {
  const positionals: string[] = []
  let endOfOptions = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === undefined) continue
    if (endOfOptions) {
      positionals.push(arg)
      continue
    }
    if (arg === '--') {
      endOfOptions = true
      continue
    }
    if (arg === '--arch' || arg === '--disabledJob' || arg === '--enabledJob') {
      if (i + 1 < args.length) {
        i += 1
      }
      continue
    }
    if (
      arg.startsWith('--arch=') ||
      arg.startsWith('--disabledJob=') ||
      arg.startsWith('--enabledJob=') ||
      arg === '--checked-allocations'
    ) {
      continue
    }
    positionals.push(arg)
  }

  const target = positionals[0]
  if (!target) {
    process.stderr.write('Usage: simctl boot <device> [--arch=<arch>]\n')
    return 64
  }

  return withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    const refs = findDeviceRefs(state, target)
    const first = refs[0]
    if (!first) {
      if (target.toLowerCase() === 'booted') {
        process.stderr.write('No devices are booted.\n')
      } else {
        process.stderr.write(`Invalid device or device pair: ${target}\n`)
      }
      return 148
    }
    if (first.device.state === 'Booted') {
      process.stderr.write(
        'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: Booted\n',
      )
      return 149
    }
    first.device.state = 'Booted'
    first.device.lastUsedAt = new Date().toISOString()
    atomicWriteJson(stateFile, state)
    return 0
  })
}

async function handleBootstatus(stateFile: string, args: string[]): Promise<number> {
  let bootIfNeeded = false
  const positionals: string[] = []
  let endOfOptions = false
  for (const arg of args) {
    if (endOfOptions) {
      positionals.push(arg)
      continue
    }
    if (arg === '--') {
      endOfOptions = true
      continue
    }
    if (/^-[bdc]+$/.test(arg)) {
      if (arg.includes('b')) bootIfNeeded = true
      continue
    }
    positionals.push(arg)
  }
  const target = positionals[0]
  if (!target) {
    process.stderr.write('Usage: simctl bootstatus <device> [-b] [-d] [-c]\n')
    return 64
  }

  const found = withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    const refs = findDeviceRefs(state, target)
    const first = refs[0]
    if (!first) {
      return false
    }
    if (bootIfNeeded && first.device.state === 'Shutdown') {
      first.device.state = 'Booted'
      first.device.lastUsedAt = new Date().toISOString()
      atomicWriteJson(stateFile, state)
    }
    return true
  })

  if (!found) {
    process.stderr.write(`Invalid device: ${target}\n`)
    return 148
  }

  process.stdout.write('Monitoring waiting on device...\n')
  await sleepAsync(10)
  process.stdout.write('Status=2, isTerminal=NO (Waiting on Data Migration)\n')
  await sleepAsync(10)
  process.stdout.write('Status=4, isTerminal=NO (Waiting on System App)\n')
  await sleepAsync(10)
  process.stdout.write('Status=4294967295, isTerminal=YES (Finished)\n')

  withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    const refs = findDeviceRefs(state, target)
    const first = refs[0]
    if (first && (first.device.state === 'Booting' || (bootIfNeeded && first.device.state === 'Shutdown'))) {
      first.device.state = 'Booted'
      first.device.lastUsedAt = new Date().toISOString()
      atomicWriteJson(stateFile, state)
    }
  })

  return 0
}

function handleShutdown(stateFile: string, args: string[]): number {
  const target = args[0]
  if (!target) {
    process.stderr.write('Usage: simctl shutdown <device> | all\n')
    return 64
  }

  return withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    if (target === 'all' || target.toLowerCase() === 'booted') {
      let changed = false
      for (const list of Object.values(state.devices)) {
        for (const d of list) {
          if (d.state === 'Booted' || d.state === 'Booting') {
            d.state = 'Shutdown'
            changed = true
          }
        }
      }
      if (changed) {
        atomicWriteJson(stateFile, state)
      }
      // Note: `shutdown booted` exits 0 silently even if nothing was booted.
      return 0
    }

    const refs = findDeviceRefs(state, target)
    const first = refs[0]
    if (!first) {
      process.stderr.write(`Invalid device: ${target}\n`)
      return 148
    }
    if (first.device.state === 'Shutdown') {
      process.stderr.write(
        'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to shutdown device in current state: Shutdown\n',
      )
      return 149
    }
    first.device.state = 'Shutdown'
    atomicWriteJson(stateFile, state)
    return 0
  })
}

function handleDelete(stateFile: string, args: string[]): number {
  if (args.length === 0) {
    process.stderr.write('Usage: simctl delete <device> [... <device n>] | unavailable | all\n')
    return 64
  }

  return withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    if (args.length === 1 && args[0] === 'unavailable') {
      for (const [rtId, list] of Object.entries(state.devices)) {
        state.devices[rtId] = list.filter((d) => d.isAvailable)
      }
      atomicWriteJson(stateFile, state)
      return 0
    }
    if (args.length === 1 && args[0] === 'all') {
      for (const rtId of Object.keys(state.devices)) {
        state.devices[rtId] = []
      }
      atomicWriteJson(stateFile, state)
      return 0
    }

    const toDelete = new Set<string>()
    for (const target of args) {
      const refs = findDeviceRefs(state, target)
      const first = refs[0]
      if (!first) {
        process.stderr.write(`Invalid device: ${target}\n`)
        return 148
      }
      if (target.toLowerCase() === 'booted') {
        for (const ref of refs) {
          toDelete.add(ref.device.udid)
        }
      } else {
        toDelete.add(first.device.udid)
      }
    }

    for (const [rtId, list] of Object.entries(state.devices)) {
      state.devices[rtId] = list.filter((d) => !toDelete.has(d.udid))
    }
    atomicWriteJson(stateFile, state)
    return 0
  })
}

function handleErase(stateFile: string, args: string[]): number {
  if (args.length === 0) {
    process.stderr.write('Usage: simctl erase <device> [... <device n>] | all\n')
    return 64
  }

  return withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    if (args.length === 1 && args[0] === 'all') {
      for (const list of Object.values(state.devices)) {
        for (const d of list) {
          if (d.state === 'Shutdown') {
            d.dataPathSize = 0
            d.logPathSize = 0
          }
        }
      }
      atomicWriteJson(stateFile, state)
      return 0
    }

    const targets: FakeSimDevice[] = []
    for (const target of args) {
      const refs = findDeviceRefs(state, target)
      const first = refs[0]
      if (!first) {
        process.stderr.write(`Invalid device: ${target}\n`)
        return 148
      }
      if (first.device.state === 'Booted') {
        process.stderr.write(
          'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to erase contents and settings in current state: Booted\n',
        )
        return 149
      }
      targets.push(first.device)
    }

    for (const d of targets) {
      d.dataPathSize = 0
      d.logPathSize = 0
    }
    atomicWriteJson(stateFile, state)
    return 0
  })
}

function handleRename(stateFile: string, args: string[]): number {
  const target = args[0]
  const newName = args[1]
  if (!target || newName === undefined || newName.length === 0) {
    process.stderr.write('Usage: simctl rename <device> <name>\n')
    return 64
  }

  return withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    const refs = findDeviceRefs(state, target)
    const first = refs[0]
    if (!first) {
      process.stderr.write(`Invalid device: ${target}\n`)
      return 148
    }
    first.device.name = newName
    atomicWriteJson(stateFile, state)
    return 0
  })
}

async function handleIo(stateFile: string, args: string[]): Promise<number> {
  const target = args[0]
  const subAction = args[1]
  if (!target || subAction !== 'screenshot') {
    process.stderr.write('Usage: simctl io <device> screenshot [--type=<type>] [--display=<display>] [--mask=<policy>] <file>\n')
    return 64
  }

  const rest = args.slice(2)
  const positionals: string[] = []
  let endOfOptions = false
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    if (arg === undefined) continue
    if (endOfOptions) {
      positionals.push(arg)
      continue
    }
    if (arg === '--') {
      endOfOptions = true
      continue
    }
    if (arg === '--type' || arg === '--display' || arg === '--mask') {
      if (i + 1 < rest.length) {
        i += 1
      }
      continue
    }
    if (
      arg.startsWith('--type=') ||
      arg.startsWith('--display=') ||
      arg.startsWith('--mask=')
    ) {
      continue
    }
    positionals.push(arg)
  }
  const outPath = positionals[0]
  if (!outPath) {
    process.stderr.write('Usage: simctl io <device> screenshot <file>\n')
    return 64
  }

  const deviceState = withFileLock(stateFile, () => {
    const state = loadStateLocked(stateFile)
    const refs = findDeviceRefs(state, target)
    return refs[0]?.device.state
  })

  if (!deviceState) {
    process.stderr.write(`Invalid device: ${target}\n`)
    return 148
  }

  if (deviceState !== 'Booted') {
    // Real `xcrun simctl io <shutdown_udid> screenshot` hangs indefinitely waiting for display server.
    await new Promise<never>(() => {})
  }

  const png = buildValid1x1Png()
  const resolvedOut = outPath === '-' ? path.join(process.cwd(), '-') : path.resolve(outPath)
  fs.writeFileSync(resolvedOut, png)
  return 0
}

function parseOpenArgs(args: string[]): { app?: string; udid?: string } {
  let app: string | undefined
  let udid: string | undefined
  for (let i = 0; i < args.length; i += 1) {
    const cur = args[i]
    if (cur === '-a' && args[i + 1]) {
      app = args[i + 1]
      i += 1
    } else if (cur === '-CurrentDeviceUDID' && args[i + 1]) {
      udid = args[i + 1]
      i += 1
    }
  }
  return {
    ...(app !== undefined ? { app } : {}),
    ...(udid !== undefined ? { udid } : {}),
  }
}

async function runOpenShim(args: string[], stateFile: string, faultFile: string | undefined, logFile: string | undefined): Promise<number> {
  const parsed = parseOpenArgs(args)
  const logEntry = buildCommandLogEntry('open', args)
  const openEntry: FakeOpenCallEntry = {
    args: [...args],
    ...(parsed.app !== undefined ? { app: parsed.app } : {}),
    ...(parsed.udid !== undefined ? { udid: parsed.udid } : {}),
    timestamp: logEntry.timestamp,
  }
  appendLogAndOpen(stateFile, logFile, logEntry, openEntry)

  const fault = matchAndConsumeFault(faultFile, 'open', args)
  if (fault) {
    const code = await applyFaultRule(fault)
    if (code !== undefined) return code
  }
  return 0
}

async function runXcrunShim(args: string[], stateFile: string, faultFile: string | undefined, logFile: string | undefined): Promise<number> {
  const logEntry = buildCommandLogEntry('xcrun', args)
  appendLogAndOpen(stateFile, logFile, logEntry)

  if (args[0] === '--version') {
    const fault = matchAndConsumeFault(faultFile, '--version', args)
    if (fault) {
      const code = await applyFaultRule(fault)
      if (code !== undefined) return code
    }
    process.stdout.write('xcrun version 72\n')
    return 0
  }

  if (args[0] === '--find' && args[1] === 'simctl') {
    const fault = matchAndConsumeFault(faultFile, '--find', args)
    if (fault) {
      const code = await applyFaultRule(fault)
      if (code !== undefined) return code
    }
    process.stdout.write('simctl\n')
    return 0
  }

  if (args[0] !== 'simctl') {
    process.stderr.write(`xcrun: error: unable to find utility "${args[0] ?? ''}", not a developer tool or in PATH\n`)
    return 72
  }

  const subcommand = args[1] ?? ''
  const subArgs = args.slice(2)

  const fault = matchAndConsumeFault(faultFile, subcommand, subArgs)
  if (fault) {
    const code = await applyFaultRule(fault)
    if (code !== undefined) return code
  }

  switch (subcommand) {
    case 'list': {
      const state = withFileLock(stateFile, () => loadStateLocked(stateFile))
      return handleList(state, subArgs)
    }
    case 'create':
      return handleCreate(stateFile, subArgs)
    case 'boot':
      return handleBoot(stateFile, subArgs)
    case 'bootstatus':
      return handleBootstatus(stateFile, subArgs)
    case 'shutdown':
      return handleShutdown(stateFile, subArgs)
    case 'delete':
      return handleDelete(stateFile, subArgs)
    case 'erase':
      return handleErase(stateFile, subArgs)
    case 'rename':
      return handleRename(stateFile, subArgs)
    case 'io':
      return handleIo(stateFile, subArgs)
    case 'help':
      process.stdout.write(
        'Usage: simctl [--set <path>] [--profiles <path>] <subcommand> ...\n' +
          'Subcommands:\n' +
          '  list        List available devices, device types, runtimes, or device pairs.\n' +
          '  create      Create a new device.\n' +
          '  boot        Boot a device or device pair.\n' +
          '  bootstatus  Monitor a device until it finishes booting.\n' +
          '  shutdown    Shutdown a device.\n' +
          '  erase       Erase a device\'s contents and settings.\n' +
          '  rename      Rename a device.\n' +
          '  delete      Delete specified devices, unavailable devices, or all devices.\n' +
          '  io          Perform I/O operations on a device (e.g. screenshot).\n' +
          '  help        Print this usage message.\n',
      )
      return 0
    default:
      process.stderr.write(`Unrecognized subcommand: ${subcommand}\n`)
      return 64
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  let shimMode = process.env[ENV_SHIM_MODE] === 'open' ? 'open' : 'xcrun'
  const forwardedArgs: string[] = []

  for (const arg of rawArgs) {
    if (arg === '--shim-mode=open' || arg === '--shim-open') {
      shimMode = 'open'
    } else if (arg === '--shim-mode=xcrun' || arg === '--shim-xcrun') {
      shimMode = 'xcrun'
    } else {
      forwardedArgs.push(arg)
    }
  }

  const stateFile = process.env[ENV_STATE_FILE]
  if (!stateFile) {
    process.stderr.write(`fake-xcrun error: ${ENV_STATE_FILE} is not set\n`)
    process.exit(70)
  }

  const faultFile = process.env[ENV_FAULT_FILE]
  const logFile = process.env[ENV_LOG_FILE]

  const code =
    shimMode === 'open'
      ? await runOpenShim(forwardedArgs, stateFile, faultFile, logFile)
      : await runXcrunShim(forwardedArgs, stateFile, faultFile, logFile)
  process.exit(code)
}

function isMainExecution(): boolean {
  const invoked = process.argv[1]
  if (!invoked) return false
  const selfPath = fileURLToPath(import.meta.url)
  try {
    return fs.realpathSync(invoked) === fs.realpathSync(selfPath)
  } catch {
    return path.resolve(invoked) === path.resolve(selfPath)
  }
}

if (isMainExecution()) {
  main().catch((err: unknown) => {
    process.stderr.write(`fake-xcrun fatal error: ${String(err)}\n`)
    process.exit(70)
  })
}
