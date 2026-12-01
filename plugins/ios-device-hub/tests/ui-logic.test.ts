import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { App } from '@modelcontextprotocol/ext-apps'
import { selectDefaultRuntime } from '../server/simctl.ts'
import {
  extractToolCallError,
  formatToolCallErrorMessage,
  MAX_IN_FLIGHT,
  ServerBridge,
} from '../ui/src/bridge.ts'
import {
  BACKOFF_STEPS_MS,
  buildFilterPrefsPatch,
  compareDevices,
  compatibleRuntimesForDeviceType,
  computeBackoffMs,
  computeNextPollInterval,
  computeRemainingMs,
  emptyFilterState,
  filterDevices,
  FOCUS_COOLDOWN_MS,
  formatDeviceTypeLabel,
  formatShortUdid,
  groupDevices,
  hasActiveFilters,
  hasTransitionalDevices,
  isDeviceTypeCompatibleWithRuntime,
  planBackgroundTick,
  planFocusResume,
  POLL_IDLE_BLURRED_MS,
  POLL_IDLE_FOCUSED_MS,
  POLL_TRANSITIONAL_BLURRED_MS,
  POLL_TRANSITIONAL_FOCUSED_MS,
  prunePinnedUdids,
  resolveCreateDeviceTypeSelection,
  selectDefaultCompatibleRuntime,
  shouldApplySnapshotPrefs,
  shouldClearScreenshot,
  shouldRevalidateOnFocus,
  sortDeviceTypes,
  togglePinnedUdid,
  validateCreateInput,
} from '../ui/src/lib/sync.ts'
import type { SimulatorDevice, SimulatorDeviceType, SimulatorRuntime } from '../ui/src/types.ts'

const MAIN_PATH = fileURLToPath(new URL('../server/main.ts', import.meta.url))
const DIST_HTML_PATH = fileURLToPath(new URL('../ui/dist/app.html', import.meta.url))
const HUB_URI = 'ui://ios-device-hub/app.html'
const HUB_MIME = 'text/html;profile=mcp-app'
const PROTOCOL = '2025-11-25'

function makeDevice(overrides: Partial<SimulatorDevice> = {}): SimulatorDevice {
  return {
    udid: 'AAAAAAAA-AAAA-4AAA-8AAA-000000000001',
    name: 'iPhone 17',
    state: 'Shutdown',
    isAvailable: true,
    deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
    runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
    runtimeName: 'iOS 26.5',
    platform: 'iOS',
    dataPath: '/tmp/sim/data',
    logPath: '/tmp/sim/log',
    ...overrides,
  }
}

function makeDeviceType(overrides: Partial<SimulatorDeviceType> = {}): SimulatorDeviceType {
  return {
    identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
    name: 'iPhone 17',
    productFamily: 'iPhone',
    modelIdentifier: 'iPhone18,3',
    bundlePath: '/dt/iPhone 17',
    minRuntimeVersion: 1703936,
    minRuntimeVersionString: '26.0.0',
    maxRuntimeVersion: 4294967295,
    maxRuntimeVersionString: '65535.255.255',
    ...overrides,
  }
}

function makeRuntime(overrides: Partial<SimulatorRuntime> = {}): SimulatorRuntime {
  return {
    identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
    name: 'iOS 26.5',
    platform: 'iOS',
    version: '26.5',
    buildversion: '23F79',
    isAvailable: true,
    isInternal: false,
    supportedArchitectures: ['arm64'],
    supportedDeviceTypes: [
      {
        identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        name: 'iPhone 17',
        productFamily: 'iPhone',
        bundlePath: '/dt/iPhone 17',
      },
    ],
    bundlePath: '/rt/iOS-26-5',
    runtimeRoot: '/rt/iOS-26-5/root',
    ...overrides,
  }
}

describe('adaptive polling & visibility/focus sync helpers', () => {
  test('computeNextPollInterval pauses for autoRefresh=false, hidden=true, and hostSupported=false', () => {
    const base = {
      autoRefresh: true,
      hidden: false,
      focused: true,
      hostSupported: true,
      devices: [makeDevice({ state: 'Booted' })],
      pendingActions: 0,
      consecutiveErrors: 0,
    }

    assert.deepEqual(computeNextPollInterval({ ...base, autoRefresh: false }), {
      mode: 'paused',
      intervalMs: null,
    })
    assert.deepEqual(computeNextPollInterval({ ...base, hidden: true }), {
      mode: 'hidden',
      intervalMs: null,
    })
    assert.deepEqual(computeNextPollInterval({ ...base, hostSupported: false }), {
      mode: 'unsupported',
      intervalMs: null,
    })
  })

  test('computeNextPollInterval switches between live transitional cadence and idle cadence', () => {
    const steady = [makeDevice({ state: 'Booted' }), makeDevice({ udid: 'u2', state: 'Shutdown' })]
    const booting = [makeDevice({ state: 'Booting' })]
    const shuttingDown = [makeDevice({ state: 'Shutting Down' })]
    const creating = [makeDevice({ state: 'Creating' })]

    assert.equal(hasTransitionalDevices(steady), false)
    assert.equal(hasTransitionalDevices(booting), true)
    assert.equal(hasTransitionalDevices(shuttingDown), true)
    assert.equal(hasTransitionalDevices(creating), true)

    assert.deepEqual(
      computeNextPollInterval({
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        devices: steady,
        pendingActions: 0,
        consecutiveErrors: 0,
      }),
      { mode: 'idle', intervalMs: POLL_IDLE_FOCUSED_MS },
    )

    assert.deepEqual(
      computeNextPollInterval({
        autoRefresh: true,
        hidden: false,
        focused: false,
        hostSupported: true,
        devices: steady,
        pendingActions: 0,
        consecutiveErrors: 0,
      }),
      { mode: 'idle', intervalMs: POLL_IDLE_BLURRED_MS },
    )

    assert.deepEqual(
      computeNextPollInterval({
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        devices: booting,
        pendingActions: 0,
        consecutiveErrors: 0,
      }),
      { mode: 'live', intervalMs: POLL_TRANSITIONAL_FOCUSED_MS },
    )

    assert.deepEqual(
      computeNextPollInterval({
        autoRefresh: true,
        hidden: false,
        focused: false,
        hostSupported: true,
        devices: steady,
        pendingActions: 1,
        consecutiveErrors: 0,
      }),
      { mode: 'live', intervalMs: POLL_TRANSITIONAL_BLURRED_MS },
    )
  })

  test('computeBackoffMs caps exponential backoff and overrides base interval', () => {
    assert.equal(computeBackoffMs(0, 2000), 2000)
    assert.equal(computeBackoffMs(1, 2000), BACKOFF_STEPS_MS[0])
    assert.equal(computeBackoffMs(2, 2000), BACKOFF_STEPS_MS[1])
    assert.equal(computeBackoffMs(3, 2000), BACKOFF_STEPS_MS[2])
    assert.equal(computeBackoffMs(10, 2000), BACKOFF_STEPS_MS[BACKOFF_STEPS_MS.length - 1])

    assert.deepEqual(
      computeNextPollInterval({
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        devices: [makeDevice()],
        pendingActions: 0,
        consecutiveErrors: 2,
      }),
      { mode: 'backoff', intervalMs: BACKOFF_STEPS_MS[1]! },
    )
  })

  test('planBackgroundTick and planFocusResume enforce cooldown, in-flight, and mutation guards', () => {
    assert.equal(computeRemainingMs(10_000, 5_000, 12_000), 3_000)
    assert.equal(computeRemainingMs(10_000, 5_000, 16_000), 0)
    assert.equal(computeRemainingMs(10_000, null, 16_000), null)

    const readyTick = planBackgroundTick(
      {
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        snapshotInFlight: false,
        mutatingGlobal: false,
        lastSnapshotAttemptAt: 0,
        consecutiveErrors: 0,
        devices: [makeDevice({ state: 'Shutdown' })],
        pendingActions: 0,
      },
      POLL_IDLE_FOCUSED_MS,
    )
    assert.equal(readyTick.runSnapshot, true)

    const blockedByMutation = planBackgroundTick(
      {
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        snapshotInFlight: false,
        mutatingGlobal: true,
        lastSnapshotAttemptAt: 0,
        consecutiveErrors: 0,
        devices: [makeDevice({ state: 'Shutdown' })],
        pendingActions: 0,
      },
      POLL_IDLE_FOCUSED_MS,
    )
    assert.equal(blockedByMutation.runSnapshot, false)

    assert.equal(
      shouldRevalidateOnFocus({
        hidden: false,
        autoRefresh: true,
        hostSupported: true,
        lastFocusSyncAt: 10_000,
        nowMs: 10_000 + FOCUS_COOLDOWN_MS - 1,
      }),
      false,
    )
    assert.equal(
      shouldRevalidateOnFocus({
        hidden: false,
        autoRefresh: true,
        hostSupported: true,
        lastFocusSyncAt: 10_000,
        nowMs: 10_000 + FOCUS_COOLDOWN_MS,
      }),
      true,
    )
    assert.deepEqual(
      planFocusResume(
        {
          hidden: false,
          autoRefresh: true,
          hostSupported: true,
          snapshotInFlight: true,
          lastFocusSyncAt: 0,
        },
        50_000,
      ),
      { shouldSync: false },
    )
  })
})

describe('pure filter, grouping, pinning & compatibility helpers', () => {
  test('filterDevices matches query, state, runtime, platform, and availableOnly', () => {
    const devices = [
      makeDevice({ udid: 'U1', name: 'iPhone 17 QA', state: 'Booted', runtimeName: 'iOS 26.5', platform: 'iOS', isAvailable: true }),
      makeDevice({ udid: 'U2', name: 'Apple Watch S10', state: 'Shutdown', runtimeName: 'watchOS 11.4', runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-11-4', platform: 'watchOS', isAvailable: true }),
      makeDevice({ udid: 'U3', name: 'Legacy iPhone', state: 'Shutdown', runtimeName: 'iOS 16.0', isAvailable: false }),
    ]

    assert.deepEqual(
      filterDevices(devices, { ...emptyFilterState(), query: 'qa' }).map((d) => d.udid),
      ['U1'],
    )
    assert.deepEqual(
      filterDevices(devices, { ...emptyFilterState(), state: 'Booted' }).map((d) => d.udid),
      ['U1'],
    )
    assert.deepEqual(
      filterDevices(devices, { ...emptyFilterState(), runtime: 'com.apple.CoreSimulator.SimRuntime.watchOS-11-4' }).map((d) => d.udid),
      ['U2'],
    )
    assert.deepEqual(
      filterDevices(devices, { ...emptyFilterState(), availableOnly: true }).map((d) => d.udid),
      ['U1', 'U2'],
    )
  })

  test('groupDevices places pinned simulators first without duplicating them in lower groups', () => {
    const d1 = makeDevice({ udid: 'U1', name: 'Zeta Phone', state: 'Shutdown', isAvailable: true })
    const d2 = makeDevice({ udid: 'U2', name: 'Alpha Phone', state: 'Booted', isAvailable: true })
    const d3 = makeDevice({ udid: 'U3', name: 'Beta Phone', state: 'Booting', isAvailable: true })
    const d4 = makeDevice({ udid: 'U4', name: 'Broken Phone', state: 'Shutdown', isAvailable: false })

    const groups = groupDevices([d1, d2, d3, d4], ['U1'])
    assert.deepEqual(
      groups.map((g) => [g.key, g.devices.map((d) => d.udid)]),
      [
        ['pinned', ['U1']],
        ['booted', ['U2', 'U3']],
        ['unavailable', ['U4']],
      ],
    )
  })

  test('pin, filter prefs patch, and screenshot clear transitions behave deterministically', () => {
    assert.deepEqual(togglePinnedUdid(['U1', 'U1'], 'U2'), ['U1', 'U2'])
    assert.deepEqual(togglePinnedUdid(['U1', 'U2'], 'U1'), ['U2'])
    assert.deepEqual(prunePinnedUdids(['U1', 'MISSING', 'U2'], [makeDevice({ udid: 'U2' })]), ['U2'])

    assert.deepEqual(
      buildFilterPrefsPatch({ query: '  iPhone ', state: '', runtime: '  ' }),
      { query: 'iPhone', state: '', runtime: '' },
    )

    const preview = { udid: 'U1' }
    assert.equal(shouldClearScreenshot(preview, [makeDevice({ udid: 'U1', state: 'Booted' })]), false)
    assert.equal(shouldClearScreenshot(preview, [makeDevice({ udid: 'U1', state: 'Shutdown' })]), true)
    assert.equal(shouldClearScreenshot(preview, [makeDevice({ udid: 'OTHER', state: 'Booted' })]), true)
    assert.equal(shouldClearScreenshot(null, []), false)
  })

  test('runtime compatibility, default runtime selection, and create validation match backend rules', () => {
    const dt17 = makeDeviceType()
    const dt18 = makeDeviceType({
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
      name: 'iPhone 18 Pro',
      minRuntimeVersionString: '27.0.0',
      minRuntimeVersion: 1769472,
    })

    const rt26 = makeRuntime({ version: '26.5', isAvailable: true })
    const rt27 = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
      name: 'iOS 27.0',
      version: '27.0',
      buildversion: '24A100',
      isAvailable: true,
      supportedDeviceTypes: [
        {
          identifier: dt17.identifier,
          name: dt17.name,
          productFamily: 'iPhone',
          bundlePath: '/dt/iPhone 17',
        },
        {
          identifier: dt18.identifier,
          name: dt18.name,
          productFamily: 'iPhone',
          bundlePath: '/dt/iPhone 18 Pro',
        },
      ],
    })
    const rtWatch = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-11-0',
      name: 'watchOS 11.0',
      platform: 'watchOS',
      version: '11.0',
      supportedDeviceTypes: [],
    })

    assert.equal(isDeviceTypeCompatibleWithRuntime(dt18, rt26), false)
    assert.equal(isDeviceTypeCompatibleWithRuntime(dt18, rt27), true)
    assert.equal(isDeviceTypeCompatibleWithRuntime(dt17, rtWatch), false)

    assert.deepEqual(
      compatibleRuntimesForDeviceType(dt17, [rt26, rt27, rtWatch]).map((r) => r.identifier),
      [rt27.identifier, rt26.identifier],
    )
    assert.equal(
      selectDefaultCompatibleRuntime([rt26, rt27], dt17, rt26.identifier)?.identifier,
      rt26.identifier,
    )
    assert.equal(
      selectDefaultCompatibleRuntime([rt26, rt27], dt18, rt26.identifier)?.identifier,
      rt27.identifier,
    )

    assert.equal(validateCreateInput({ name: '   ', deviceType: dt17.identifier }).valid, false)
    assert.equal(validateCreateInput({ name: 'QA Sim', deviceType: '' }).valid, false)
    assert.deepEqual(validateCreateInput({ name: '  QA Sim  ', deviceType: dt17.identifier }), {
      valid: true,
      normalized: { name: 'QA Sim', deviceType: dt17.identifier },
    })
  })
})

describe('ServerBridge concurrency cap & error parsing', () => {
  test('enforces MAX_IN_FLIGHT = 4 with FIFO queueing and parses structured ToolCallError', async () => {
    assert.equal(MAX_IN_FLIGHT, 4)
    let active = 0
    let maxObserved = 0
    const startedOrder: string[] = []
    const resolvers: Array<() => void> = []

    const fakeApp = {
      getHostCapabilities: () => ({ message: false, updateModelContext: true, openLinks: true }),
      callServerTool: ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
        active += 1
        maxObserved = Math.max(maxObserved, active)
        startedOrder.push(`${name}:${String(args.id ?? '')}`)
        return new Promise((resolve) => {
          resolvers.push(() => {
            active -= 1
            if (args.failStructured) {
              resolve({
                isError: true,
                content: [{ type: 'text', text: '[AMBIGUOUS_NAME] Multiple simulators named iPhone' }],
                structuredContent: {
                  error: {
                    code: 'AMBIGUOUS_NAME',
                    message: 'Multiple simulators named iPhone',
                    candidates: [
                      { udid: 'U1', name: 'iPhone', runtime: 'iOS 26.5', state: 'Shutdown' },
                    ],
                  },
                },
              })
              return
            }
            if (args.failTextOnly) {
              resolve({
                isError: true,
                content: [{ type: 'text', text: '[INVALID_STATE] Simulator must be Booted.' }],
              })
              return
            }
            resolve({
              isError: false,
              content: [{ type: 'text', text: 'ok' }],
              structuredContent: { id: args.id },
            })
          })
        })
      },
      updateModelContext: async () => ({}),
      openLink: async () => ({ isError: false }),
    } as unknown as App

    const bridge = new ServerBridge(fakeApp)
    const calls = Array.from({ length: 8 }, (_, idx) => bridge.callTool('test_tool', { id: idx }))

    await new Promise((r) => setTimeout(r, 10))
    assert.equal(maxObserved, 4)
    assert.equal(startedOrder.length, 4)

    while (resolvers.length > 0) {
      const resolveNext = resolvers.shift()
      resolveNext?.()
      await new Promise((r) => setTimeout(r, 2))
    }

    const results = await Promise.all(calls)
    assert.equal(maxObserved, 4)
    assert.deepEqual(
      startedOrder,
      Array.from({ length: 8 }, (_, idx) => `test_tool:${idx}`),
    )
    assert.equal(results.every((r) => r.ok), true)

    // Structured error extraction
    const errStructuredPromise = bridge.callTool('ios_simulator_start', { failStructured: true })
    await new Promise((r) => setTimeout(r, 2))
    resolvers.shift()?.()
    const errStructured = await errStructuredPromise
    assert.equal(errStructured.ok, false)
    assert.equal(errStructured.error?.code, 'AMBIGUOUS_NAME')
    assert.equal(errStructured.error?.candidates?.length, 1)

    // Typed wrappers + prefix fallback error extraction
    const typedCalls = [
      bridge.getSnapshot({ state: 'Booted' }),
      bridge.updatePrefs({ pinnedUdids: ['U1'] }),
      bridge.captureScreenshot('U1'),
      bridge.startSimulator({ udid: 'U1' }),
      bridge.stopSimulator({ udid: 'U1' }),
      bridge.createSimulator({ name: 'Sim', deviceType: 'dt' }),
      bridge.deleteSimulator({ udid: 'U1', force: true }),
      bridge.manageSimulator({ action: 'erase', udid: 'U1' }),
    ]
    await new Promise((r) => setTimeout(r, 5))
    while (resolvers.length > 0) {
      resolvers.shift()?.()
      await new Promise((r) => setTimeout(r, 2))
    }
    const typedResults = await Promise.all(typedCalls)
    assert.equal(typedResults.every((r) => r.ok), true)
    assert.deepEqual(startedOrder.slice(9), [
      'ios_ui_snapshot:',
      'ios_ui_prefs_update:',
      'ios_ui_screenshot:',
      'ios_simulator_start:',
      'ios_simulator_stop:',
      'ios_simulator_create:',
      'ios_simulator_delete:',
      'ios_simulator_manage:',
    ])

    const prefixCall = bridge.callTool('ios_ui_screenshot', { failTextOnly: true })
    await new Promise((r) => setTimeout(r, 2))
    resolvers.shift()?.()
    const prefixRes = await prefixCall
    assert.equal(prefixRes.ok, false)
    assert.equal(prefixRes.error?.code, 'INVALID_STATE')
    assert.equal(prefixRes.error?.message, 'Simulator must be Booted.')
  })

  test('enforces MAX_IN_FLIGHT = 4 and strict FIFO ordering across microtask contention', async () => {
    let active = 0
    let maxObserved = 0
    const startedOrder: string[] = []
    const resolvers = new Map<string, () => void>()

    const fakeApp = {
      getHostCapabilities: () => ({}),
      callServerTool: ({ arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
        const tag = String(args.tag)
        active += 1
        maxObserved = Math.max(maxObserved, active)
        startedOrder.push(tag)
        return new Promise((resolve) => {
          resolvers.set(tag, () => {
            active -= 1
            resolve({ isError: false, content: [{ type: 'text', text: tag }] })
          })
        })
      },
    } as unknown as App

    const bridge = new ServerBridge(fakeApp)
    const p1 = bridge.callTool('ios_simulator_list', { tag: 'c1' })
    const p2 = bridge.callTool('ios_simulator_list', { tag: 'c2' })
    const p3 = bridge.callTool('ios_simulator_list', { tag: 'c3' })
    const p4 = bridge.callTool('ios_simulator_list', { tag: 'c4' })
    const p5 = bridge.callTool('ios_simulator_list', { tag: 'c5' })

    // Yield once so c1..c4 start and c5 enters queue
    await Promise.resolve()
    assert.deepEqual(startedOrder, ['c1', 'c2', 'c3', 'c4'])

    // Resolve c1, yield ONE microtask so c1's finally { release() } fires, then synchronously call c6
    resolvers.get('c1')?.()
    await Promise.resolve()
    const p6 = bridge.callTool('ios_simulator_list', { tag: 'c6' })

    await new Promise((r) => setTimeout(r, 10))
    resolvers.get('c2')?.()
    resolvers.get('c3')?.()
    resolvers.get('c4')?.()
    await new Promise((r) => setTimeout(r, 10))
    resolvers.get('c5')?.()
    await new Promise((r) => setTimeout(r, 10))
    resolvers.get('c6')?.()

    await Promise.all([p1, p2, p3, p4, p5, p6])
    assert.equal(maxObserved, 4)
    assert.deepEqual(startedOrder, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
  })

  test('ServerBridge covers capabilities, error helpers, callServerTool rejection, openLink, sendMessage, and updateContext', async () => {
    assert.deepEqual(extractToolCallError('ios_simulator_list', 'plain failure', undefined), {
      message: 'plain failure',
    })
    assert.deepEqual(extractToolCallError('ios_simulator_list', '   ', undefined), {
      message: 'Tool ios_simulator_list failed.',
    })
    assert.equal(
      formatToolCallErrorMessage({ text: 'raw', error: { code: 'INVALID_STATE', message: 'Not booted' } }),
      '[INVALID_STATE] Not booted',
    )
    assert.equal(formatToolCallErrorMessage({ text: 'raw', error: { message: 'No code' } }), 'No code')
    assert.equal(formatToolCallErrorMessage({ text: '' }), 'Operation failed.')

    const openedUrls: string[] = []
    const sentPayloads: Array<{ payload: Record<string, unknown>; opts?: unknown }> = []
    const updatedContexts: unknown[] = []
    let caps: Record<string, unknown> = { message: false, updateModelContext: false, openLinks: true }
    let openLinkShouldReject = false
    let sendMessageBehavior: 'ok' | 'isError' | 'reject' = 'ok'
    let updateContextShouldReject = false

    const fakeApp = {
      getHostCapabilities: () => caps,
      callServerTool: async () => {
        throw new Error('transport exploded')
      },
      openLink: async ({ url }: { url: string }) => {
        if (openLinkShouldReject) throw new Error('denied')
        openedUrls.push(url)
      },
      sendMessage: async (payload: Record<string, unknown>, opts?: unknown) => {
        sentPayloads.push({ payload, opts })
        if (sendMessageBehavior === 'reject') throw new Error('sendMessage rejected')
        if (sendMessageBehavior === 'isError') return { isError: true }
        return {
          isError: false,
          _meta: { 'com.google.antigravity/message': { conversationId: 'conv-123' } },
        }
      },
      updateModelContext: async (arg: unknown) => {
        if (updateContextShouldReject) throw new Error('ctx rejected')
        updatedContexts.push(arg)
      },
    } as unknown as App

    const bridge = new ServerBridge(fakeApp)
    assert.deepEqual(bridge.capabilities, { canMessage: false, canUpdateContext: false, canOpenLinks: true })

    const errCall = await bridge.callTool('ios_simulator_list')
    assert.equal(errCall.ok, false)
    assert.equal(errCall.error?.message, 'transport exploded')

    await bridge.openLink('https://example.com/docs')
    await bridge.openLink('javascript:alert(1)')
    await bridge.openLink('file:///etc/passwd')
    openLinkShouldReject = true
    await bridge.openLink('https://example.com/denied')
    assert.deepEqual(openedUrls, ['https://example.com/docs'])

    // updateContext when capability is false, then true, then rejecting
    assert.equal(await bridge.updateContext('hello'), false)
    caps = { message: false, updateModelContext: true, openLinks: true }
    assert.equal(await bridge.updateContext('hello'), true)
    assert.equal(await bridge.updateContext(''), true)
    updateContextShouldReject = true
    assert.equal(await bridge.updateContext('hello'), false)
    assert.deepEqual(updatedContexts, [{ content: [{ type: 'text', text: 'hello' }] }, { content: [] }])

    // sendMessage unadvertised without allowUnadvertised -> ok: false
    assert.deepEqual(await bridge.sendMessage('hi'), { ok: false })
    // unadvertised probe succeeds and caches 'supported'
    assert.deepEqual(await bridge.sendMessage('hi', { allowUnadvertised: true, target: 'new' }), {
      ok: true,
      conversationId: 'conv-123',
    })
    assert.ok(sentPayloads[0]?.opts !== undefined)
    assert.deepEqual(
      (sentPayloads[0]?.payload._meta as Record<string, unknown>)['com.google.antigravity/message'],
      { target: 'new' },
    )
    // Subsequent unadvertised call uses cached 'supported' without timeout probe option
    await bridge.sendMessage('hi2', { allowUnadvertised: true })
    assert.equal(sentPayloads[1]?.opts, undefined)

    // Unadvertised probe rejection caches 'rejected'
    const bridgeRejected = new ServerBridge(fakeApp)
    sendMessageBehavior = 'isError'
    assert.deepEqual(await bridgeRejected.sendMessage('hi', { allowUnadvertised: true }), { ok: false })
    sendMessageBehavior = 'ok'
    assert.deepEqual(await bridgeRejected.sendMessage('hi', { allowUnadvertised: true }), { ok: false })

    const bridgeThrow = new ServerBridge(fakeApp)
    sendMessageBehavior = 'reject'
    assert.deepEqual(await bridgeThrow.sendMessage('hi', { allowUnadvertised: true }), { ok: false })
    sendMessageBehavior = 'ok'
    assert.deepEqual(await bridgeThrow.sendMessage('hi', { allowUnadvertised: true }), { ok: false })

    // Advertised message capability
    caps = { message: true, updateModelContext: true, openLinks: true }
    const advertisedRes = await bridgeRejected.sendMessage('advertised')
    assert.deepEqual(advertisedRes, { ok: true, conversationId: 'conv-123' })
  })
})

describe('built ui/dist/app.html bundle & server/main.ts resource serving', () => {
  test('ui/dist/app.html exists, is single-file < 10 MiB, and server/main.ts serves it on resources/read', async () => {
    const stat = statSync(DIST_HTML_PATH)
    assert.ok(stat.size > 1024, 'ui/dist/app.html should be a non-empty built bundle')
    assert.ok(stat.size < 10 * 1024 * 1024, 'ui/dist/app.html must stay under 10 MiB')

    const diskHtml = readFileSync(DIST_HTML_PATH, 'utf8')
    assert.ok(diskHtml.includes('<!DOCTYPE html>') || diskHtml.includes('<!doctype html>'))
    assert.ok(diskHtml.includes('<meta name="color-scheme" content="light dark"'))
    assert.ok(diskHtml.includes('<title>iOS Device Hub</title>'))
    assert.ok(diskHtml.includes('<div id="root"></div>'))
    assert.ok(diskHtml.includes('<script'))
    assert.equal(diskHtml.includes('has not been built yet'), false)

    const dataDir = mkdtempSync(join(tmpdir(), 'ios-hub-ui-dist-'))
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: '/nonexistent' }
    delete env.IOS_DEVICE_HUB_APP_HTML

    const child = spawn(process.execPath, [MAIN_PATH, `--data-dir=${dataDir}`], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const pending = new Map<number, (msg: Record<string, unknown>) => void>()
    rl.on('line', (line) => {
      if (!line.trim()) return
      const parsed = JSON.parse(line) as Record<string, unknown>
      if (typeof parsed.id === 'number') {
        const resolver = pending.get(parsed.id)
        if (resolver) {
          pending.delete(parsed.id)
          resolver(parsed)
        }
      }
    })

    let nextId = 0
    const request = (method: string, params?: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = ++nextId
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`Timeout waiting for ${method}`))
        }, 5000)
        pending.set(id, (msg) => {
          clearTimeout(timer)
          resolve(msg)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`)
      })

    try {
      await request('initialize', { protocolVersion: PROTOCOL, capabilities: {} })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

      const readRes = await request('resources/read', { uri: HUB_URI })
      const contents = (readRes.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }).contents
      assert.equal(contents.length, 1)
      assert.equal(contents[0]?.uri, HUB_URI)
      assert.equal(contents[0]?.mimeType, HUB_MIME)
      assert.equal(contents[0]?.text, diskHtml)
    } finally {
      rl.close()
      child.kill('SIGTERM')
      await new Promise((resolve) => child.once('exit', resolve))
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})

describe('regression guards: runtime parity, NaN timestamps, modal selection & prefs-seq', () => {
  test('selectDefaultCompatibleRuntime matches server selectDefaultRuntime when productFamily is unknown', () => {
    const dtUnknown = makeDeviceType({
      identifier: 'com.apple.CoreSimulator.SimDeviceType.CustomAccessory',
      name: 'Custom Accessory',
      productFamily: 'CustomAccessory',
      minRuntimeVersion: 0,
      minRuntimeVersionString: '1.0.0',
      maxRuntimeVersion: 0xffffffff,
      maxRuntimeVersionString: '65535.255.255',
    })
    const rtIos26 = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-6',
      name: 'iOS 26.6',
      platform: 'iOS',
      version: '26.6',
      buildversion: '23G10',
      isAvailable: true,
      isInternal: false,
      supportedDeviceTypes: [
        {
          identifier: dtUnknown.identifier,
          name: dtUnknown.name,
          productFamily: dtUnknown.productFamily,
          bundlePath: dtUnknown.bundlePath,
        },
      ],
    })
    const rtWatch27 = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-27-0',
      name: 'watchOS 27.0',
      platform: 'watchOS',
      version: '27.0',
      buildversion: '24A20',
      isAvailable: true,
      isInternal: false,
      supportedDeviceTypes: [
        {
          identifier: dtUnknown.identifier,
          name: dtUnknown.name,
          productFamily: dtUnknown.productFamily,
          bundlePath: dtUnknown.bundlePath,
        },
      ],
    })
    const rtInternal28 = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-28-0-Internal',
      name: 'iOS 28.0 Internal',
      platform: 'iOS',
      version: '28.0',
      buildversion: '25A1',
      isAvailable: true,
      isInternal: true,
      supportedDeviceTypes: [
        {
          identifier: dtUnknown.identifier,
          name: dtUnknown.name,
          productFamily: dtUnknown.productFamily,
          bundlePath: dtUnknown.bundlePath,
        },
      ],
    })

    const runtimes = [rtIos26, rtWatch27, rtInternal28]
    const serverChoice = selectDefaultRuntime(runtimes, dtUnknown)
    const uiChoice = selectDefaultCompatibleRuntime(runtimes, dtUnknown)
    assert.equal(serverChoice?.identifier, rtWatch27.identifier)
    assert.equal(uiChoice?.identifier, serverChoice?.identifier)
  })

  test('NaN timestamps never propagate NaN in computeRemainingMs, planBackgroundTick, shouldRevalidateOnFocus, or planFocusResume', () => {
    assert.equal(computeRemainingMs(Number.NaN, 5_000, 10_000), 0)
    const remainingOnNanNow = computeRemainingMs(0, 5_000, Number.NaN)
    assert.equal(typeof remainingOnNanNow, 'number')
    assert.equal(Number.isFinite(remainingOnNanNow), true)
    assert.ok((remainingOnNanNow ?? -1) >= 0)
    assert.equal(computeRemainingMs(0, null, Number.NaN), null)
    assert.equal(computeBackoffMs(Number.NaN, 2_000), 2_000)

    const tickWithNanNow = planBackgroundTick(
      {
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        snapshotInFlight: false,
        mutatingGlobal: false,
        lastSnapshotAttemptAt: 0,
        consecutiveErrors: 0,
        devices: [makeDevice({ state: 'Shutdown' })],
        pendingActions: 0,
      },
      Number.NaN,
    )
    assert.equal(Number.isFinite(tickWithNanNow.remainingMs), true)
    assert.ok((tickWithNanNow.remainingMs ?? -1) >= 0)
    assert.equal(tickWithNanNow.runSnapshot, false)

    const tickWithNanAttempt = planBackgroundTick(
      {
        autoRefresh: true,
        hidden: false,
        focused: true,
        hostSupported: true,
        snapshotInFlight: false,
        mutatingGlobal: false,
        lastSnapshotAttemptAt: Number.NaN,
        consecutiveErrors: 0,
        devices: [makeDevice({ state: 'Shutdown' })],
        pendingActions: 0,
      },
      10_000,
    )
    assert.equal(tickWithNanAttempt.remainingMs, 0)
    assert.equal(tickWithNanAttempt.runSnapshot, true)

    assert.equal(
      shouldRevalidateOnFocus({
        hidden: false,
        autoRefresh: true,
        hostSupported: true,
        lastFocusSyncAt: 0,
        nowMs: Number.NaN,
      }),
      false,
    )
    assert.equal(
      shouldRevalidateOnFocus({
        hidden: false,
        autoRefresh: true,
        hostSupported: true,
        lastFocusSyncAt: Number.NaN,
        nowMs: 10_000,
      }),
      true,
    )

    assert.deepEqual(
      planFocusResume(
        {
          hidden: false,
          autoRefresh: true,
          hostSupported: true,
          snapshotInFlight: false,
          lastFocusSyncAt: Number.NaN,
        },
        10_000,
      ),
      { shouldSync: true },
    )
    assert.deepEqual(
      planFocusResume(
        {
          hidden: false,
          autoRefresh: true,
          hostSupported: true,
          snapshotInFlight: false,
          lastFocusSyncAt: 0,
        },
        Number.NaN,
      ),
      { shouldSync: false },
    )
  })

  test('resolveCreateDeviceTypeSelection preserves user device type selection across polls and shouldApplySnapshotPrefs guards stale prefs', () => {
    const dtList = [
      { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' },
      { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro' },
    ]
    // Preserves non-empty valid user selection when background poll refreshes list
    assert.equal(
      resolveCreateDeviceTypeSelection('com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro', dtList),
      'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
    )
    // Backfills first option if selection was initially empty or removed
    assert.equal(
      resolveCreateDeviceTypeSelection('', dtList),
      'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
    )
    assert.equal(
      resolveCreateDeviceTypeSelection('com.apple.CoreSimulator.SimDeviceType.Removed', dtList),
      'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
    )

    // Stale in-flight snapshot (startPrefsSeq=2, currentPrefsSeq=3) must not overwrite optimistic prefs
    assert.equal(shouldApplySnapshotPrefs(2, 3), false)
    assert.equal(shouldApplySnapshotPrefs(3, 3), true)
    assert.equal(shouldApplySnapshotPrefs(undefined, 3), true)
  })

  test('sync helpers: hasActiveFilters, sortDeviceTypes, formatShortUdid, formatDeviceTypeLabel, compareDevices tie-breakers, and packed-version fallback', () => {
    const empty = emptyFilterState()
    assert.equal(hasActiveFilters(empty), false)
    assert.equal(hasActiveFilters({ ...empty, query: 'iPhone' }), true)
    assert.equal(hasActiveFilters({ ...empty, state: 'Booted' }), true)
    assert.equal(hasActiveFilters({ ...empty, runtime: 'iOS 26.5' }), true)
    assert.equal(hasActiveFilters({ ...empty, platform: 'iOS' }), true)
    assert.equal(hasActiveFilters({ ...empty, availableOnly: true }), true)

    assert.equal(formatShortUdid('SHORT-123'), 'SHORT-123')
    assert.equal(formatShortUdid('AAAAAAAA-BBBB-CCCC-DDDD-111111111111'), 'AAAAAAAA…1111')

    const dts = [
      makeDeviceType({ identifier: 'dt.vision', name: 'Apple Vision Pro', productFamily: 'Apple Vision' }),
      makeDeviceType({ identifier: 'dt.tv', name: 'Apple TV 4K', productFamily: 'Apple TV' }),
      makeDeviceType({ identifier: 'dt.watch', name: 'Apple Watch Series 11', productFamily: 'Apple Watch' }),
      makeDeviceType({ identifier: 'dt.ipad', name: 'iPad Pro', productFamily: 'iPad' }),
      makeDeviceType({ identifier: 'dt.iphone', name: 'iPhone 17', productFamily: 'iPhone' }),
      makeDeviceType({ identifier: 'dt.other', name: 'Other', productFamily: 'Other' }),
    ]
    const sortedDts = sortDeviceTypes(dts)
    assert.deepEqual(
      sortedDts.map((d) => d.productFamily),
      ['iPhone', 'iPad', 'Apple Watch', 'Apple TV', 'Apple Vision', 'Other'],
    )

    assert.equal(formatDeviceTypeLabel('dt.iphone', dts), 'iPhone 17')
    assert.equal(
      formatDeviceTypeLabel('com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro', dts),
      'iPhone 18 Pro',
    )
    assert.equal(formatDeviceTypeLabel('custom.dt', dts), 'custom.dt')

    // compareDevices runtime & UDID tie-breakers
    const devA = makeDevice({
      udid: 'AAAAAAAA-0000-0000-0000-000000000002',
      name: 'iPhone',
      state: 'Shutdown',
      runtimeName: 'iOS 26.5',
    })
    const devB = makeDevice({
      udid: 'AAAAAAAA-0000-0000-0000-000000000001',
      name: 'iPhone',
      state: 'Shutdown',
      runtimeName: 'iOS 27.0',
    })
    const devC = makeDevice({
      udid: 'AAAAAAAA-0000-0000-0000-000000000001',
      name: 'iPhone',
      state: 'Shutdown',
      runtimeName: 'iOS 26.5',
    })
    assert.ok(compareDevices(devB, devA) < 0)
    assert.ok(compareDevices(devC, devA) < 0)

    // isDeviceTypeCompatibleWithRuntime packed-version fallback & platform mismatch
    const packedDt = makeDeviceType({
      identifier: 'dt.packed',
      productFamily: 'iPhone',
      minRuntimeVersion: (26 << 16) | (0 << 8),
      minRuntimeVersionString: '',
      maxRuntimeVersion: (27 << 16) | (0 << 8),
      maxRuntimeVersionString: '',
    })
    const watchRt = makeRuntime({
      platform: 'watchOS',
      version: '26.5',
      supportedDeviceTypes: [],
    })
    const iosRt = makeRuntime({
      platform: 'iOS',
      version: '26.5',
      supportedDeviceTypes: [],
    })
    assert.equal(isDeviceTypeCompatibleWithRuntime(packedDt, watchRt), false)
    assert.equal(isDeviceTypeCompatibleWithRuntime(packedDt, iosRt), true)

    // M2: sortDeviceTypes prioritizes compatible runtimes and newer minRuntimeVersion (e.g. iPhone 17 before iPhone Xs/SE)
    const dtSe = makeDeviceType({
      identifier: 'dt.se',
      name: 'iPhone SE (3rd generation)',
      productFamily: 'iPhone',
      minRuntimeVersion: 15 << 16,
      minRuntimeVersionString: '15.0',
      maxRuntimeVersion: 26 << 16,
      maxRuntimeVersionString: '26.0',
    })
    const dtXs = makeDeviceType({
      identifier: 'dt.xs',
      name: 'iPhone Xs',
      productFamily: 'iPhone',
      minRuntimeVersion: 12 << 16,
      minRuntimeVersionString: '12.0',
      maxRuntimeVersion: 18 << 16,
      maxRuntimeVersionString: '18.0',
    })
    const dt17 = makeDeviceType({
      identifier: 'dt.17',
      name: 'iPhone 17',
      productFamily: 'iPhone',
      minRuntimeVersion: 26 << 16,
      minRuntimeVersionString: '26.0',
      maxRuntimeVersion: 4294967295,
      maxRuntimeVersionString: '65535.255.255',
    })
    const rt27 = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
      name: 'iOS 27.0',
      platform: 'iOS',
      version: '27.0',
      buildversion: '24A100',
      supportedDeviceTypes: [{ identifier: 'dt.17', name: 'iPhone 17', productFamily: 'iPhone', bundlePath: '/dt/17' }],
    })
    const rt26 = makeRuntime({
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      name: 'iOS 26.5',
      platform: 'iOS',
      version: '26.5',
      buildversion: '23F100',
      supportedDeviceTypes: [
        { identifier: 'dt.17', name: 'iPhone 17', productFamily: 'iPhone', bundlePath: '/dt/17' },
        { identifier: 'dt.se', name: 'iPhone SE (3rd generation)', productFamily: 'iPhone', bundlePath: '/dt/se' },
      ],
    })
    const rankedDts = sortDeviceTypes([dtXs, dtSe, dt17], [rt27])
    assert.deepEqual(
      rankedDts.map((d) => d.identifier),
      ['dt.17', 'dt.se', 'dt.xs'],
    )

    // H1: selectDefaultCompatibleRuntime respects preferred runtime when compatible, else newest compatible
    assert.equal(selectDefaultCompatibleRuntime([rt26, rt27], dt17, rt26.identifier)?.identifier, rt26.identifier)
    assert.equal(selectDefaultCompatibleRuntime([rt26, rt27], dt17, undefined)?.identifier, rt27.identifier)
  })
})
