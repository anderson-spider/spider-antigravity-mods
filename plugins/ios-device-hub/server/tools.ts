import type { ToolInputs } from './inputs.ts'
import {
  createLifecycleService,
  LifecycleError,
  type LifecycleService,
  type ManageAction,
} from './lifecycle.ts'
import type { CallContext, ToolAnnotations, ToolReply } from './mcp.ts'
import { createNodeSimctlDeps } from './node.ts'
import { redactSecrets } from './redact.ts'
import { allOf, type SchemaFor } from './schema.ts'
import type { SimState, SimctlDeps, SimulatorDevice, SimulatorDeviceType, SimulatorRuntime } from './simctl.ts'
import { createStore, type HubPrefsPatch, type PrefsStore, type SimulatorFilterPrefs } from './store.ts'

type Inputs = ToolInputs

export const HUB_URI = 'ui://ios-device-hub/app.html'
export const HUB_MIME = 'text/html;profile=mcp-app'

const MAX_TEXT_LINES = 50
const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const START_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}
const IDEMPOTENT_WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
}

const APP_ONLY_META = { ui: { visibility: ['app'] } } as const
const HUB_META = {
  ui: { resourceUri: HUB_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'iOS Device Hub' },
      { type: 'global', title: 'iOS Device Hub' },
    ],
  },
} as const

export interface ToolSpec {
  name: keyof ToolInputs
  title?: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required: readonly string[] }
  annotations?: ToolAnnotations
  _meta?: Record<string, unknown>
}

const SIM_STATE_VALUES = allOf<SimState>()(
  'Creating',
  'Booting',
  'Booted',
  'Shutting Down',
  'Shutdown',
)

const SIM_STATE_SET = new Set<string>(SIM_STATE_VALUES)

const MANAGE_ACTIONS = allOf<ManageAction>()(
  'runtimes',
  'devicetypes',
  'bootstatus',
  'erase',
  'rename',
  'open_gui',
  'screenshot',
)

const MANAGE_ACTION_SET = new Set<string>(MANAGE_ACTIONS)

export const SPECS: readonly ToolSpec[] = [
  {
    name: 'ios_simulator_list',
    title: 'List iOS Simulators',
    description:
      'List Apple iOS Simulators on macOS with optional filtering by state, runtime, platform, availability, or search query, plus optional installed runtimes and device types.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        state: {
          type: 'string',
          enum: SIM_STATE_VALUES,
          description: 'Filter simulators by state (Booted, Shutdown, Booting, Shutting Down, Creating).',
        },
        runtime: {
          type: 'string',
          description: 'Filter by runtime identifier, name, or version (e.g. "iOS 26.5" or "26.5").',
        },
        platform: {
          type: 'string',
          description: 'Filter by platform (e.g. "iOS", "watchOS", "tvOS", "visionOS").',
        },
        availableOnly: {
          type: 'boolean',
          description: 'Return only available simulators when true.',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive substring match against UDID, name, runtime, device type, or state.',
        },
        includeRuntimes: {
          type: 'boolean',
          description: 'Include installed simulator runtimes in the response.',
        },
        includeDeviceTypes: {
          type: 'boolean',
          description: 'Include available simulator device types in the response.',
        },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_simulator_list']>,
  },
  {
    name: 'ios_simulator_start',
    title: 'Start iOS Simulator',
    description:
      'Boot an iOS Simulator by UDID or unambiguous name (optionally disambiguated by runtime). Optionally waits for boot readiness with progress updates or opens Simulator.app.',
    annotations: START_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        udid: {
          type: 'string',
          description: 'Simulator UDID. Takes precedence over name when provided.',
        },
        name: {
          type: 'string',
          description: 'Simulator name (must resolve unambiguously unless runtime is also given).',
        },
        runtime: {
          type: 'string',
          description: 'Optional runtime name, identifier, or version to disambiguate a name.',
        },
        waitForBoot: {
          type: 'boolean',
          description: 'Wait for xcrun simctl bootstatus readiness while emitting progress notifications.',
        },
        openGui: {
          type: 'boolean',
          description: 'Open or focus Simulator.app for this simulator.',
        },
        arch: {
          type: 'string',
          description: 'Optional CPU architecture passed to simctl boot --arch=<arch>.',
        },
        ignoreIfBooted: {
          type: 'boolean',
          description: 'Succeed idempotently if the simulator is already Booted (or Booting).',
        },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_simulator_start']>,
  },
  {
    name: 'ios_simulator_stop',
    title: 'Stop iOS Simulator',
    description:
      'Shut down a running iOS Simulator by UDID or unambiguous name, or shut down all running simulators with all=true.',
    annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        udid: {
          type: 'string',
          description: 'Simulator UDID to shut down.',
        },
        name: {
          type: 'string',
          description: 'Simulator name to shut down (must be unambiguous unless runtime is given).',
        },
        runtime: {
          type: 'string',
          description: 'Optional runtime filter for disambiguating name or scoping all=true.',
        },
        all: {
          type: 'boolean',
          description: 'Shut down all Booted/Booting simulators (scoped by runtime if specified).',
        },
        ignoreIfShutdown: {
          type: 'boolean',
          description: 'Succeed idempotently if the simulator is already Shutdown (default true for all=true).',
        },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_simulator_stop']>,
  },
  {
    name: 'ios_simulator_create',
    title: 'Create iOS Simulator',
    description:
      'Create a new iOS Simulator from a device type and optional runtime (defaults to newest compatible available runtime), validating compatibility and duplicate names.',
    annotations: START_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Display name for the new simulator (non-empty).',
        },
        deviceType: {
          type: 'string',
          description: 'Device type name or identifier (e.g. "iPhone 17" or "com.apple.CoreSimulator.SimDeviceType.iPhone-17").',
        },
        runtime: {
          type: 'string',
          description: 'Optional runtime name, identifier, or version. Defaults to newest compatible available runtime.',
        },
        allowDuplicateName: {
          type: 'boolean',
          description: 'Allow creating a simulator whose name already exists on the target runtime.',
        },
      },
      required: ['name', 'deviceType'],
    } satisfies SchemaFor<Inputs['ios_simulator_create']>,
  },
  {
    name: 'ios_simulator_delete',
    title: 'Delete iOS Simulator',
    description:
      'Delete an iOS Simulator by UDID or unambiguous name, or prune unavailable simulators with unavailable=true. Refuses Booted simulators unless force=true.',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        udid: {
          type: 'string',
          description: 'Simulator UDID to delete.',
        },
        name: {
          type: 'string',
          description: 'Simulator name to delete (must be unambiguous unless runtime is given).',
        },
        runtime: {
          type: 'string',
          description: 'Optional runtime filter to disambiguate name.',
        },
        unavailable: {
          type: 'boolean',
          description: 'Delete all unavailable simulators.',
        },
        force: {
          type: 'boolean',
          description: 'Shut down Booted/Booting target simulators before deleting.',
        },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_simulator_delete']>,
  },
  {
    name: 'ios_simulator_manage',
    title: 'Manage iOS Simulators',
    description:
      'Perform discovery and maintenance actions on iOS Simulators: list runtimes, list device types, wait for bootstatus, erase (Shutdown required), rename, open Simulator.app GUI, or capture a PNG screenshot (Booted required).',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: MANAGE_ACTIONS,
          description: 'Management action to perform.',
        },
        udid: {
          type: 'string',
          description: 'Target simulator UDID (for bootstatus, erase, rename, open_gui, screenshot).',
        },
        name: {
          type: 'string',
          description: 'Target simulator name (for bootstatus, erase, rename, open_gui, screenshot).',
        },
        runtime: {
          type: 'string',
          description: 'Optional runtime filter to disambiguate target simulator name.',
        },
        newName: {
          type: 'string',
          description: 'New simulator name (required when action="rename").',
        },
        availableOnly: {
          type: 'boolean',
          description: 'Return only available runtimes when action="runtimes".',
        },
      },
      required: ['action'],
    } satisfies SchemaFor<Inputs['ios_simulator_manage']>,
  },
  {
    name: 'ios_device_hub',
    title: 'iOS Device Hub',
    description:
      'Open the interactive iOS Device Hub MCP App (side pane or global sidebar) and return a full simulator snapshot, runtimes, device types, counts, and saved preferences.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional initial search query filter.',
        },
        state: {
          type: 'string',
          description: 'Optional initial simulator state filter.',
        },
        runtime: {
          type: 'string',
          description: 'Optional initial runtime filter.',
        },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_device_hub']>,
    _meta: HUB_META,
  },
  // App-only UI tools (hidden from the model)
  {
    name: 'ios_ui_snapshot',
    description:
      'App-only: fetch full simulator snapshot, runtimes, device types, counts, saved preferences, and macOS/Xcode host support status.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        state: { type: 'string' },
        runtime: { type: 'string' },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_ui_snapshot']>,
    _meta: APP_ONLY_META,
  },
  {
    name: 'ios_ui_prefs_update',
    description:
      'App-only: persist pinned simulator UDIDs, default runtime, and last UI filter into plugin storage.',
    annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        pinnedUdids: {
          type: 'array',
          items: { type: 'string' },
        },
        pinUdid: { type: 'string' },
        unpinUdid: { type: 'string' },
        defaultRuntime: { type: ['string', 'null'] },
        lastFilter: {
          type: ['object', 'null'],
          properties: {
            state: { type: ['string', 'null'] },
            runtime: { type: ['string', 'null'] },
            query: { type: ['string', 'null'] },
          },
          required: [],
        },
      },
      required: [],
    } satisfies SchemaFor<Inputs['ios_ui_prefs_update']>,
    _meta: APP_ONLY_META,
  },
  {
    name: 'ios_ui_screenshot',
    description: 'App-only: capture a PNG screenshot (base64) of a Booted simulator by UDID.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        udid: { type: 'string' },
      },
      required: ['udid'],
    } satisfies SchemaFor<Inputs['ios_ui_screenshot']>,
    _meta: APP_ONLY_META,
  },
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new LifecycleError('INVALID_IDENTIFIER', `${field} must be a string.`)
  }
  return value
}

function asOptionalSimState(value: unknown, field: string): SimState | undefined {
  const str = asOptionalString(value, field)
  if (str === undefined) return undefined
  if (!SIM_STATE_SET.has(str)) {
    throw new LifecycleError(
      'INVALID_IDENTIFIER',
      `${field} must be one of: ${SIM_STATE_VALUES.join(', ')}.`,
    )
  }
  return str as SimState
}

function asRequiredNonEmptyString(value: unknown, field: string, code: 'INVALID_IDENTIFIER' | 'INVALID_DEVICE_TYPE' = 'INVALID_IDENTIFIER'): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new LifecycleError(code, `${field} must be a non-empty string.`)
  }
  return value
}

function asOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new LifecycleError('INVALID_IDENTIFIER', `${field} must be a boolean.`)
  }
  return value
}

function asOptionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new LifecycleError('INVALID_IDENTIFIER', `${field} must be an array of strings.`)
  }
  return [...value]
}

function redactUnknown(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value)
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item))
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value)) {
      out[key] = redactUnknown(val)
    }
    return out
  }
  return value
}

function formatToolError(err: unknown): ToolReply {
  if (err instanceof LifecycleError) {
    const safeMessage = redactSecrets(err.message)
    const lines = [`[${err.code}] ${safeMessage}`]
    if (err.candidates && err.candidates.length > 0) {
      lines.push('Candidates:')
      for (const candidate of err.candidates) {
        lines.push(
          `- ${redactSecrets(candidate.name)} (${candidate.udid}) — ${redactSecrets(candidate.runtime)} [${redactSecrets(candidate.state)}]`,
        )
      }
    }
    const structuredError: Record<string, unknown> = {
      code: err.code,
      message: safeMessage,
      ...(err.candidates ? { candidates: redactUnknown(err.candidates) } : {}),
      ...(err.details ? { details: redactUnknown(err.details) } : {}),
    }
    return {
      text: lines.join('\n'),
      structuredContent: { error: structuredError },
      isError: true,
    }
  }

  const rawMsg = err instanceof Error ? err.message : String(err)
  const safeMessage = redactSecrets(rawMsg)
  return {
    text: `[COMMAND_FAILED] ${safeMessage}`,
    structuredContent: {
      error: {
        code: 'COMMAND_FAILED',
        message: safeMessage,
      },
    },
    isError: true,
  }
}

function formatCompactSummary(header: string, lines: readonly string[]): string {
  if (lines.length === 0) return redactSecrets(header)
  const visible = lines.slice(0, MAX_TEXT_LINES)
  const extra = lines.length - visible.length
  const parts = [header, ...visible]
  if (extra > 0) {
    parts.push(`... and ${extra} more`)
  }
  return redactSecrets(parts.join('\n'))
}

function formatDeviceLines(devices: readonly SimulatorDevice[]): string[] {
  return devices.map(
    (d) =>
      `- ${d.name} (${d.udid}) [${d.state}, ${d.runtimeName}${d.isAvailable ? '' : ', unavailable'}]`,
  )
}

function formatRuntimeLines(runtimes: readonly SimulatorRuntime[]): string[] {
  return runtimes.map(
    (r) => `- ${r.name} (${r.identifier}) [${r.isAvailable ? 'available' : 'unavailable'}]`,
  )
}

function formatDeviceTypeLines(deviceTypes: readonly SimulatorDeviceType[]): string[] {
  return deviceTypes.map((dt) => `- ${dt.name} (${dt.identifier}) [${dt.productFamily}]`)
}

function appendWarningsText(base: string, warnings?: readonly string[]): string {
  if (!warnings || warnings.length === 0) return redactSecrets(base)
  return redactSecrets(`${base}\nWarnings: ${warnings.join(' | ')}`)
}

export interface ToolDispatcher {
  call(name: string, input: Record<string, unknown>, context: CallContext): Promise<ToolReply>
}

export interface ToolDispatcherOptions {
  deps?: SimctlDeps
  lifecycle?: LifecycleService
  store?: PrefsStore
}

export function createToolDispatcher(options: ToolDispatcherOptions = {}): ToolDispatcher {
  const deps = options.deps ?? createNodeSimctlDeps()
  const store = options.store ?? createStore()
  const lifecycle = options.lifecycle ?? createLifecycleService(deps, store)

  async function buildHubSnapshot(
    input: Record<string, unknown>,
    context: CallContext,
    includeInitialFilter: boolean,
  ): Promise<ToolReply> {
    const query = asOptionalString(input.query, 'query')
    const rawState = asOptionalString(input.state, 'state')
    const state =
      rawState === undefined || rawState.trim() === ''
        ? undefined
        : asOptionalSimState(rawState, 'state')
    const runtime = asOptionalString(input.runtime, 'runtime')

    const prefs = await store.load()

    const unsupportedReply = (rawReason?: string): ToolReply => {
      const reason = redactSecrets(
        rawReason?.trim() || 'iOS Simulator requires macOS (darwin) with Xcode and xcrun simctl.',
      )
      return {
        text: `iOS Simulator host unsupported: ${reason}`,
        structuredContent: {
          devices: [],
          runtimes: [],
          deviceTypes: [],
          counts: { total: 0, booted: 0, shutdown: 0, unavailable: 0 },
          prefs,
          hostSupported: false,
          hostSupportReason: reason,
        },
      }
    }

    if (deps.platform !== 'darwin') {
      return unsupportedReply('iOS Simulator requires macOS (darwin).')
    }

    try {
      const snap = await lifecycle.list(
        {
          query,
          state,
          runtime,
          includeRuntimes: true,
          includeDeviceTypes: true,
        },
        { signal: context.signal },
      )
      const initialFilter =
        includeInitialFilter && (query?.trim() || state || runtime?.trim())
          ? {
              ...(query?.trim() ? { query: query.trim() } : {}),
              ...(state ? { state } : {}),
              ...(runtime?.trim() ? { runtime: runtime.trim() } : {}),
            }
          : undefined
      return {
        text: formatCompactSummary(
          `iOS Device Hub: ${snap.counts.total} simulator(s) (${snap.counts.booted} booted, ${snap.counts.shutdown} shutdown, ${snap.counts.unavailable} unavailable).`,
          formatDeviceLines(snap.devices),
        ),
        structuredContent: {
          devices: snap.devices,
          runtimes: snap.runtimes ?? [],
          deviceTypes: snap.deviceTypes ?? [],
          counts: snap.counts,
          prefs,
          hostSupported: true,
          ...(initialFilter ? { initialFilter } : {}),
        },
      }
    } catch (err) {
      if (err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM') {
        return unsupportedReply(err.message)
      }
      throw err
    }
  }

  return {
    async call(name, input, context) {
      try {
        switch (name as keyof ToolInputs) {
          case 'ios_simulator_list': {
            const result = await lifecycle.list(
              {
                state: asOptionalSimState(input.state, 'state'),
                runtime: asOptionalString(input.runtime, 'runtime'),
                platform: asOptionalString(input.platform, 'platform'),
                availableOnly: asOptionalBoolean(input.availableOnly, 'availableOnly'),
                query: asOptionalString(input.query, 'query'),
                includeRuntimes: asOptionalBoolean(input.includeRuntimes, 'includeRuntimes'),
                includeDeviceTypes: asOptionalBoolean(input.includeDeviceTypes, 'includeDeviceTypes'),
              },
              { signal: context.signal },
            )
            return {
              text: formatCompactSummary(
                `Found ${result.counts.total} simulator(s) (${result.counts.booted} booted, ${result.counts.shutdown} shutdown, ${result.counts.unavailable} unavailable).`,
                formatDeviceLines(result.devices),
              ),
              structuredContent: result as unknown as Record<string, unknown>,
            }
          }

          case 'ios_simulator_start': {
            const result = await lifecycle.start(
              {
                udid: asOptionalString(input.udid, 'udid'),
                name: asOptionalString(input.name, 'name'),
                runtime: asOptionalString(input.runtime, 'runtime'),
                waitForBoot: asOptionalBoolean(input.waitForBoot, 'waitForBoot'),
                openGui: asOptionalBoolean(input.openGui, 'openGui'),
                arch: asOptionalString(input.arch, 'arch'),
                ignoreIfBooted: asOptionalBoolean(input.ignoreIfBooted, 'ignoreIfBooted'),
              },
              { onProgress: context.progress, signal: context.signal },
            )
            const statusText = result.alreadyBooted
              ? `Simulator "${result.device.name}" (${result.device.udid}) was already ${result.device.state}.`
              : `Started simulator "${result.device.name}" (${result.device.udid}) — state: ${result.device.state}.`
            return {
              text: appendWarningsText(statusText, result.warnings),
              structuredContent: result as unknown as Record<string, unknown>,
            }
          }

          case 'ios_simulator_stop': {
            const result = await lifecycle.stop(
              {
                udid: asOptionalString(input.udid, 'udid'),
                name: asOptionalString(input.name, 'name'),
                runtime: asOptionalString(input.runtime, 'runtime'),
                all: asOptionalBoolean(input.all, 'all'),
                ignoreIfShutdown: asOptionalBoolean(input.ignoreIfShutdown, 'ignoreIfShutdown'),
              },
              { signal: context.signal },
            )
            const summary = result.alreadyShutdown
              ? 'No running simulators needed to be stopped.'
              : `Stopped ${result.stopped.length} simulator(s): ${result.stopped.map((d) => `${d.name} (${d.udid})`).join(', ')}.`
            return {
              text: appendWarningsText(summary, result.warnings),
              structuredContent: result as unknown as Record<string, unknown>,
            }
          }

          case 'ios_simulator_create': {
            const result = await lifecycle.create(
              {
                name: asRequiredNonEmptyString(input.name, 'name', 'INVALID_IDENTIFIER'),
                deviceType: asRequiredNonEmptyString(input.deviceType, 'deviceType', 'INVALID_DEVICE_TYPE'),
                runtime: asOptionalString(input.runtime, 'runtime'),
                allowDuplicateName: asOptionalBoolean(input.allowDuplicateName, 'allowDuplicateName'),
              },
              { signal: context.signal },
            )
            return {
              text: appendWarningsText(
                `Created simulator "${result.name}" (${result.udid}) with device type ${result.deviceType} and runtime ${result.runtime}.`,
                result.warnings,
              ),
              structuredContent: result as unknown as Record<string, unknown>,
            }
          }

          case 'ios_simulator_delete': {
            const result = await lifecycle.delete(
              {
                udid: asOptionalString(input.udid, 'udid'),
                name: asOptionalString(input.name, 'name'),
                runtime: asOptionalString(input.runtime, 'runtime'),
                unavailable: asOptionalBoolean(input.unavailable, 'unavailable'),
                force: asOptionalBoolean(input.force, 'force'),
              },
              { signal: context.signal },
            )
            const summary =
              result.deleted.length === 0
                ? 'No matching simulators were deleted.'
                : `Deleted ${result.deleted.length} simulator(s): ${result.deleted.map((d) => d.udid).join(', ')}.`
            return {
              text: appendWarningsText(summary, result.warnings),
              structuredContent: result as unknown as Record<string, unknown>,
            }
          }

          case 'ios_simulator_manage': {
            const rawAction = input.action
            if (typeof rawAction !== 'string' || !MANAGE_ACTION_SET.has(rawAction)) {
              throw new LifecycleError(
                'INVALID_IDENTIFIER',
                `action must be one of: ${MANAGE_ACTIONS.join(', ')}.`,
              )
            }
            const result = await lifecycle.manage(
              {
                action: rawAction as ManageAction,
                udid: asOptionalString(input.udid, 'udid'),
                name: asOptionalString(input.name, 'name'),
                runtime: asOptionalString(input.runtime, 'runtime'),
                newName: asOptionalString(input.newName, 'newName'),
                availableOnly: asOptionalBoolean(input.availableOnly, 'availableOnly'),
              },
              { onProgress: context.progress, signal: context.signal },
            )
            switch (result.action) {
              case 'runtimes':
                return {
                  text: formatCompactSummary(
                    `Found ${result.runtimes.length} simulator runtime(s).`,
                    formatRuntimeLines(result.runtimes),
                  ),
                  structuredContent: result as unknown as Record<string, unknown>,
                }
              case 'devicetypes':
                return {
                  text: formatCompactSummary(
                    `Found ${result.deviceTypes.length} simulator device type(s).`,
                    formatDeviceTypeLines(result.deviceTypes),
                  ),
                  structuredContent: result as unknown as Record<string, unknown>,
                }
              case 'bootstatus':
                return {
                  text: appendWarningsText(
                    `Simulator "${result.device.name}" (${result.device.udid}) is ready (${result.device.state}).`,
                    result.warnings,
                  ),
                  structuredContent: result as unknown as Record<string, unknown>,
                }
              case 'erase':
                return {
                  text: appendWarningsText(
                    `Erased simulator "${result.device.name}" (${result.device.udid}).`,
                    result.warnings,
                  ),
                  structuredContent: result as unknown as Record<string, unknown>,
                }
              case 'rename':
                return {
                  text: appendWarningsText(
                    `Renamed simulator (${result.device.udid}) to "${result.device.name}".`,
                    result.warnings,
                  ),
                  structuredContent: result as unknown as Record<string, unknown>,
                }
              case 'open_gui':
                return {
                  text: redactSecrets(
                    result.device
                      ? `Opened Simulator.app for "${result.device.name}" (${result.device.udid}).`
                      : 'Opened Simulator.app.',
                  ),
                  structuredContent: result as unknown as Record<string, unknown>,
                }
              case 'screenshot': {
                const text = redactSecrets(
                  `Captured PNG screenshot of simulator "${result.device.name}" (${result.device.udid}).`,
                )
                const byteLength = Buffer.from(result.pngBase64, 'base64').byteLength
                return {
                  text,
                  content: [
                    { type: 'text', text },
                    { type: 'image', data: result.pngBase64, mimeType: result.mimeType },
                  ],
                  structuredContent: {
                    action: 'screenshot',
                    device: result.device,
                    mimeType: result.mimeType,
                    byteLength,
                  },
                }
              }
            }
          }

          case 'ios_device_hub':
            return await buildHubSnapshot(input, context, true)

          case 'ios_ui_snapshot':
            return await buildHubSnapshot(input, context, false)

          case 'ios_ui_prefs_update': {
            const patch: HubPrefsPatch = {}
            const pinnedUdids = asOptionalStringArray(input.pinnedUdids, 'pinnedUdids')
            const pinUdid = asOptionalString(input.pinUdid, 'pinUdid')
            const unpinUdid = asOptionalString(input.unpinUdid, 'unpinUdid')
            if (pinUdid !== undefined && pinUdid.trim().length === 0) {
              throw new LifecycleError('INVALID_IDENTIFIER', 'pinUdid must be a non-empty string.')
            }
            if (unpinUdid !== undefined && unpinUdid.trim().length === 0) {
              throw new LifecycleError('INVALID_IDENTIFIER', 'unpinUdid must be a non-empty string.')
            }
            const pinUpdateCount =
              (pinnedUdids !== undefined ? 1 : 0) +
              (pinUdid !== undefined ? 1 : 0) +
              (unpinUdid !== undefined ? 1 : 0)
            if (pinUpdateCount > 1) {
              throw new LifecycleError(
                'INVALID_IDENTIFIER',
                'Cannot combine pinnedUdids, pinUdid, and unpinUdid in one update.',
              )
            }
            if (pinnedUdids !== undefined) {
              if (pinnedUdids.some((item) => item.trim().length === 0)) {
                throw new LifecycleError('INVALID_IDENTIFIER', 'pinnedUdids must not contain empty strings.')
              }
              patch.pinnedUdids = pinnedUdids
            }
            if (pinUdid !== undefined) {
              patch.pinUdid = pinUdid.trim()
            }
            if (unpinUdid !== undefined) {
              patch.unpinUdid = unpinUdid.trim()
            }
            if (input.defaultRuntime !== undefined) {
              if (input.defaultRuntime === null) {
                patch.defaultRuntime = null
              } else if (typeof input.defaultRuntime === 'string') {
                patch.defaultRuntime = input.defaultRuntime
              } else {
                throw new LifecycleError('INVALID_IDENTIFIER', 'defaultRuntime must be a string or null.')
              }
            }
            if (input.lastFilter !== undefined) {
              if (input.lastFilter === null) {
                patch.lastFilter = null
              } else if (isPlainObject(input.lastFilter)) {
                const filter: SimulatorFilterPrefs = {}
                const fState = asOptionalString(
                  input.lastFilter.state === null ? undefined : input.lastFilter.state,
                  'lastFilter.state',
                )
                if (fState !== undefined && fState !== '' && !SIM_STATE_SET.has(fState)) {
                  throw new LifecycleError(
                    'INVALID_IDENTIFIER',
                    `lastFilter.state must be one of: ${SIM_STATE_VALUES.join(', ')}.`,
                  )
                }
                const fRuntime = asOptionalString(
                  input.lastFilter.runtime === null ? undefined : input.lastFilter.runtime,
                  'lastFilter.runtime',
                )
                const fQuery = asOptionalString(
                  input.lastFilter.query === null ? undefined : input.lastFilter.query,
                  'lastFilter.query',
                )
                if (fState !== undefined) filter.state = fState
                if (fRuntime !== undefined) filter.runtime = fRuntime
                if (fQuery !== undefined) filter.query = fQuery
                patch.lastFilter = filter
              } else {
                throw new LifecycleError('INVALID_IDENTIFIER', 'lastFilter must be an object or null.')
              }
            }
            const prefs = await store.update(patch)
            return {
              text: 'Updated iOS Device Hub preferences.',
              structuredContent: { prefs },
            }
          }

          case 'ios_ui_screenshot': {
            const udid = asRequiredNonEmptyString(input.udid, 'udid', 'INVALID_IDENTIFIER')
            const result = await lifecycle.manage({ action: 'screenshot', udid }, { signal: context.signal })
            if (result.action !== 'screenshot') {
              throw new LifecycleError('COMMAND_FAILED', 'Unexpected response from screenshot action.')
            }
            return {
              text: redactSecrets(
                `Captured PNG screenshot of simulator "${result.device.name}" (${result.device.udid}).`,
              ),
              structuredContent: {
                udid: result.device.udid,
                mimeType: result.mimeType,
                pngBase64: result.pngBase64,
                device: result.device,
              },
            }
          }

          default:
            throw new LifecycleError('INVALID_IDENTIFIER', `Unknown tool: ${name}`)
        }
      } catch (err) {
        return formatToolError(err)
      }
    },
  }
}
