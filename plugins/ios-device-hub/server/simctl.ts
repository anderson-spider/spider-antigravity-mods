import { redactSecrets } from './redact.ts'

export type SimState = 'Creating' | 'Booting' | 'Booted' | 'Shutting Down' | 'Shutdown'

export const SIM_STATES: readonly SimState[] = [
  'Creating',
  'Booting',
  'Booted',
  'Shutting Down',
  'Shutdown',
] as const

export interface SimulatorDeviceType {
  identifier: string
  name: string
  productFamily: string
  modelIdentifier: string
  bundlePath: string
  minRuntimeVersion: number
  minRuntimeVersionString: string
  maxRuntimeVersion: number
  maxRuntimeVersionString: string
}

export interface SupportedDeviceTypeRef {
  identifier: string
  name: string
  productFamily: string
  bundlePath: string
}

export interface SimulatorRuntime {
  identifier: string
  name: string
  platform: string
  version: string
  buildversion: string
  isAvailable: boolean
  isInternal: boolean
  availabilityError?: string
  supportedArchitectures: string[]
  supportedDeviceTypes: SupportedDeviceTypeRef[]
  bundlePath: string
  runtimeRoot: string
  lastUsage?: Record<string, string>
}

export interface SimulatorDevice {
  udid: string
  name: string
  state: SimState | (string & {})
  isAvailable: boolean
  availabilityError?: string
  deviceTypeIdentifier: string
  runtimeIdentifier: string
  runtimeName: string
  platform?: string
  dataPath: string
  dataPathSize?: number
  logPath: string
  logPathSize?: number
  lastUsedAt?: string
}

export interface SimulatorPairEndpoint {
  udid: string
  name: string
  state: string
}

export interface SimulatorPair {
  pairId: string
  state: string
  watch?: SimulatorPairEndpoint
  phone?: SimulatorPairEndpoint
}

export interface SimctlListResult {
  deviceTypes: SimulatorDeviceType[]
  runtimes: SimulatorRuntime[]
  devices: SimulatorDevice[]
  pairs: SimulatorPair[]
}

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
  timedOut?: boolean
  spawnErrorCode?: string
}

export interface SimctlDeps {
  platform: NodeJS.Platform
  execSimctl(
    args: string[],
    options?: { timeoutMs?: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<CommandResult>
  openSimulatorApp(udid?: string, options?: { signal?: AbortSignal }): Promise<CommandResult>
  readTempPngAndRemove?(filePath: string): Promise<string>
  createTempPngPath?: () => string
}

export type ClassifiedSimctlErrorCode =
  | 'UNAVAILABLE_RUNTIME'
  | 'INVALID_DEVICE_TYPE'
  | 'INCOMPATIBLE_PAIR'
  | 'INVALID_IDENTIFIER'
  | 'INVALID_STATE'
  | 'UNSUPPORTED_PLATFORM'
  | 'COMMAND_FAILED'

export interface ClassifiedSimctlError {
  code: ClassifiedSimctlErrorCode
  message: string
  simErrorDomain?: string
  simErrorCode?: number
}

export interface BootstatusProgress {
  status?: number
  description: string
  isTerminal: boolean
}

const UUID_REGEX = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i
const RUNTIME_ID_PREFIX = 'com.apple.CoreSimulator.SimRuntime.'
const UNBOUNDED_MAX_VERSION = 4294967295

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asOptionalNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function asStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined
  const out: Record<string, string> = {}
  let hasEntry = false
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') {
      out[k] = v
      hasEntry = true
    }
  }
  return hasEntry ? out : undefined
}

export function inferPlatformFromRuntimeId(runtimeIdentifier: string): string | undefined {
  const suffix = runtimeIdentifier.startsWith(RUNTIME_ID_PREFIX)
    ? runtimeIdentifier.slice(RUNTIME_ID_PREFIX.length)
    : runtimeIdentifier
  const lower = suffix.toLowerCase()
  if (lower.startsWith('ios')) return 'iOS'
  if (lower.startsWith('watchos')) return 'watchOS'
  if (lower.startsWith('tvos')) return 'tvOS'
  if (lower.startsWith('xros') || lower.startsWith('visionos')) return 'visionOS'
  return undefined
}

export function formatRuntimeNameFromIdentifier(runtimeIdentifier: string): string {
  const suffix = runtimeIdentifier.startsWith(RUNTIME_ID_PREFIX)
    ? runtimeIdentifier.slice(RUNTIME_ID_PREFIX.length)
    : runtimeIdentifier
  const match = /^([A-Za-z]+)-(\d+(?:-\d+)*)$/.exec(suffix)
  if (!match) return suffix || runtimeIdentifier
  const rawPlatform = match[1] ?? ''
  const versionRaw = match[2] ?? ''
  const platform = rawPlatform.toLowerCase() === 'xros' ? 'visionOS' : rawPlatform
  return `${platform} ${versionRaw.replace(/-/g, '.')}`
}

function parseSupportedDeviceTypes(raw: unknown): SupportedDeviceTypeRef[] {
  if (!Array.isArray(raw)) return []
  const result: SupportedDeviceTypeRef[] = []
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue
    const identifier = asString(entry.identifier).trim()
    const name = asString(entry.name).trim()
    if (!identifier && !name) continue
    result.push({
      identifier,
      name,
      productFamily: asString(entry.productFamily),
      bundlePath: asString(entry.bundlePath),
    })
  }
  return result
}

function parseDeviceTypes(raw: unknown): SimulatorDeviceType[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new Error('Malformed JSON from xcrun simctl list: "devicetypes" must be an array.')
  }
  const out: SimulatorDeviceType[] = []
  for (const entry of raw) {
    if (!isPlainObject(entry)) {
      throw new Error('Malformed JSON from xcrun simctl list: device type entry must be an object.')
    }
    const identifier = asString(entry.identifier).trim()
    const name = asString(entry.name).trim()
    if (!identifier || !name) {
      throw new Error('Malformed JSON from xcrun simctl list: device type missing identifier or name.')
    }
    const minRuntimeVersion = asOptionalNumber(entry.minRuntimeVersion) ?? 0
    const maxRuntimeVersion = asOptionalNumber(entry.maxRuntimeVersion) ?? UNBOUNDED_MAX_VERSION
    out.push({
      identifier,
      name,
      productFamily: asString(entry.productFamily),
      modelIdentifier: asString(entry.modelIdentifier),
      bundlePath: asString(entry.bundlePath),
      minRuntimeVersion,
      minRuntimeVersionString: asString(entry.minRuntimeVersionString),
      maxRuntimeVersion,
      maxRuntimeVersionString: asString(entry.maxRuntimeVersionString),
    })
  }
  return out
}

function parseRuntimes(raw: unknown): SimulatorRuntime[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new Error('Malformed JSON from xcrun simctl list: "runtimes" must be an array.')
  }
  const out: SimulatorRuntime[] = []
  for (const entry of raw) {
    if (!isPlainObject(entry)) {
      throw new Error('Malformed JSON from xcrun simctl list: runtime entry must be an object.')
    }
    const identifier = asString(entry.identifier).trim()
    const name = asString(entry.name).trim()
    if (!identifier || !name) {
      throw new Error('Malformed JSON from xcrun simctl list: runtime missing identifier or name.')
    }
    const availabilityError = asOptionalNonEmptyString(entry.availabilityError)
    const lastUsage = asStringRecord(entry.lastUsage)
    const platform = asString(entry.platform).trim() || inferPlatformFromRuntimeId(identifier) || ''
    out.push({
      identifier,
      name,
      platform,
      version: asString(entry.version),
      buildversion: asString(entry.buildversion),
      isAvailable: entry.isAvailable === true,
      isInternal: entry.isInternal === true,
      ...(availabilityError !== undefined ? { availabilityError } : {}),
      supportedArchitectures: asStringArray(entry.supportedArchitectures),
      supportedDeviceTypes: parseSupportedDeviceTypes(entry.supportedDeviceTypes),
      bundlePath: asString(entry.bundlePath),
      runtimeRoot: asString(entry.runtimeRoot),
      ...(lastUsage !== undefined ? { lastUsage } : {}),
    })
  }
  return out
}

function parseDevices(raw: unknown, runtimeById: ReadonlyMap<string, SimulatorRuntime>): SimulatorDevice[] {
  if (raw === undefined) return []
  if (!isPlainObject(raw)) {
    throw new Error('Malformed JSON from xcrun simctl list: "devices" must be an object.')
  }
  const out: SimulatorDevice[] = []
  for (const [runtimeIdentifier, rawList] of Object.entries(raw)) {
    if (!Array.isArray(rawList)) {
      throw new Error(`Malformed JSON from xcrun simctl list: devices["${runtimeIdentifier}"] must be an array.`)
    }
    const runtime = runtimeById.get(runtimeIdentifier)
    const runtimeName = runtime?.name ?? formatRuntimeNameFromIdentifier(runtimeIdentifier)
    const platform = runtime?.platform || inferPlatformFromRuntimeId(runtimeIdentifier)
    for (const entry of rawList) {
      if (!isPlainObject(entry)) {
        throw new Error(`Malformed JSON from xcrun simctl list: device entry under "${runtimeIdentifier}" must be an object.`)
      }
      const udid = asString(entry.udid).trim()
      const name = asString(entry.name)
      const state = asString(entry.state)
      if (!udid || !state) {
        throw new Error(`Malformed JSON from xcrun simctl list: device entry under "${runtimeIdentifier}" missing udid or state.`)
      }
      const availabilityError = asOptionalNonEmptyString(entry.availabilityError)
      const dataPathSize = asOptionalNumber(entry.dataPathSize)
      const logPathSize = asOptionalNumber(entry.logPathSize)
      const lastUsedAt = asOptionalNonEmptyString(entry.lastUsedAt)
      out.push({
        udid,
        name,
        state,
        isAvailable: entry.isAvailable === true,
        ...(availabilityError !== undefined ? { availabilityError } : {}),
        deviceTypeIdentifier: asString(entry.deviceTypeIdentifier),
        runtimeIdentifier,
        runtimeName,
        ...(platform ? { platform } : {}),
        dataPath: asString(entry.dataPath),
        ...(dataPathSize !== undefined ? { dataPathSize } : {}),
        logPath: asString(entry.logPath),
        ...(logPathSize !== undefined ? { logPathSize } : {}),
        ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
      })
    }
  }
  return out
}

function parsePairEndpoint(raw: unknown): SimulatorPairEndpoint | undefined {
  if (!isPlainObject(raw)) return undefined
  const udid = asString(raw.udid).trim()
  if (!udid) return undefined
  return {
    udid,
    name: asString(raw.name),
    state: asString(raw.state),
  }
}

function parsePairs(raw: unknown): SimulatorPair[] {
  if (raw === undefined) return []
  if (!isPlainObject(raw)) {
    throw new Error('Malformed JSON from xcrun simctl list: "pairs" must be an object.')
  }
  const out: SimulatorPair[] = []
  for (const [pairId, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry)) {
      throw new Error(`Malformed JSON from xcrun simctl list: pairs["${pairId}"] must be an object.`)
    }
    const watch = parsePairEndpoint(entry.watch)
    const phone = parsePairEndpoint(entry.phone)
    out.push({
      pairId,
      state: asString(entry.state),
      ...(watch ? { watch } : {}),
      ...(phone ? { phone } : {}),
    })
  }
  return out
}

export function parseSimctlList(stdout: string): SimctlListResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Malformed JSON from xcrun simctl list: ${detail}`)
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Malformed JSON from xcrun simctl list: top-level value must be a JSON object.')
  }
  const runtimes = parseRuntimes(parsed.runtimes)
  const runtimeById = new Map<string, SimulatorRuntime>(runtimes.map((r) => [r.identifier, r]))
  const deviceTypes = parseDeviceTypes(parsed.devicetypes)
  const devices = parseDevices(parsed.devices, runtimeById)
  const pairs = parsePairs(parsed.pairs)
  return { deviceTypes, runtimes, devices, pairs }
}

export function parseCreateUdid(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i]
    if (candidate && UUID_REGEX.test(candidate)) {
      return candidate.toUpperCase()
    }
  }
  throw new Error('simctl create did not return a valid UDID.')
}

export function parseBootstatusLine(line: string): BootstatusProgress | undefined {
  const trimmed = line.trim()
  if (!trimmed) return undefined

  const statusMatch = /\bstatus\s*=\s*(\d+)/i.exec(trimmed)
  const status = statusMatch?.[1] !== undefined ? Number(statusMatch[1]) : undefined

  const terminalMatch = /\bisTerminal\s*=\s*(YES|NO|true|false|1|0)\b/i.exec(trimmed)
  const terminalRaw = terminalMatch?.[1]?.toLowerCase()
  const isTerminal = terminalRaw === 'yes' || terminalRaw === 'true' || terminalRaw === '1'

  return {
    ...(status !== undefined && Number.isFinite(status) ? { status } : {}),
    description: trimmed,
    isTerminal,
  }
}

export function buildListArgs(
  scope?: 'devices' | 'devicetypes' | 'runtimes' | 'pairs',
  filter?: string,
): string[] {
  const args = ['list', '--json']
  if (scope) {
    args.push(scope)
    if (filter && filter.trim().length > 0) {
      args.push(filter.trim())
    }
  }
  return args
}

export function buildBootArgs(udid: string, arch?: string): string[] {
  const target = udid.trim()
  if (!target) {
    throw new Error('buildBootArgs requires a non-empty simulator UDID.')
  }
  const cleanArch = arch?.trim()
  return cleanArch ? ['boot', target, `--arch=${cleanArch}`] : ['boot', target]
}

export function buildBootstatusArgs(
  udid: string,
  opts?: { bootIfNeeded?: boolean; dataMigration?: boolean },
): string[] {
  const target = udid.trim()
  if (!target) {
    throw new Error('buildBootstatusArgs requires a non-empty simulator UDID.')
  }
  const args = ['bootstatus', target]
  if (opts?.bootIfNeeded) args.push('-b')
  if (opts?.dataMigration) args.push('-d')
  return args
}

export function buildShutdownArgs(target: string): string[] {
  const cleanTarget = target.trim()
  if (!cleanTarget) {
    throw new Error('buildShutdownArgs requires a non-empty simulator UDID or "all".')
  }
  return ['shutdown', cleanTarget]
}

const MAX_SIMULATOR_NAME_LENGTH = 255
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/

export function validateSimulatorName(name: string, contextLabel = 'simulator name'): string {
  const cleanName = name.trim()
  if (!cleanName) {
    throw new Error(`${contextLabel} requires a non-empty simulator name.`)
  }
  if (cleanName.startsWith('-')) {
    throw new Error(`${contextLabel} must not start with "-".`)
  }
  if (CONTROL_CHAR_REGEX.test(cleanName)) {
    throw new Error(`${contextLabel} must not contain control characters.`)
  }
  if (cleanName.length > MAX_SIMULATOR_NAME_LENGTH) {
    throw new Error(`${contextLabel} must not exceed ${MAX_SIMULATOR_NAME_LENGTH} characters.`)
  }
  return cleanName
}

export function buildCreateArgs(name: string, deviceTypeId: string, runtimeId?: string): string[] {
  const cleanName = validateSimulatorName(name, 'buildCreateArgs simulator name')
  const cleanDeviceType = deviceTypeId.trim()
  if (!cleanDeviceType) {
    throw new Error('buildCreateArgs requires a non-empty device type identifier.')
  }
  const cleanRuntime = runtimeId?.trim()
  return cleanRuntime ? ['create', cleanName, cleanDeviceType, cleanRuntime] : ['create', cleanName, cleanDeviceType]
}

export function buildDeleteArgs(targets: string | readonly string[]): string[] {
  const list = (typeof targets === 'string' ? [targets] : targets)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  if (list.length === 0) {
    throw new Error('buildDeleteArgs requires at least one target.')
  }
  return ['delete', ...list]
}

export function buildEraseArgs(targets: string | readonly string[]): string[] {
  const list = (typeof targets === 'string' ? [targets] : targets)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  if (list.length === 0) {
    throw new Error('buildEraseArgs requires at least one target.')
  }
  return ['erase', ...list]
}

export function buildRenameArgs(udid: string, newName: string): string[] {
  const target = udid.trim()
  if (!target) {
    throw new Error('buildRenameArgs requires a non-empty simulator UDID.')
  }
  if (!newName.trim()) {
    throw new Error('buildRenameArgs requires a non-empty new name.')
  }
  const cleanName = validateSimulatorName(newName, 'buildRenameArgs new name')
  return ['rename', target, cleanName]
}

export function buildScreenshotArgs(
  udid: string,
  outputPath: string,
  opts?: { type?: 'png' | 'tiff' | 'bmp' | 'gif' | 'jpeg'; mask?: 'ignored' | 'alpha' | 'black'; display?: string },
): string[] {
  const target = udid.trim()
  if (!target) {
    throw new Error('buildScreenshotArgs requires a non-empty simulator UDID.')
  }
  const cleanPath = outputPath.trim()
  if (!cleanPath || cleanPath === '-') {
    throw new Error('buildScreenshotArgs requires a concrete output file path (never "-" or empty).')
  }
  const args = ['io', target, 'screenshot', `--type=${opts?.type ?? 'png'}`]
  if (opts?.display?.trim()) {
    args.push(`--display=${opts.display.trim()}`)
  }
  if (opts?.mask) {
    args.push(`--mask=${opts.mask}`)
  }
  args.push(cleanPath)
  return args
}

export function classifySimctlError(result: CommandResult): ClassifiedSimctlError {
  const stderr = redactSecrets(result.stderr.trim())
  const stdout = redactSecrets(result.stdout.trim())
  const combined = [stderr, stdout].filter((s) => s.trim().length > 0).join('\n')

  const simErrorMatch = /\bdomain=([^,\s)]+),\s*code=(\d+)/i.exec(combined)
  const simErrorDomain = simErrorMatch?.[1]
  const simErrorCode = simErrorMatch?.[2] !== undefined ? Number(simErrorMatch[2]) : undefined
  const isSimErrorDomain = !simErrorDomain || /SimError|CoreSimulator/i.test(simErrorDomain)

  const meta = {
    ...(simErrorDomain !== undefined ? { simErrorDomain } : {}),
    ...(simErrorCode !== undefined && Number.isFinite(simErrorCode) ? { simErrorCode } : {}),
  }

  if (
    result.spawnErrorCode === 'ENOENT' ||
    result.exitCode === 69 ||
    /xcrun:\s*error:.*unable to find utility\s+"simctl"/i.test(combined) ||
    /xcrun:\s*error:.*invalid active developer path/i.test(combined) ||
    /invalid active developer path/i.test(combined) ||
    /no developer tools were found/i.test(combined) ||
    /xcode license/i.test(combined) ||
    /you have not agreed to the xcode/i.test(combined) ||
    /xcode-select:\s*error/i.test(combined)
  ) {
    return {
      code: 'UNSUPPORTED_PLATFORM',
      message: combined || 'Xcode / xcrun simctl is not available on this host.',
      ...meta,
    }
  }

  if (result.timedOut === true || /\btimed?\s*out\b/i.test(combined)) {
    return {
      code: 'COMMAND_FAILED',
      message: combined || 'xcrun simctl command timed out.',
      ...meta,
    }
  }

  if (result.exitCode === 145 || /Invalid runtime:/i.test(combined)) {
    return {
      code: 'UNAVAILABLE_RUNTIME',
      message: combined || 'Requested simulator runtime is invalid or unavailable.',
      ...meta,
    }
  }

  if (result.exitCode === 146 || /Invalid device type:/i.test(combined)) {
    return {
      code: 'INVALID_DEVICE_TYPE',
      message: combined || 'Requested simulator device type is invalid.',
      ...meta,
    }
  }

  if (result.exitCode === 147 || (isSimErrorDomain && simErrorCode === 403) || /Incompatible device/i.test(combined)) {
    return {
      code: 'INCOMPATIBLE_PAIR',
      message: combined || 'Device type is incompatible with the selected runtime.',
      ...meta,
    }
  }

  if (
    result.exitCode === 148 ||
    /Invalid device(?: or device pair)?:/i.test(combined) ||
    /No devices are booted/i.test(combined)
  ) {
    return {
      code: 'INVALID_IDENTIFIER',
      message: combined || 'Simulator UDID or name was not found.',
      ...meta,
    }
  }

  if (
    result.exitCode === 149 ||
    (isSimErrorDomain && simErrorCode === 405) ||
    /Unable to (?:boot|shutdown|erase)[^.\n]*in current state/i.test(combined)
  ) {
    return {
      code: 'INVALID_STATE',
      message: combined || 'Simulator is not in a valid state for this operation.',
      ...meta,
    }
  }

  return {
    code: 'COMMAND_FAILED',
    message: combined || `xcrun simctl failed with exit code ${result.exitCode}.`,
    ...meta,
  }
}

export function productFamilyToPlatform(productFamily: string): string | undefined {
  const normalized = productFamily.trim().toLowerCase()
  if (normalized === 'iphone' || normalized === 'ipad' || normalized === 'ipod') return 'iOS'
  if (normalized === 'apple watch') return 'watchOS'
  if (normalized === 'apple tv') return 'tvOS'
  if (normalized === 'apple vision') return 'visionOS'
  return undefined
}

export function parseVersionTuple(version: string): [number, number, number] {
  const parts = version.trim().split('.')
  const toPart = (raw: string | undefined): number => {
    if (!raw) return 0
    const match = /^(\d+)/.exec(raw.trim())
    if (!match?.[1]) return 0
    const parsed = Number(match[1])
    return Number.isFinite(parsed) ? parsed : 0
  }
  return [toPart(parts[0]), toPart(parts[1]), toPart(parts[2])]
}

export function decodePackedVersion(packed: number): [number, number, number] {
  if (!Number.isFinite(packed) || packed < 0) return [0, 0, 0]
  const unsigned = packed >>> 0
  return [(unsigned >>> 16) & 0xffff, (unsigned >>> 8) & 0xff, unsigned & 0xff]
}

export function compareVersionTuples(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  if (a[0] !== b[0]) return a[0] - b[0]
  if (a[1] !== b[1]) return a[1] - b[1]
  return a[2] - b[2]
}

export function isDeviceTypeCompatibleWithRuntime(
  deviceType: SimulatorDeviceType,
  runtime: SimulatorRuntime,
): boolean {
  if (runtime.supportedDeviceTypes.length > 0) {
    return runtime.supportedDeviceTypes.some((supported) => supported.identifier === deviceType.identifier)
  }
  const expectedPlatform = productFamilyToPlatform(deviceType.productFamily)
  if (expectedPlatform && runtime.platform && expectedPlatform !== runtime.platform) {
    return false
  }
  const runtimeVer = parseVersionTuple(runtime.version)
  const minVer = deviceType.minRuntimeVersionString.trim()
    ? parseVersionTuple(deviceType.minRuntimeVersionString)
    : decodePackedVersion(deviceType.minRuntimeVersion)
  const maxVer = deviceType.maxRuntimeVersionString.trim()
    ? parseVersionTuple(deviceType.maxRuntimeVersionString)
    : decodePackedVersion(deviceType.maxRuntimeVersion)
  return compareVersionTuples(runtimeVer, minVer) >= 0 && compareVersionTuples(runtimeVer, maxVer) <= 0
}

export function selectDefaultRuntime(
  runtimes: readonly SimulatorRuntime[],
  deviceType: SimulatorDeviceType,
): SimulatorRuntime | undefined {
  const compatible = runtimes.filter(
    (runtime) => runtime.isAvailable && isDeviceTypeCompatibleWithRuntime(deviceType, runtime),
  )
  if (compatible.length === 0) return undefined

  const expectedPlatform = productFamilyToPlatform(deviceType.productFamily)
  const sorted = [...compatible].sort((a, b) => {
    if (expectedPlatform) {
      const aMatch = a.platform === expectedPlatform ? 0 : 1
      const bMatch = b.platform === expectedPlatform ? 0 : 1
      if (aMatch !== bMatch) return aMatch - bMatch
    }
    const aInternal = a.isInternal ? 1 : 0
    const bInternal = b.isInternal ? 1 : 0
    if (aInternal !== bInternal) return aInternal - bInternal

    const verCmp = compareVersionTuples(parseVersionTuple(b.version), parseVersionTuple(a.version))
    if (verCmp !== 0) return verCmp

    return b.buildversion.localeCompare(a.buildversion)
  })
  return sorted[0]
}
