// Pure adaptive polling, visibility/focus recovery, and simulator filtering/grouping/compatibility helpers.
// Must remain DOM-free and erasableSyntaxOnly-compliant so Node 22.18+ tests can import it directly.
import type {
  CreateSimulatorInput,
  DeviceFilterState,
  DeviceGroup,
  ScreenshotPreviewState,
  SimulatorDevice,
  SimulatorDeviceType,
  SimulatorRuntime,
  UiPrefsUpdateInput,
} from '../types.ts'

export const TRANSITIONAL_SIM_STATES: ReadonlySet<string> = new Set([
  'Creating',
  'Booting',
  'Shutting Down',
])

export const POLL_TRANSITIONAL_FOCUSED_MS = 2_000
export const POLL_TRANSITIONAL_BLURRED_MS = 5_000
export const POLL_IDLE_FOCUSED_MS = 10_000
export const POLL_IDLE_BLURRED_MS = 30_000
export const FOCUS_COOLDOWN_MS = 2_000
export const BACKOFF_STEPS_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000]

export type SyncMode = 'paused' | 'hidden' | 'unsupported' | 'backoff' | 'live' | 'idle'

export type SyncIntervalContext = {
  autoRefresh: boolean
  hidden: boolean
  focused: boolean
  hostSupported: boolean
  devices: readonly Pick<SimulatorDevice, 'state'>[]
  pendingActions: number
  consecutiveErrors: number
}

export type PollIntervalResult = {
  mode: SyncMode
  intervalMs: number | null
}

export function hasTransitionalDevices(devices: readonly Pick<SimulatorDevice, 'state'>[]): boolean {
  return devices.some((d) => TRANSITIONAL_SIM_STATES.has(d.state))
}

export function computeBackoffMs(consecutiveErrors: number, baseMs: number): number {
  const safeBase = Number.isFinite(baseMs) ? Math.max(0, baseMs) : 0
  if (!Number.isFinite(consecutiveErrors) || consecutiveErrors <= 0) return safeBase
  const idx = Math.min(Math.floor(consecutiveErrors) - 1, BACKOFF_STEPS_MS.length - 1)
  const step = BACKOFF_STEPS_MS[Math.max(0, idx)] ?? BACKOFF_STEPS_MS[BACKOFF_STEPS_MS.length - 1] ?? 120_000
  return Math.max(safeBase, step)
}

export function computeNextPollInterval(ctx: SyncIntervalContext): PollIntervalResult {
  if (!ctx.autoRefresh) {
    return { mode: 'paused', intervalMs: null }
  }
  if (ctx.hidden) {
    return { mode: 'hidden', intervalMs: null }
  }
  if (!ctx.hostSupported) {
    return { mode: 'unsupported', intervalMs: null }
  }

  const isLive = ctx.pendingActions > 0 || hasTransitionalDevices(ctx.devices)
  const baseMs = isLive
    ? ctx.focused
      ? POLL_TRANSITIONAL_FOCUSED_MS
      : POLL_TRANSITIONAL_BLURRED_MS
    : ctx.focused
      ? POLL_IDLE_FOCUSED_MS
      : POLL_IDLE_BLURRED_MS

  if (ctx.consecutiveErrors > 0) {
    return {
      mode: 'backoff',
      intervalMs: computeBackoffMs(ctx.consecutiveErrors, baseMs),
    }
  }

  return {
    mode: isLive ? 'live' : 'idle',
    intervalMs: baseMs,
  }
}

export function computeRemainingMs(lastAttemptAt: number, intervalMs: number | null, nowMs: number): number | null {
  if (intervalMs === null) return null
  const safeInterval = Number.isFinite(intervalMs) ? Math.max(0, intervalMs) : 0
  if (!Number.isFinite(nowMs)) return safeInterval
  if (!Number.isFinite(lastAttemptAt) || nowMs < lastAttemptAt) return 0
  const elapsed = nowMs - lastAttemptAt
  return Math.max(0, safeInterval - elapsed)
}

export function shouldRevalidateOnFocus(params: {
  hidden: boolean
  autoRefresh: boolean
  hostSupported: boolean
  lastFocusSyncAt: number
  nowMs: number
  cooldownMs?: number
}): boolean {
  if (params.hidden || !params.autoRefresh || !params.hostSupported) return false
  if (!Number.isFinite(params.nowMs)) return false
  if (!Number.isFinite(params.lastFocusSyncAt) || params.nowMs < params.lastFocusSyncAt) return true
  const cooldown =
    params.cooldownMs !== undefined && Number.isFinite(params.cooldownMs)
      ? Math.max(0, params.cooldownMs)
      : FOCUS_COOLDOWN_MS
  return params.nowMs - params.lastFocusSyncAt >= cooldown
}

export type BackgroundTickSnapshot = {
  autoRefresh: boolean
  hidden: boolean
  focused: boolean
  hostSupported: boolean
  snapshotInFlight: boolean
  mutatingGlobal: boolean
  lastSnapshotAttemptAt: number
  consecutiveErrors: number
  devices: readonly Pick<SimulatorDevice, 'state'>[]
  pendingActions: number
}

export type BackgroundTickPlan = {
  mode: SyncMode
  intervalMs: number | null
  remainingMs: number | null
  runSnapshot: boolean
}

export function planBackgroundTick(snapshot: BackgroundTickSnapshot, nowMs: number): BackgroundTickPlan {
  const { mode, intervalMs } = computeNextPollInterval({
    autoRefresh: snapshot.autoRefresh,
    hidden: snapshot.hidden,
    focused: snapshot.focused,
    hostSupported: snapshot.hostSupported,
    devices: snapshot.devices,
    pendingActions: snapshot.pendingActions,
    consecutiveErrors: snapshot.consecutiveErrors,
  })
  const remainingMs = computeRemainingMs(snapshot.lastSnapshotAttemptAt, intervalMs, nowMs)
  const runSnapshot =
    !snapshot.hidden &&
    snapshot.autoRefresh &&
    snapshot.hostSupported &&
    !snapshot.snapshotInFlight &&
    !snapshot.mutatingGlobal &&
    remainingMs === 0

  return {
    mode,
    intervalMs,
    remainingMs,
    runSnapshot,
  }
}

export type FocusResumeSnapshot = {
  hidden: boolean
  autoRefresh: boolean
  hostSupported: boolean
  snapshotInFlight: boolean
  lastFocusSyncAt: number
}

export function planFocusResume(
  snapshot: FocusResumeSnapshot,
  nowMs: number,
  cooldownMs = FOCUS_COOLDOWN_MS,
): { shouldSync: boolean } {
  if (snapshot.snapshotInFlight) return { shouldSync: false }
  const shouldSync = shouldRevalidateOnFocus({
    hidden: snapshot.hidden,
    autoRefresh: snapshot.autoRefresh,
    hostSupported: snapshot.hostSupported,
    lastFocusSyncAt: snapshot.lastFocusSyncAt,
    nowMs,
    cooldownMs,
  })
  return { shouldSync }
}

// --- Pure filtering, grouping, sorting, pinning & preferences helpers ---

export function emptyFilterState(): DeviceFilterState {
  return {
    query: '',
    state: '',
    runtime: '',
    platform: '',
    availableOnly: false,
  }
}

export function hasActiveFilters(filter: DeviceFilterState): boolean {
  return Boolean(
    filter.query.trim() ||
      filter.state.trim() ||
      filter.runtime.trim() ||
      filter.platform.trim() ||
      filter.availableOnly,
  )
}

export function filterDevices(
  devices: readonly SimulatorDevice[],
  filter: DeviceFilterState,
): SimulatorDevice[] {
  const query = filter.query.trim().toLowerCase()
  const stateFilter = filter.state.trim()
  const runtimeFilter = filter.runtime.trim()
  const platformFilter = filter.platform.trim()

  return devices.filter((device) => {
    if (filter.availableOnly && !device.isAvailable) return false
    if (stateFilter && device.state !== stateFilter) return false
    if (
      runtimeFilter &&
      device.runtimeIdentifier !== runtimeFilter &&
      device.runtimeName !== runtimeFilter
    ) {
      return false
    }
    if (platformFilter && (device.platform ?? '') !== platformFilter) return false
    if (query) {
      const haystack = [
        device.name,
        device.udid,
        device.runtimeName,
        device.runtimeIdentifier,
        device.deviceTypeIdentifier,
        device.state,
        device.platform ?? '',
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

function stateSortRank(device: SimulatorDevice): number {
  if (!device.isAvailable) return 4
  if (device.state === 'Booted') return 0
  if (TRANSITIONAL_SIM_STATES.has(device.state)) return 1
  return 2
}

export function compareDevices(a: SimulatorDevice, b: SimulatorDevice): number {
  const rankDiff = stateSortRank(a) - stateSortRank(b)
  if (rankDiff !== 0) return rankDiff
  const nameDiff = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  if (nameDiff !== 0) return nameDiff
  const runtimeDiff = b.runtimeName.localeCompare(a.runtimeName, undefined, { numeric: true, sensitivity: 'base' })
  if (runtimeDiff !== 0) return runtimeDiff
  return a.udid.localeCompare(b.udid)
}

export function groupDevices(
  devices: readonly SimulatorDevice[],
  pinnedUdids: readonly string[],
): DeviceGroup[] {
  const pinnedOrder = new Map<string, number>()
  pinnedUdids.forEach((udid, index) => {
    if (!pinnedOrder.has(udid)) pinnedOrder.set(udid, index)
  })

  const pinned: SimulatorDevice[] = []
  const booted: SimulatorDevice[] = []
  const available: SimulatorDevice[] = []
  const unavailable: SimulatorDevice[] = []

  for (const device of devices) {
    if (pinnedOrder.has(device.udid)) {
      pinned.push(device)
      continue
    }
    if (!device.isAvailable) {
      unavailable.push(device)
      continue
    }
    if (device.state === 'Booted' || TRANSITIONAL_SIM_STATES.has(device.state)) {
      booted.push(device)
      continue
    }
    available.push(device)
  }

  pinned.sort((a, b) => (pinnedOrder.get(a.udid) ?? 0) - (pinnedOrder.get(b.udid) ?? 0))
  booted.sort(compareDevices)
  available.sort(compareDevices)
  unavailable.sort(compareDevices)

  const groups: DeviceGroup[] = []
  if (pinned.length > 0) groups.push({ key: 'pinned', label: 'Pinned', devices: pinned })
  if (booted.length > 0) groups.push({ key: 'booted', label: 'Active', devices: booted })
  if (available.length > 0) groups.push({ key: 'available', label: 'Available', devices: available })
  if (unavailable.length > 0) groups.push({ key: 'unavailable', label: 'Unavailable', devices: unavailable })
  return groups
}

export function togglePinnedUdid(pinnedUdids: readonly string[], udid: string): string[] {
  const trimmed = udid.trim()
  if (!trimmed) return [...pinnedUdids]
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const item of pinnedUdids) {
    const clean = item.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    deduped.push(clean)
  }
  if (seen.has(trimmed)) {
    return deduped.filter((item) => item !== trimmed)
  }
  return [...deduped, trimmed]
}

export function prunePinnedUdids(
  pinnedUdids: readonly string[],
  devices: readonly Pick<SimulatorDevice, 'udid'>[],
): string[] {
  const existing = new Set(devices.map((d) => d.udid))
  const seen = new Set<string>()
  const next: string[] = []
  for (const udid of pinnedUdids) {
    if (existing.has(udid) && !seen.has(udid)) {
      seen.add(udid)
      next.push(udid)
    }
  }
  return next
}

export function buildFilterPrefsPatch(filter: Pick<DeviceFilterState, 'state' | 'runtime' | 'query'>): NonNullable<UiPrefsUpdateInput['lastFilter']> {
  return {
    state: filter.state.trim(),
    runtime: filter.runtime.trim(),
    query: filter.query.trim(),
  }
}

// --- DeviceType & Runtime compatibility helpers (mirrors server/simctl.ts) ---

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

export function sortRuntimesNewestFirst(runtimes: readonly SimulatorRuntime[]): SimulatorRuntime[] {
  return [...runtimes].sort((a, b) => {
    if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1
    if (a.isInternal !== b.isInternal) return a.isInternal ? 1 : -1
    const platformRank = (p: string): number => {
      if (p === 'iOS') return 0
      if (p === 'watchOS') return 1
      if (p === 'tvOS') return 2
      if (p === 'visionOS') return 3
      return 4
    }
    const pDiff = platformRank(a.platform) - platformRank(b.platform)
    if (pDiff !== 0) return pDiff
    const verDiff = compareVersionTuples(parseVersionTuple(b.version), parseVersionTuple(a.version))
    if (verDiff !== 0) return verDiff
    return b.buildversion.localeCompare(a.buildversion)
  })
}

export function compatibleRuntimesForDeviceType(
  deviceType: SimulatorDeviceType | undefined,
  runtimes: readonly SimulatorRuntime[],
  availableOnly = true,
): SimulatorRuntime[] {
  const pool = availableOnly ? runtimes.filter((r) => r.isAvailable) : [...runtimes]
  if (!deviceType) return sortRuntimesNewestFirst(pool)
  return sortRuntimesNewestFirst(pool.filter((r) => isDeviceTypeCompatibleWithRuntime(deviceType, r)))
}

export function selectDefaultCompatibleRuntime(
  runtimes: readonly SimulatorRuntime[],
  deviceType: SimulatorDeviceType | undefined,
  preferredRuntimeId?: string,
): SimulatorRuntime | undefined {
  if (!deviceType) return undefined
  const compatible = compatibleRuntimesForDeviceType(deviceType, runtimes, true)
  if (compatible.length === 0) return undefined

  if (preferredRuntimeId) {
    const preferred = compatible.find(
      (r) => r.identifier === preferredRuntimeId || r.name === preferredRuntimeId,
    )
    if (preferred) return preferred
  }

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

    const verDiff = compareVersionTuples(parseVersionTuple(b.version), parseVersionTuple(a.version))
    if (verDiff !== 0) return verDiff

    return b.buildversion.localeCompare(a.buildversion)
  })
  return sorted[0]
}

export function resolveCreateDeviceTypeSelection(
  currentDeviceType: string,
  sortedDeviceTypes: readonly Pick<SimulatorDeviceType, 'identifier'>[],
): string {
  if (currentDeviceType && sortedDeviceTypes.some((d) => d.identifier === currentDeviceType)) {
    return currentDeviceType
  }
  return sortedDeviceTypes[0]?.identifier ?? ''
}

export function shouldApplySnapshotPrefs(
  startPrefsSeq: number | undefined,
  currentPrefsSeq: number,
): boolean {
  return startPrefsSeq === undefined || startPrefsSeq === currentPrefsSeq
}

export function sortDeviceTypes(
  deviceTypes: readonly SimulatorDeviceType[],
  runtimes?: readonly SimulatorRuntime[],
): SimulatorDeviceType[] {
  const familyOrder = (family: string): number => {
    const f = family.trim().toLowerCase()
    if (f === 'iphone') return 0
    if (f === 'ipad') return 1
    if (f === 'apple watch') return 2
    if (f === 'apple tv') return 3
    if (f === 'apple vision') return 4
    return 5
  }
  const hasRuntimes = Array.isArray(runtimes) && runtimes.some((r) => r.isAvailable)
  const compatCache = new Map<string, number>()
  const hasCompat = (dt: SimulatorDeviceType): number => {
    if (!hasRuntimes || !runtimes) return 0
    let cached = compatCache.get(dt.identifier)
    if (cached === undefined) {
      cached = compatibleRuntimesForDeviceType(dt, runtimes, true).length > 0 ? 0 : 1
      compatCache.set(dt.identifier, cached)
    }
    return cached
  }
  return [...deviceTypes].sort((a, b) => {
    const cDiff = hasCompat(a) - hasCompat(b)
    if (cDiff !== 0) return cDiff
    const fDiff = familyOrder(a.productFamily) - familyOrder(b.productFamily)
    if (fDiff !== 0) return fDiff
    const minVerDiff = (b.minRuntimeVersion ?? 0) - (a.minRuntimeVersion ?? 0)
    if (minVerDiff !== 0) return minVerDiff
    return b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' })
  })
}

export function validateCreateInput(input: {
  name: string
  deviceType: string
}): { valid: true; normalized: CreateSimulatorInput } | { valid: false; field: 'name' | 'deviceType'; message: string } {
  const name = input.name.trim()
  if (!name) {
    return { valid: false, field: 'name', message: 'Enter a simulator name (for example, iPhone 16 Test).' }
  }
  const deviceType = input.deviceType.trim()
  if (!deviceType) {
    return { valid: false, field: 'deviceType', message: 'Select a device type.' }
  }
  return {
    valid: true,
    normalized: {
      name,
      deviceType,
    },
  }
}

export function shouldClearScreenshot(
  preview: Pick<ScreenshotPreviewState, 'udid'> | null,
  devices: readonly Pick<SimulatorDevice, 'udid' | 'state'>[],
): boolean {
  if (!preview) return false
  const device = devices.find((d) => d.udid === preview.udid)
  if (!device) return true
  return device.state !== 'Booted'
}

export function formatShortUdid(udid: string): string {
  if (udid.length <= 13) return udid
  return `${udid.slice(0, 8)}…${udid.slice(-4)}`
}

export function formatDeviceTypeLabel(
  deviceTypeIdentifier: string,
  deviceTypes: readonly Pick<SimulatorDeviceType, 'identifier' | 'name'>[],
): string {
  const match = deviceTypes.find((dt) => dt.identifier === deviceTypeIdentifier)
  if (match) return match.name
  const prefix = 'com.apple.CoreSimulator.SimDeviceType.'
  if (deviceTypeIdentifier.startsWith(prefix)) {
    return deviceTypeIdentifier.slice(prefix.length).replace(/-/g, ' ')
  }
  return deviceTypeIdentifier
}
