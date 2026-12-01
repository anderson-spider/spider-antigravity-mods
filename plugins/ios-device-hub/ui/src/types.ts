// Frontend data contracts mirroring plugins/ios-device-hub/server/{simctl,store,lifecycle,inputs}.ts.
// Must remain DOM-free and Node-free so both Vite UI and Node 22.18+ tests can import it directly.

export type SimState = 'Creating' | 'Booting' | 'Booted' | 'Shutting Down' | 'Shutdown'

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

export interface ListCounts {
  total: number
  booted: number
  shutdown: number
  unavailable: number
}

export interface SimulatorFilterPrefs {
  state?: string
  runtime?: string
  query?: string
}

export interface HubPreferences {
  version: 1
  pinnedUdids: string[]
  defaultRuntime?: string
  lastFilter: SimulatorFilterPrefs
}

export interface HubSnapshotOutput {
  devices: SimulatorDevice[]
  runtimes: SimulatorRuntime[]
  deviceTypes: SimulatorDeviceType[]
  counts: ListCounts
  prefs: HubPreferences
  hostSupported: boolean
  hostSupportReason?: string
  initialFilter?: {
    query?: string
    state?: string
    runtime?: string
  }
}

export interface UiPrefsUpdateInput {
  pinnedUdids?: string[]
  pinUdid?: string
  unpinUdid?: string
  defaultRuntime?: string | null
  lastFilter?: {
    state?: string | null
    runtime?: string | null
    query?: string | null
  } | null
}

export interface UiPrefsUpdateOutput {
  prefs: HubPreferences
}

export interface UiScreenshotOutput {
  udid: string
  mimeType: 'image/png'
  pngBase64: string
  device?: SimulatorDevice
}

export interface StartSimulatorInput {
  udid?: string
  name?: string
  runtime?: string
  waitForBoot?: boolean
  openGui?: boolean
  arch?: string
  ignoreIfBooted?: boolean
}

export interface StartSimulatorResult {
  device: SimulatorDevice
  alreadyBooted: boolean
  bootWaited: boolean
  guiOpened: boolean
}

export interface StopSimulatorInput {
  udid?: string
  name?: string
  runtime?: string
  all?: boolean
  ignoreIfShutdown?: boolean
}

export interface StopSimulatorResult {
  stopped: SimulatorDevice[]
  alreadyShutdown: boolean
}

export interface CreateSimulatorInput {
  name: string
  deviceType: string
  runtime?: string
  allowDuplicateName?: boolean
}

export interface CreateSimulatorResult {
  device: SimulatorDevice
  udid: string
  name: string
  deviceType: string
  runtime: string
}

export interface DeleteSimulatorInput {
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

export interface DeleteSimulatorResult {
  deleted: DeletedDeviceRef[]
  wasBootedStopped: boolean
}

export type ManageAction =
  | 'runtimes'
  | 'devicetypes'
  | 'bootstatus'
  | 'erase'
  | 'rename'
  | 'open_gui'
  | 'screenshot'

export interface ManageSimulatorInput {
  action: ManageAction
  udid?: string
  name?: string
  runtime?: string
  newName?: string
  availableOnly?: boolean
}

export type ManageSimulatorResult =
  | { action: 'runtimes'; runtimes: SimulatorRuntime[] }
  | { action: 'devicetypes'; deviceTypes: SimulatorDeviceType[] }
  | { action: 'bootstatus'; device: SimulatorDevice }
  | { action: 'erase'; device: SimulatorDevice }
  | { action: 'rename'; device: SimulatorDevice }
  | { action: 'open_gui'; device?: SimulatorDevice }
  | { action: 'screenshot'; device: SimulatorDevice; mimeType: 'image/png'; pngBase64: string }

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

export interface ToolErrorPayload {
  code: LifecycleErrorCode | (string & {})
  message: string
  candidates?: AmbiguousCandidate[]
  details?: Record<string, unknown>
}

export interface DeviceFilterState {
  query: string
  state: string
  runtime: string
  platform: string
  availableOnly: boolean
}

export type DeviceGroupKey = 'pinned' | 'booted' | 'available' | 'unavailable'

export interface DeviceGroup {
  key: DeviceGroupKey
  label: string
  devices: SimulatorDevice[]
}

export interface ScreenshotPreviewState {
  udid: string
  name: string
  runtimeName: string
  mimeType: 'image/png'
  pngBase64: string
  capturedAt: string
}

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastMessage {
  id: number
  tone: ToastTone
  text: string
}
