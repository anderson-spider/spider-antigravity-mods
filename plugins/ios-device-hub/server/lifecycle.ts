import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { redactSecrets } from './redact.ts'
import {
  buildBootArgs,
  buildBootstatusArgs,
  buildCreateArgs,
  buildDeleteArgs,
  buildEraseArgs,
  buildListArgs,
  buildRenameArgs,
  buildScreenshotArgs,
  buildShutdownArgs,
  classifySimctlError,
  isDeviceTypeCompatibleWithRuntime,
  parseBootstatusLine,
  parseCreateUdid,
  parseSimctlList,
  productFamilyToPlatform,
  selectDefaultRuntime,
  validateSimulatorName,
  type CommandResult,
  type SimctlDeps,
  type SimctlListResult,
  type SimulatorDevice,
  type SimulatorDeviceType,
  type SimulatorRuntime,
} from './simctl.ts'
import type { PrefsStore } from './store.ts'

export type LifecycleErrorCode =
  | 'INVALID_IDENTIFIER'
  | 'AMBIGUOUS_NAME'
  | 'INVALID_STATE'
  | 'DUPLICATE_SIMULATOR'
  | 'INVALID_DEVICE_TYPE'
  | 'UNAVAILABLE_RUNTIME'
  | 'INCOMPATIBLE_PAIR'
  | 'UNSUPPORTED_PLATFORM'
  | 'COMMAND_FAILED'

export interface AmbiguousCandidate {
  udid: string
  name: string
  runtime: string
  state: string
}

export class LifecycleError extends Error {
  readonly code: LifecycleErrorCode
  readonly candidates?: readonly AmbiguousCandidate[]
  readonly details?: Record<string, unknown>

  constructor(
    code: LifecycleErrorCode,
    message: string,
    options?: {
      candidates?: readonly AmbiguousCandidate[]
      details?: Record<string, unknown>
    },
  ) {
    super(message)
    this.name = 'LifecycleError'
    this.code = code
    if (options?.candidates !== undefined) {
      this.candidates = options.candidates
    }
    if (options?.details !== undefined) {
      this.details = options.details
    }
  }
}

export class KeyedMutex {
  private readonly chains = new Map<string, Promise<void>>()

  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(
      () => next,
      () => next,
    )
    this.chains.set(key, tail)
    await prev.catch(() => undefined)
    try {
      return await fn()
    } finally {
      release()
      if (this.chains.get(key) === tail) {
        this.chains.delete(key)
      }
    }
  }

  async withLocks<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
    const ordered = [...new Set(keys)].sort()
    const runAt = (index: number): Promise<T> => {
      const key = ordered[index]
      if (key === undefined) return fn()
      return this.withLock(key, () => runAt(index + 1))
    }
    return runAt(0)
  }
}

export interface ListParams {
  state?: string
  runtime?: string
  platform?: string
  availableOnly?: boolean
  query?: string
  includeRuntimes?: boolean
  includeDeviceTypes?: boolean
}

export interface ListCounts {
  total: number
  booted: number
  shutdown: number
  unavailable: number
}

export interface ListResult {
  devices: SimulatorDevice[]
  runtimes?: SimulatorRuntime[]
  deviceTypes?: SimulatorDeviceType[]
  counts: ListCounts
}

export interface StartParams {
  udid?: string
  name?: string
  runtime?: string
  waitForBoot?: boolean
  openGui?: boolean
  arch?: string
  ignoreIfBooted?: boolean
}

export interface StartResult {
  device: SimulatorDevice
  alreadyBooted: boolean
  bootWaited: boolean
  guiOpened: boolean
  warnings?: string[]
}

export interface StopParams {
  udid?: string
  name?: string
  runtime?: string
  all?: boolean
  ignoreIfShutdown?: boolean
}

export interface StopResult {
  stopped: SimulatorDevice[]
  alreadyShutdown: boolean
  warnings?: string[]
}

export interface CreateParams {
  name: string
  deviceType: string
  runtime?: string
  allowDuplicateName?: boolean
}

export interface CreateResult {
  device: SimulatorDevice
  udid: string
  name: string
  deviceType: string
  runtime: string
  warnings?: string[]
}

export interface DeleteParams {
  udid?: string
  name?: string
  runtime?: string
  unavailable?: boolean
  force?: boolean
}

export interface DeletedDeviceRef {
  udid: string
  name?: string
  runtime?: string
}

export interface DeleteResult {
  deleted: DeletedDeviceRef[]
  wasBootedStopped: boolean
  warnings?: string[]
}

export type ManageAction =
  | 'runtimes'
  | 'devicetypes'
  | 'bootstatus'
  | 'erase'
  | 'rename'
  | 'open_gui'
  | 'screenshot'

export interface ManageParams {
  action: ManageAction
  udid?: string
  name?: string
  runtime?: string
  newName?: string
  availableOnly?: boolean
}

export type ManageResult =
  | { action: 'runtimes'; runtimes: SimulatorRuntime[] }
  | { action: 'devicetypes'; deviceTypes: SimulatorDeviceType[] }
  | { action: 'bootstatus'; device: SimulatorDevice; warnings?: string[] }
  | { action: 'erase'; device: SimulatorDevice; warnings?: string[] }
  | { action: 'rename'; device: SimulatorDevice; warnings?: string[] }
  | { action: 'open_gui'; device?: SimulatorDevice }
  | { action: 'screenshot'; device: SimulatorDevice; mimeType: 'image/png'; pngBase64: string }

export interface LifecycleOperationOptions {
  onProgress?: (message: string) => void
  signal?: AbortSignal
}

export interface LifecycleService {
  list(params?: ListParams, options?: LifecycleOperationOptions): Promise<ListResult>
  start(params: StartParams, options?: LifecycleOperationOptions): Promise<StartResult>
  stop(params: StopParams, options?: LifecycleOperationOptions): Promise<StopResult>
  create(params: CreateParams, options?: LifecycleOperationOptions): Promise<CreateResult>
  delete(params: DeleteParams, options?: LifecycleOperationOptions): Promise<DeleteResult>
  manage(params: ManageParams, options?: LifecycleOperationOptions): Promise<ManageResult>
}

const BOOT_TIMEOUT_MS = 60_000
const SHUTDOWN_TIMEOUT_MS = 60_000
const CREATE_TIMEOUT_MS = 60_000
const DELETE_TIMEOUT_MS = 60_000
const ERASE_TIMEOUT_MS = 60_000
const BOOTSTATUS_TIMEOUT_MS = 120_000
const SCREENSHOT_TIMEOUT_MS = 15_000

function normalizeToken(value: string): string {
  return value.trim().toLowerCase()
}

function extractRuntimeVersionFromDevice(device: SimulatorDevice): string | undefined {
  const nameMatch = /^[A-Za-z]+\s+(\d+(?:\.\d+)*)(?:\b|$)/.exec(device.runtimeName.trim())
  if (nameMatch?.[1]) return nameMatch[1]
  const prefix = 'com.apple.CoreSimulator.SimRuntime.'
  const suffix = device.runtimeIdentifier.startsWith(prefix)
    ? device.runtimeIdentifier.slice(prefix.length)
    : device.runtimeIdentifier
  const idMatch = /^[A-Za-z]+-(\d+(?:-\d+)*)(?:-|$)/.exec(suffix)
  if (idMatch?.[1]) return idMatch[1].replace(/-/g, '.')
  return undefined
}

function formatPlatformVersionDash(platform: string | undefined, version: string): string | undefined {
  const platformDash = platform ? normalizeToken(platform).replace(/\s+/g, '-') : ''
  const versionDash = normalizeToken(version).replace(/\./g, '-')
  if (!platformDash || !versionDash) return undefined
  return `${platformDash}-${versionDash}`
}

function matchesPlatformVersion(
  platform: string | undefined,
  version: string,
  normalizedDash: string,
): boolean {
  const platformDash = platform ? normalizeToken(platform).replace(/\s+/g, '-') : ''
  const platformVersionDash = formatPlatformVersionDash(platform, version)
  if (!platformDash || !platformVersionDash) return false
  if (platformVersionDash === normalizedDash) return true
  const prefix = `${platformDash}-`
  if (!normalizedDash.startsWith(prefix)) return false
  const queryVersionDash = normalizedDash.slice(prefix.length)
  return queryVersionDash.includes('-') && platformVersionDash.startsWith(`${normalizedDash}-`)
}

function matchesRuntimeFilter(
  device: SimulatorDevice,
  runtimeFilter: string,
  runtimes: readonly SimulatorRuntime[],
): boolean {
  const needle = normalizeToken(runtimeFilter)
  if (!needle) return true
  if (normalizeToken(device.runtimeIdentifier) === needle) return true
  if (normalizeToken(device.runtimeName) === needle) return true
  const normalizedDash = needle.replace(/\s+/g, '-').replace(/\./g, '-')
  if (normalizeToken(device.runtimeName).replace(/\s+/g, '-').replace(/\./g, '-') === normalizedDash) {
    return true
  }
  const hasVersionSeparator = needle.includes('.') || needle.includes('-')
  const dottedNeedle = needle.replace(/-/g, '.')
  const runtime = runtimes.find((r) => r.identifier === device.runtimeIdentifier)
  if (runtime) {
    const rtVersion = normalizeToken(runtime.version)
    if (rtVersion === needle) return true
    if (rtVersion.replace(/\./g, '-') === normalizedDash) return true
    if (hasVersionSeparator && rtVersion.startsWith(`${dottedNeedle}.`)) return true
    if (normalizeToken(runtime.name) === needle) return true
    if (matchesPlatformVersion(runtime.platform, runtime.version, normalizedDash)) return true
  }
  const inferredVersion = extractRuntimeVersionFromDevice(device)
  if (inferredVersion) {
    const normalizedVer = normalizeToken(inferredVersion)
    if (normalizedVer === needle || normalizedVer.replace(/\./g, '-') === normalizedDash) {
      return true
    }
    if (hasVersionSeparator && normalizedVer.startsWith(`${dottedNeedle}.`)) {
      return true
    }
    if (matchesPlatformVersion(device.platform, inferredVersion, normalizedDash)) {
      return true
    }
  }
  if (normalizeToken(device.runtimeIdentifier).endsWith(`.${normalizedDash}`)) return true
  return false
}

function computeCounts(devices: readonly SimulatorDevice[]): ListCounts {
  let booted = 0
  let shutdown = 0
  let unavailable = 0
  for (const device of devices) {
    if (device.state === 'Booted') booted += 1
    if (device.state === 'Shutdown') shutdown += 1
    if (!device.isAvailable) unavailable += 1
  }
  return {
    total: devices.length,
    booted,
    shutdown,
    unavailable,
  }
}

function resolveDeviceType(
  deviceTypes: readonly SimulatorDeviceType[],
  query: string,
): SimulatorDeviceType | undefined {
  const clean = query.trim()
  const lower = clean.toLowerCase()
  return (
    deviceTypes.find((dt) => dt.identifier === clean) ??
    deviceTypes.find((dt) => dt.name === clean) ??
    deviceTypes.find((dt) => dt.identifier.toLowerCase() === lower) ??
    deviceTypes.find((dt) => dt.name.toLowerCase() === lower)
  )
}

function rankRuntimeCandidate(
  a: SimulatorRuntime,
  b: SimulatorRuntime,
  deviceType?: SimulatorDeviceType,
  exactVersion?: string,
): number {
  if (deviceType) {
    const aCompat = isDeviceTypeCompatibleWithRuntime(deviceType, a) ? 0 : 1
    const bCompat = isDeviceTypeCompatibleWithRuntime(deviceType, b) ? 0 : 1
    if (aCompat !== bCompat) return aCompat - bCompat

    const expectedPlatform = productFamilyToPlatform(deviceType.productFamily)
    if (expectedPlatform) {
      const aPlat = a.platform === expectedPlatform ? 0 : 1
      const bPlat = b.platform === expectedPlatform ? 0 : 1
      if (aPlat !== bPlat) return aPlat - bPlat
    }
  }
  const aAvail = a.isAvailable ? 0 : 1
  const bAvail = b.isAvailable ? 0 : 1
  if (aAvail !== bAvail) return aAvail - bAvail

  if (exactVersion) {
    const aExact = a.version.toLowerCase() === exactVersion ? 0 : 1
    const bExact = b.version.toLowerCase() === exactVersion ? 0 : 1
    if (aExact !== bExact) return aExact - bExact
  }

  const aInternal = a.isInternal ? 1 : 0
  const bInternal = b.isInternal ? 1 : 0
  return aInternal - bInternal
}

function pickBestRuntimeMatch(
  matches: readonly SimulatorRuntime[],
  deviceType?: SimulatorDeviceType,
  exactVersion?: string,
): SimulatorRuntime | undefined {
  if (matches.length === 0) return undefined
  if (matches.length === 1) return matches[0]
  return [...matches].sort((a, b) => rankRuntimeCandidate(a, b, deviceType, exactVersion))[0]
}

function resolveRuntime(
  runtimes: readonly SimulatorRuntime[],
  query: string,
  deviceType?: SimulatorDeviceType,
): SimulatorRuntime | undefined {
  const clean = query.trim()
  const lower = clean.toLowerCase()
  const dashed = lower.replace(/\s+/g, '-').replace(/\./g, '-')

  const byExactId = runtimes.filter((rt) => rt.identifier === clean)
  if (byExactId.length > 0) return pickBestRuntimeMatch(byExactId, deviceType)

  const byExactName = runtimes.filter((rt) => rt.name === clean)
  if (byExactName.length > 0) return pickBestRuntimeMatch(byExactName, deviceType)

  const byLowerId = runtimes.filter((rt) => rt.identifier.toLowerCase() === lower)
  if (byLowerId.length > 0) return pickBestRuntimeMatch(byLowerId, deviceType)

  const byLowerName = runtimes.filter((rt) => rt.name.toLowerCase() === lower)
  if (byLowerName.length > 0) return pickBestRuntimeMatch(byLowerName, deviceType)

  const byDashedSuffix = runtimes.filter((rt) => rt.identifier.toLowerCase().endsWith(`.${dashed}`))
  if (byDashedSuffix.length > 0) return pickBestRuntimeMatch(byDashedSuffix, deviceType)

  const byExactPlatformVersion = runtimes.filter(
    (rt) => formatPlatformVersionDash(rt.platform, rt.version) === dashed,
  )
  if (byExactPlatformVersion.length > 0) return pickBestRuntimeMatch(byExactPlatformVersion, deviceType)

  const byPrefixPlatformVersion = runtimes.filter((rt) =>
    matchesPlatformVersion(rt.platform, rt.version, dashed),
  )
  if (byPrefixPlatformVersion.length > 0) {
    return pickBestRuntimeMatch(byPrefixPlatformVersion, deviceType)
  }

  const dotted = lower.replace(/-/g, '.')
  const hasDot = dotted.includes('.')
  const byVersion = runtimes.filter((rt) => {
    const ver = rt.version.toLowerCase()
    if (ver === lower || ver === dotted) return true
    return hasDot && ver.startsWith(`${dotted}.`)
  })
  if (byVersion.length > 0) return pickBestRuntimeMatch(byVersion, deviceType, dotted)

  return undefined
}

function udidLockKey(udid: string): string {
  return udid.trim().toUpperCase()
}

function resolveTargetDevice(
  params: { udid?: string; name?: string; runtime?: string },
  devices: readonly SimulatorDevice[],
  runtimes: readonly SimulatorRuntime[],
): SimulatorDevice {
  const udid = params.udid?.trim()
  const name = params.name?.trim()
  const runtime = params.runtime?.trim()

  if (!udid && !name) {
    throw new LifecycleError('INVALID_IDENTIFIER', 'Simulator udid or name is required.')
  }

  if (udid) {
    const byUdid = devices.find((d) => d.udid.toLowerCase() === udid.toLowerCase())
    if (!byUdid) {
      throw new LifecycleError('INVALID_IDENTIFIER', `Simulator with UDID "${udid}" was not found.`)
    }
    if (runtime && !matchesRuntimeFilter(byUdid, runtime, runtimes)) {
      throw new LifecycleError(
        'INVALID_IDENTIFIER',
        `Simulator "${byUdid.udid}" does not belong to runtime "${runtime}".`,
      )
    }
    return byUdid
  }

  const scoped = runtime ? devices.filter((d) => matchesRuntimeFilter(d, runtime, runtimes)) : [...devices]
  const exactMatches = scoped.filter((d) => d.name === name)
  const matches =
    exactMatches.length > 0
      ? exactMatches
      : scoped.filter((d) => d.name.toLowerCase() === (name ?? '').toLowerCase())

  if (matches.length === 0) {
    const suffix = runtime ? ` for runtime "${runtime}"` : ''
    throw new LifecycleError('INVALID_IDENTIFIER', `Simulator named "${name}"${suffix} was not found.`)
  }
  if (matches.length > 1) {
    throw new LifecycleError(
      'AMBIGUOUS_NAME',
      `Multiple simulators match "${name}". Specify a UDID or runtime to disambiguate.`,
      {
        candidates: matches.map((d) => ({
          udid: d.udid,
          name: d.name,
          runtime: d.runtimeName,
          state: d.state,
        })),
      },
    )
  }

  const resolved = matches[0]
  if (!resolved) {
    throw new LifecycleError('INVALID_IDENTIFIER', `Simulator named "${name}" was not found.`)
  }
  return resolved
}

export function createLifecycleService(deps: SimctlDeps, store?: PrefsStore): LifecycleService {
  const mutex = new KeyedMutex()

  function assertSupportedHost(): void {
    if (deps.platform !== 'darwin') {
      throw new LifecycleError(
        'UNSUPPORTED_PLATFORM',
        'iOS Simulator management requires macOS (darwin) with Xcode and xcrun simctl.',
        { details: { platform: deps.platform } },
      )
    }
  }

  function throwFromCommandResult(result: CommandResult, extraDetails?: Record<string, unknown>): never {
    const classified = classifySimctlError(result)
    throw new LifecycleError(classified.code, classified.message, {
      details: {
        exitCode: result.exitCode,
        ...(classified.simErrorDomain ? { simErrorDomain: classified.simErrorDomain } : {}),
        ...(classified.simErrorCode !== undefined ? { simErrorCode: classified.simErrorCode } : {}),
        ...extraDetails,
      },
    })
  }

  async function fetchSnapshot(
    scope?: 'devices' | 'devicetypes' | 'runtimes' | 'pairs',
    signal?: AbortSignal,
  ): Promise<SimctlListResult> {
    const res = await deps.execSimctl(buildListArgs(scope), signal ? { signal } : undefined)
    if (res.exitCode !== 0) {
      throwFromCommandResult(res)
    }
    try {
      return parseSimctlList(res.stdout)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new LifecycleError('COMMAND_FAILED', redactSecrets(msg))
    }
  }

  async function fetchSnapshotBestEffort(
    signal?: AbortSignal,
  ): Promise<{ snap?: SimctlListResult; warning?: string }> {
    try {
      return { snap: await fetchSnapshot(undefined, signal) }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { warning: `Post-operation refresh skipped: ${redactSecrets(msg)}` }
    }
  }

  function findByUdidOrThrow(devices: readonly SimulatorDevice[], udid: string): SimulatorDevice {
    const found = devices.find((d) => d.udid.toLowerCase() === udid.toLowerCase())
    if (!found) {
      throw new LifecycleError('INVALID_IDENTIFIER', `Simulator with UDID "${udid}" no longer exists.`)
    }
    return found
  }

  async function runBootstatus(
    udid: string,
    onProgress?: (message: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await deps.execSimctl(buildBootstatusArgs(udid), {
      timeoutMs: BOOTSTATUS_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
      onStdoutLine: onProgress
        ? (line) => {
            const parsed = parseBootstatusLine(line)
            if (parsed) {
              onProgress(parsed.description)
            }
          }
        : undefined,
    })
    if (res.exitCode !== 0) {
      throwFromCommandResult(res)
    }
  }

  async function openGuiOrThrow(udid?: string, signal?: AbortSignal): Promise<void> {
    const res = await deps.openSimulatorApp(udid, signal ? { signal } : undefined)
    if (res.exitCode !== 0) {
      const msg = redactSecrets(res.stderr.trim() || res.stdout.trim()) || 'Failed to open Simulator.app.'
      if (res.spawnErrorCode === 'ENOENT') {
        throw new LifecycleError('UNSUPPORTED_PLATFORM', msg, {
          details: { exitCode: res.exitCode },
        })
      }
      throw new LifecycleError('COMMAND_FAILED', msg, {
        details: { exitCode: res.exitCode },
      })
    }
  }

  async function unpinDeletedUdids(udids: readonly string[]): Promise<string | undefined> {
    if (!store || udids.length === 0) return undefined
    try {
      await store.unpin(udids)
      return undefined
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return `Deleted simulator(s), but could not update pinned preferences: ${redactSecrets(msg)}`
    }
  }

  function validateNameOrThrow(name: string, fieldName: string): string {
    try {
      return validateSimulatorName(name, fieldName)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new LifecycleError('INVALID_IDENTIFIER', redactSecrets(msg))
    }
  }

  return {
    async list(params = {}, options) {
      assertSupportedHost()
      const snap = await fetchSnapshot(undefined, options?.signal)

      const filtered = snap.devices.filter((device) => {
        if (params.availableOnly && !device.isAvailable) return false
        if (params.state?.trim() && device.state.toLowerCase() !== params.state.trim().toLowerCase()) {
          return false
        }
        if (params.platform?.trim()) {
          const devPlatform = device.platform ?? ''
          if (devPlatform.toLowerCase() !== params.platform.trim().toLowerCase()) return false
        }
        if (params.runtime?.trim() && !matchesRuntimeFilter(device, params.runtime, snap.runtimes)) {
          return false
        }
        if (params.query?.trim()) {
          const q = params.query.trim().toLowerCase()
          const hay = [
            device.udid,
            device.name,
            device.runtimeName,
            device.runtimeIdentifier,
            device.deviceTypeIdentifier,
            device.state,
          ]
            .join(' ')
            .toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })

      return {
        devices: filtered,
        ...(params.includeRuntimes ? { runtimes: snap.runtimes } : {}),
        ...(params.includeDeviceTypes ? { deviceTypes: snap.deviceTypes } : {}),
        counts: computeCounts(filtered),
      }
    },

    async start(params, options) {
      assertSupportedHost()
      const signal = options?.signal
      const initialSnap = await fetchSnapshot(undefined, signal)
      const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)

      return mutex.withLock(udidLockKey(target.udid), async () => {
        const freshSnap = await fetchSnapshot(undefined, signal)
        const device = findByUdidOrThrow(freshSnap.devices, target.udid)

        if (!device.isAvailable) {
          throw new LifecycleError(
            'UNAVAILABLE_RUNTIME',
            device.availabilityError
              ? `Simulator "${device.name}" (${device.udid}) is unavailable: ${device.availabilityError}`
              : `Simulator "${device.name}" (${device.udid}) is unavailable.`,
          )
        }

        if (device.state === 'Booted') {
          if (!params.ignoreIfBooted) {
            throw new LifecycleError(
              'INVALID_STATE',
              `Simulator "${device.name}" (${device.udid}) is already Booted.`,
            )
          }
          const warnings: string[] = []
          let bootWaited = false
          if (params.waitForBoot) {
            await runBootstatus(device.udid, options?.onProgress, signal)
            bootWaited = true
          }
          let guiOpened = false
          if (params.openGui) {
            await openGuiOrThrow(device.udid, signal)
            guiOpened = true
          }
          let updated = device
          if (bootWaited) {
            const after = await fetchSnapshotBestEffort(signal)
            if (after.warning) warnings.push(after.warning)
            updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? device
          }
          return {
            device: updated,
            alreadyBooted: true,
            bootWaited,
            guiOpened,
            ...(warnings.length > 0 ? { warnings } : {}),
          }
        }

        if (device.state === 'Booting') {
          if (params.waitForBoot) {
            await runBootstatus(device.udid, options?.onProgress, signal)
            let guiOpened = false
            if (params.openGui) {
              await openGuiOrThrow(device.udid, signal)
              guiOpened = true
            }
            const warnings: string[] = []
            const after = await fetchSnapshotBestEffort(signal)
            if (after.warning) warnings.push(after.warning)
            const updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? {
              ...device,
              state: 'Booted',
            }
            return {
              device: updated,
              alreadyBooted: false,
              bootWaited: true,
              guiOpened,
              ...(warnings.length > 0 ? { warnings } : {}),
            }
          }
          if (params.ignoreIfBooted) {
            let guiOpened = false
            if (params.openGui) {
              await openGuiOrThrow(device.udid, signal)
              guiOpened = true
            }
            return {
              device,
              alreadyBooted: true,
              bootWaited: false,
              guiOpened,
            }
          }
          throw new LifecycleError(
            'INVALID_STATE',
            `Simulator "${device.name}" (${device.udid}) is currently Booting.`,
          )
        }

        if (device.state !== 'Shutdown') {
          throw new LifecycleError(
            'INVALID_STATE',
            `Cannot start simulator "${device.name}" (${device.udid}) while in state "${device.state}".`,
          )
        }

        const bootRes = await deps.execSimctl(buildBootArgs(device.udid, params.arch), {
          timeoutMs: BOOT_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        })
        if (bootRes.exitCode !== 0) {
          throwFromCommandResult(bootRes)
        }

        let bootWaited = false
        if (params.waitForBoot) {
          await runBootstatus(device.udid, options?.onProgress, signal)
          bootWaited = true
        }

        let guiOpened = false
        if (params.openGui) {
          await openGuiOrThrow(device.udid, signal)
          guiOpened = true
        }

        const warnings: string[] = []
        const after = await fetchSnapshotBestEffort(signal)
        if (after.warning) warnings.push(after.warning)
        const updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? {
          ...device,
          state: bootWaited ? 'Booted' : 'Booting',
        }

        return {
          device: updated,
          alreadyBooted: false,
          bootWaited,
          guiOpened,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      })
    },

    async stop(params, options) {
      assertSupportedHost()
      const signal = options?.signal

      if (params.all) {
        if (params.udid?.trim() || params.name?.trim()) {
          throw new LifecycleError('INVALID_IDENTIFIER', 'Cannot combine all=true with udid or name.')
        }
        const runtimeFilter = params.runtime?.trim()
        return mutex.withLock('__bulk__', async () => {
          const freshSnap = await fetchSnapshot(undefined, signal)
          const candidateRunning = freshSnap.devices.filter(
            (d) =>
              (d.state === 'Booted' || d.state === 'Booting') &&
              (!runtimeFilter || matchesRuntimeFilter(d, runtimeFilter, freshSnap.runtimes)),
          )

          if (candidateRunning.length === 0) {
            if (params.ignoreIfShutdown === false) {
              throw new LifecycleError('INVALID_STATE', 'No simulators are currently booted.')
            }
            return { stopped: [], alreadyShutdown: true }
          }

          const candidateKeys = candidateRunning.map((d) => udidLockKey(d.udid))
          const candidateSet = new Set(candidateKeys)

          return mutex.withLocks(candidateKeys, async () => {
            const verifiedSnap = await fetchSnapshot(undefined, signal)
            const runningNow = verifiedSnap.devices.filter(
              (d) =>
                candidateSet.has(udidLockKey(d.udid)) &&
                (d.state === 'Booted' || d.state === 'Booting') &&
                (!runtimeFilter || matchesRuntimeFilter(d, runtimeFilter, verifiedSnap.runtimes)),
            )

            if (runningNow.length === 0) {
              if (params.ignoreIfShutdown === false) {
                throw new LifecycleError('INVALID_STATE', 'No simulators are currently booted.')
              }
              return { stopped: [], alreadyShutdown: true }
            }

            const stoppedDevices: SimulatorDevice[] = []
            for (const dev of runningNow) {
              const res = await deps.execSimctl(buildShutdownArgs(dev.udid), {
                timeoutMs: SHUTDOWN_TIMEOUT_MS,
                ...(signal ? { signal } : {}),
              })
              if (res.exitCode !== 0) {
                const classified = classifySimctlError(res)
                if (classified.code === 'INVALID_STATE' && params.ignoreIfShutdown !== false) {
                  continue
                }
                throwFromCommandResult(
                  res,
                  stoppedDevices.length > 0
                    ? { partialStoppedUdids: stoppedDevices.map((d) => d.udid) }
                    : undefined,
                )
              }
              stoppedDevices.push(dev)
            }

            const warnings: string[] = []
            const after = await fetchSnapshotBestEffort(signal)
            if (after.warning) warnings.push(after.warning)
            const stopped = stoppedDevices.map(
              (dev) =>
                after.snap?.devices.find((d) => d.udid === dev.udid) ?? {
                  ...dev,
                  state: 'Shutdown',
                },
            )

            return {
              stopped,
              alreadyShutdown: stopped.length === 0,
              ...(warnings.length > 0 ? { warnings } : {}),
            }
          })
        })
      }

      const initialSnap = await fetchSnapshot(undefined, signal)
      const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)

      return mutex.withLock(udidLockKey(target.udid), async () => {
        const freshSnap = await fetchSnapshot(undefined, signal)
        const device = findByUdidOrThrow(freshSnap.devices, target.udid)

        if (device.state === 'Shutdown') {
          if (params.ignoreIfShutdown) {
            return { stopped: [], alreadyShutdown: true }
          }
          throw new LifecycleError(
            'INVALID_STATE',
            `Simulator "${device.name}" (${device.udid}) is already Shutdown.`,
          )
        }

        if (device.state !== 'Booted' && device.state !== 'Booting') {
          throw new LifecycleError(
            'INVALID_STATE',
            `Cannot stop simulator "${device.name}" (${device.udid}) while in state "${device.state}".`,
          )
        }

        const res = await deps.execSimctl(buildShutdownArgs(device.udid), {
          timeoutMs: SHUTDOWN_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        })
        if (res.exitCode !== 0) {
          throwFromCommandResult(res)
        }

        const warnings: string[] = []
        const after = await fetchSnapshotBestEffort(signal)
        if (after.warning) warnings.push(after.warning)
        const updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? {
          ...device,
          state: 'Shutdown',
        }
        return {
          stopped: [updated],
          alreadyShutdown: false,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      })
    },

    async create(params, options) {
      assertSupportedHost()
      const signal = options?.signal
      const trimmedName = validateNameOrThrow(params.name, 'Simulator name')
      const trimmedDeviceType = params.deviceType.trim()
      if (!trimmedDeviceType) {
        throw new LifecycleError('INVALID_DEVICE_TYPE', 'Device type must be a non-empty string.')
      }

      const initialSnap = await fetchSnapshot(undefined, signal)
      const deviceType = resolveDeviceType(initialSnap.deviceTypes, trimmedDeviceType)
      if (!deviceType) {
        throw new LifecycleError('INVALID_DEVICE_TYPE', `Unknown simulator device type "${trimmedDeviceType}".`)
      }

      let runtime: SimulatorRuntime | undefined
      if (params.runtime?.trim()) {
        runtime = resolveRuntime(initialSnap.runtimes, params.runtime.trim(), deviceType)
        if (!runtime) {
          throw new LifecycleError('UNAVAILABLE_RUNTIME', `Unknown simulator runtime "${params.runtime.trim()}".`)
        }
        if (!runtime.isAvailable) {
          throw new LifecycleError(
            'UNAVAILABLE_RUNTIME',
            runtime.availabilityError
              ? `Runtime "${runtime.name}" is unavailable: ${runtime.availabilityError}`
              : `Runtime "${runtime.name}" is unavailable.`,
          )
        }
      } else {
        runtime = selectDefaultRuntime(initialSnap.runtimes, deviceType)
        if (!runtime) {
          const expectedPlatform = productFamilyToPlatform(deviceType.productFamily)
          const hasPlatformRuntime = initialSnap.runtimes.some(
            (rt) => rt.isAvailable && (!expectedPlatform || rt.platform === expectedPlatform),
          )
          if (hasPlatformRuntime) {
            throw new LifecycleError(
              'INCOMPATIBLE_PAIR',
              `No available runtime supports device type "${deviceType.name}" (${deviceType.identifier}).`,
            )
          }
          throw new LifecycleError(
            'UNAVAILABLE_RUNTIME',
            `No available runtime found for device type "${deviceType.name}".`,
          )
        }
      }

      if (!isDeviceTypeCompatibleWithRuntime(deviceType, runtime)) {
        throw new LifecycleError(
          'INCOMPATIBLE_PAIR',
          `Device type "${deviceType.name}" is not compatible with runtime "${runtime.name}".`,
        )
      }

      const lockKey = `create:${runtime.identifier}:${trimmedName.toLowerCase()}`
      return mutex.withLock(lockKey, async () => {
        const freshSnap = await fetchSnapshot(undefined, signal)
        if (!params.allowDuplicateName) {
          const duplicate = freshSnap.devices.find(
            (d) => d.name === trimmedName && d.runtimeIdentifier === runtime.identifier,
          )
          if (duplicate) {
            throw new LifecycleError(
              'DUPLICATE_SIMULATOR',
              `Simulator "${trimmedName}" already exists for runtime "${runtime.name}" (UDID: ${duplicate.udid}).`,
              { details: { existingUdid: duplicate.udid, runtime: runtime.identifier } },
            )
          }
        }

        const res = await deps.execSimctl(
          buildCreateArgs(trimmedName, deviceType.identifier, runtime.identifier),
          { timeoutMs: CREATE_TIMEOUT_MS, ...(signal ? { signal } : {}) },
        )
        if (res.exitCode !== 0) {
          throwFromCommandResult(res)
        }

        let udid: string
        try {
          udid = parseCreateUdid(res.stdout)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          throw new LifecycleError('COMMAND_FAILED', redactSecrets(msg))
        }

        const warnings: string[] = []
        const after = await fetchSnapshotBestEffort(signal)
        if (after.warning) warnings.push(after.warning)
        const createdDevice = after.snap?.devices.find((d) => d.udid.toUpperCase() === udid) ?? {
          udid,
          name: trimmedName,
          state: 'Shutdown',
          isAvailable: true,
          deviceTypeIdentifier: deviceType.identifier,
          runtimeIdentifier: runtime.identifier,
          runtimeName: runtime.name,
          platform: runtime.platform,
          dataPath: '',
          logPath: '',
        }

        return {
          device: createdDevice,
          udid: createdDevice.udid,
          name: createdDevice.name,
          deviceType: deviceType.identifier,
          runtime: runtime.identifier,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      })
    },

    async delete(params, options) {
      assertSupportedHost()
      const signal = options?.signal

      if (params.unavailable) {
        if (params.udid?.trim() || params.name?.trim() || params.runtime?.trim()) {
          throw new LifecycleError(
            'INVALID_IDENTIFIER',
            'Cannot combine unavailable=true with udid, name, or runtime.',
          )
        }
        return mutex.withLock('__bulk__', async () => {
          const freshSnap = await fetchSnapshot(undefined, signal)
          const candidateTargets = freshSnap.devices.filter((d) => !d.isAvailable)
          if (candidateTargets.length === 0) {
            return { deleted: [], wasBootedStopped: false }
          }

          const candidateKeys = candidateTargets.map((d) => udidLockKey(d.udid))
          const candidateSet = new Set(candidateKeys)

          return mutex.withLocks(candidateKeys, async () => {
            const verifiedSnap = await fetchSnapshot(undefined, signal)
            const targets = verifiedSnap.devices.filter(
              (d) => !d.isAvailable && candidateSet.has(udidLockKey(d.udid)),
            )
            if (targets.length === 0) {
              return { deleted: [], wasBootedStopped: false }
            }

            let wasBootedStopped = false
            const bootedTargets = targets.filter((d) => d.state === 'Booted' || d.state === 'Booting')
            if (bootedTargets.length > 0) {
              if (!params.force) {
                throw new LifecycleError(
                  'INVALID_STATE',
                  `Cannot delete booted unavailable simulator(s) without force=true.`,
                )
              }
              for (const dev of bootedTargets) {
                const stopRes = await deps.execSimctl(buildShutdownArgs(dev.udid), {
                  timeoutMs: SHUTDOWN_TIMEOUT_MS,
                  ...(signal ? { signal } : {}),
                })
                if (stopRes.exitCode === 0) {
                  wasBootedStopped = true
                } else {
                  const classified = classifySimctlError(stopRes)
                  if (classified.code !== 'INVALID_STATE') {
                    throwFromCommandResult(stopRes)
                  }
                }
              }
            }

            const delRes = await deps.execSimctl(buildDeleteArgs(targets.map((d) => d.udid)), {
              timeoutMs: DELETE_TIMEOUT_MS,
              ...(signal ? { signal } : {}),
            })
            if (delRes.exitCode !== 0) {
              throwFromCommandResult(delRes)
            }

            const warnings: string[] = []
            const unpinWarning = await unpinDeletedUdids(targets.map((d) => d.udid))
            if (unpinWarning) warnings.push(unpinWarning)

            return {
              deleted: targets.map((d) => ({
                udid: d.udid,
                name: d.name,
                runtime: d.runtimeName,
              })),
              wasBootedStopped,
              ...(warnings.length > 0 ? { warnings } : {}),
            }
          })
        })
      }

      const initialSnap = await fetchSnapshot(undefined, signal)
      const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)

      return mutex.withLock(udidLockKey(target.udid), async () => {
        const freshSnap = await fetchSnapshot(undefined, signal)
        const device = findByUdidOrThrow(freshSnap.devices, target.udid)

        if (device.state === 'Creating' || device.state === 'Shutting Down') {
          throw new LifecycleError(
            'INVALID_STATE',
            `Cannot delete simulator "${device.name}" (${device.udid}) while in state "${device.state}".`,
          )
        }

        let wasBootedStopped = false
        if (device.state === 'Booted' || device.state === 'Booting') {
          if (!params.force) {
            throw new LifecycleError(
              'INVALID_STATE',
              `Cannot delete simulator "${device.name}" (${device.udid}) while in state "${device.state}". Stop it first or pass force=true.`,
            )
          }
          const stopRes = await deps.execSimctl(buildShutdownArgs(device.udid), {
            timeoutMs: SHUTDOWN_TIMEOUT_MS,
            ...(signal ? { signal } : {}),
          })
          if (stopRes.exitCode === 0) {
            wasBootedStopped = true
          } else {
            const classified = classifySimctlError(stopRes)
            if (classified.code !== 'INVALID_STATE') {
              throwFromCommandResult(stopRes)
            }
          }
        }

        const delRes = await deps.execSimctl(buildDeleteArgs(device.udid), {
          timeoutMs: DELETE_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        })
        if (delRes.exitCode !== 0) {
          throwFromCommandResult(delRes)
        }

        const warnings: string[] = []
        const unpinWarning = await unpinDeletedUdids([device.udid])
        if (unpinWarning) warnings.push(unpinWarning)

        return {
          deleted: [
            {
              udid: device.udid,
              name: device.name,
              runtime: device.runtimeName,
            },
          ],
          wasBootedStopped,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      })
    },

    async manage(params, options) {
      assertSupportedHost()
      const signal = options?.signal

      switch (params.action) {
        case 'runtimes': {
          const snap = await fetchSnapshot('runtimes', signal)
          const runtimes = params.availableOnly
            ? snap.runtimes.filter((r) => r.isAvailable)
            : snap.runtimes
          return { action: 'runtimes', runtimes }
        }

        case 'devicetypes': {
          const snap = await fetchSnapshot('devicetypes', signal)
          return { action: 'devicetypes', deviceTypes: snap.deviceTypes }
        }

        case 'bootstatus': {
          const initialSnap = await fetchSnapshot(undefined, signal)
          const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)
          return mutex.withLock(udidLockKey(target.udid), async () => {
            const freshSnap = await fetchSnapshot(undefined, signal)
            const device = findByUdidOrThrow(freshSnap.devices, target.udid)
            if (device.state !== 'Booted' && device.state !== 'Booting') {
              throw new LifecycleError(
                'INVALID_STATE',
                `Cannot wait for bootstatus on simulator "${device.name}" (${device.udid}) while in state "${device.state}".`,
              )
            }
            await runBootstatus(device.udid, options?.onProgress, signal)
            const warnings: string[] = []
            const after = await fetchSnapshotBestEffort(signal)
            if (after.warning) warnings.push(after.warning)
            const updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? {
              ...device,
              state: 'Booted',
            }
            return {
              action: 'bootstatus',
              device: updated,
              ...(warnings.length > 0 ? { warnings } : {}),
            }
          })
        }

        case 'erase': {
          const initialSnap = await fetchSnapshot(undefined, signal)
          const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)
          return mutex.withLock(udidLockKey(target.udid), async () => {
            const freshSnap = await fetchSnapshot(undefined, signal)
            const device = findByUdidOrThrow(freshSnap.devices, target.udid)
            if (device.state !== 'Shutdown') {
              throw new LifecycleError(
                'INVALID_STATE',
                `Cannot erase simulator "${device.name}" (${device.udid}) while in state "${device.state}". Shut it down first.`,
              )
            }
            const res = await deps.execSimctl(buildEraseArgs(device.udid), {
              timeoutMs: ERASE_TIMEOUT_MS,
              ...(signal ? { signal } : {}),
            })
            if (res.exitCode !== 0) {
              throwFromCommandResult(res)
            }
            const warnings: string[] = []
            const after = await fetchSnapshotBestEffort(signal)
            if (after.warning) warnings.push(after.warning)
            const updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? device
            return {
              action: 'erase',
              device: updated,
              ...(warnings.length > 0 ? { warnings } : {}),
            }
          })
        }

        case 'rename': {
          const cleanNewName = validateNameOrThrow(params.newName ?? '', 'newName')
          const initialSnap = await fetchSnapshot(undefined, signal)
          const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)
          return mutex.withLock(udidLockKey(target.udid), async () => {
            const freshSnap = await fetchSnapshot(undefined, signal)
            const device = findByUdidOrThrow(freshSnap.devices, target.udid)
            const res = await deps.execSimctl(
              buildRenameArgs(device.udid, cleanNewName),
              signal ? { signal } : undefined,
            )
            if (res.exitCode !== 0) {
              throwFromCommandResult(res)
            }
            const warnings: string[] = []
            const after = await fetchSnapshotBestEffort(signal)
            if (after.warning) warnings.push(after.warning)
            const updated = after.snap?.devices.find((d) => d.udid === device.udid) ?? {
              ...device,
              name: cleanNewName,
            }
            return {
              action: 'rename',
              device: updated,
              ...(warnings.length > 0 ? { warnings } : {}),
            }
          })
        }

        case 'open_gui': {
          let resolvedDevice: SimulatorDevice | undefined
          if (params.udid?.trim() || params.name?.trim()) {
            const snap = await fetchSnapshot(undefined, signal)
            resolvedDevice = resolveTargetDevice(params, snap.devices, snap.runtimes)
            if (!resolvedDevice.isAvailable) {
              throw new LifecycleError(
                'UNAVAILABLE_RUNTIME',
                resolvedDevice.availabilityError
                  ? `Simulator "${resolvedDevice.name}" (${resolvedDevice.udid}) is unavailable: ${resolvedDevice.availabilityError}`
                  : `Simulator "${resolvedDevice.name}" (${resolvedDevice.udid}) is unavailable.`,
              )
            }
          }
          await openGuiOrThrow(resolvedDevice?.udid, signal)
          return {
            action: 'open_gui',
            ...(resolvedDevice ? { device: resolvedDevice } : {}),
          }
        }

        case 'screenshot': {
          const initialSnap = await fetchSnapshot(undefined, signal)
          const target = resolveTargetDevice(params, initialSnap.devices, initialSnap.runtimes)
          return mutex.withLock(udidLockKey(target.udid), async () => {
            const freshSnap = await fetchSnapshot(undefined, signal)
            const device = findByUdidOrThrow(freshSnap.devices, target.udid)
            if (device.state !== 'Booted') {
              throw new LifecycleError(
                'INVALID_STATE',
                `Cannot capture screenshot of simulator "${device.name}" (${device.udid}) while in state "${device.state}". Boot it first.`,
              )
            }
            if (!deps.readTempPngAndRemove) {
              throw new LifecycleError(
                'COMMAND_FAILED',
                'Screenshot helper readTempPngAndRemove is not configured.',
              )
            }
            const tmpPath =
              deps.createTempPngPath?.() ??
              join(tmpdir(), `ios-device-hub-shot-${process.pid}-${Date.now()}-${randomUUID()}.png`)

            let args: string[]
            try {
              args = buildScreenshotArgs(device.udid, tmpPath, { type: 'png' })
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              throw new LifecycleError('COMMAND_FAILED', redactSecrets(msg))
            }

            try {
              const res = await deps.execSimctl(args, {
                timeoutMs: SCREENSHOT_TIMEOUT_MS,
                ...(signal ? { signal } : {}),
              })
              if (res.exitCode !== 0) {
                throwFromCommandResult(res)
              }
              const pngBase64 = await deps.readTempPngAndRemove(tmpPath)
              return {
                action: 'screenshot',
                device,
                mimeType: 'image/png',
                pngBase64,
              }
            } catch (err) {
              await deps.readTempPngAndRemove(tmpPath).catch(() => undefined)
              if (err instanceof LifecycleError) throw err
              const msg = err instanceof Error ? err.message : String(err)
              throw new LifecycleError('COMMAND_FAILED', redactSecrets(msg))
            }
          })
        }
      }
    },
  }
}
