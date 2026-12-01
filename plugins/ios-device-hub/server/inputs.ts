import type {
  CreateResult,
  DeleteResult,
  ListCounts,
  ListResult,
  ManageAction,
  ManageResult,
  StartResult,
  StopResult,
} from './lifecycle.ts'
import type { SimState, SimulatorDevice, SimulatorDeviceType, SimulatorRuntime } from './simctl.ts'
import type { HubPreferences } from './store.ts'

export type ToolInputs = {
  ios_simulator_list: {
    state?: SimState
    runtime?: string
    platform?: string
    availableOnly?: boolean
    query?: string
    includeRuntimes?: boolean
    includeDeviceTypes?: boolean
  }
  ios_simulator_start: {
    udid?: string
    name?: string
    runtime?: string
    waitForBoot?: boolean
    openGui?: boolean
    arch?: string
    ignoreIfBooted?: boolean
  }
  ios_simulator_stop: {
    udid?: string
    name?: string
    runtime?: string
    all?: boolean
    ignoreIfShutdown?: boolean
  }
  ios_simulator_create: {
    name: string
    deviceType: string
    runtime?: string
    allowDuplicateName?: boolean
  }
  ios_simulator_delete: {
    udid?: string
    name?: string
    runtime?: string
    unavailable?: boolean
    force?: boolean
  }
  ios_simulator_manage: {
    action: ManageAction
    udid?: string
    name?: string
    runtime?: string
    newName?: string
    availableOnly?: boolean
  }
  ios_device_hub: {
    query?: string
    state?: string
    runtime?: string
  }
  ios_ui_snapshot: {
    query?: string
    state?: string
    runtime?: string
  }
  ios_ui_prefs_update: {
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
  ios_ui_screenshot: {
    udid: string
  }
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

export interface UiPrefsUpdateOutput {
  prefs: HubPreferences
}

export interface UiScreenshotOutput {
  udid: string
  mimeType: 'image/png'
  pngBase64: string
  device?: SimulatorDevice
}

export type ToolOutputs = {
  ios_simulator_list: ListResult
  ios_simulator_start: StartResult
  ios_simulator_stop: StopResult
  ios_simulator_create: CreateResult
  ios_simulator_delete: DeleteResult
  ios_simulator_manage: ManageResult
  ios_device_hub: HubSnapshotOutput
  ios_ui_snapshot: HubSnapshotOutput
  ios_ui_prefs_update: UiPrefsUpdateOutput
  ios_ui_screenshot: UiScreenshotOutput
}
