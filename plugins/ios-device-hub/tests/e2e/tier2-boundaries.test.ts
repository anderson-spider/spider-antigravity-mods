import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { describe, it, type TestContext } from 'node:test'
import {
  assertToolError,
  createFakeSimEnv,
  getServerEntrypointPath,
  parseToolResult,
  requireServerOrSkip,
  startMcpServer,
  type FakeSimEnv,
  type FakeSimSeed,
  type McpClient,
  type StartMcpServerOptions,
} from './harness.ts'

const UDID_IPHONE_17_BOOTED = '11111111-1111-4111-8111-111111111101'
const UDID_IPHONE_16_SHUTDOWN = '11111111-1111-4111-8111-111111111102'
const UDID_SHARED_IOS_26_4 = '11111111-1111-4111-8111-111111111103'
const UDID_CREATING = '11111111-1111-4111-8111-111111111104'
const UDID_SHARED_IOS_26_5 = '22222222-2222-4222-8222-222222222202'
const UDID_LEGACY_UNAVAILABLE = '44444444-4444-4444-8444-444444444401'
const UDID_UNKNOWN = '00000000-0000-0000-0000-000000000000'

const RUNTIME_IOS_26_4 = 'com.apple.CoreSimulator.SimRuntime.iOS-26-4'
const RUNTIME_IOS_18_0 = 'com.apple.CoreSimulator.SimRuntime.iOS-18-0'

interface ListCountsOut {
  total: number
  booted: number
  shutdown: number
  unavailable: number
}

interface ListStructured {
  devices: Array<{ udid: string; name: string; state: string }>
  counts: ListCountsOut
}

interface ManageStructured {
  runtimes?: Array<{ identifier: string; isAvailable: boolean }>
  deviceTypes?: Array<{ identifier: string; name: string }>
  device?: { udid: string; name: string; state: string }
}

interface DeleteStructured {
  deleted: Array<{ udid: string }>
  wasBootedStopped?: boolean
}

interface HubPrefsOut {
  version: number
  pinnedUdids: string[]
  defaultRuntime?: string
  lastFilter: {
    state?: string
    runtime?: string
    query?: string
  }
}

interface HubStructured {
  devices: Array<{ udid: string }>
  runtimes: Array<{ identifier: string }>
  deviceTypes: Array<{ identifier: string }>
  counts: ListCountsOut
  prefs: HubPrefsOut
  hostSupported?: boolean
  hostSupportReason?: string
}

interface UiSnapshotStructured extends HubStructured {
  hostSupported: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractCandidates(err: { structuredContent: Record<string, unknown> | undefined }): Array<Record<string, unknown>> {
  const sc = err.structuredContent
  if (sc && Array.isArray(sc.candidates)) {
    return sc.candidates.filter(isRecord)
  }
  if (sc && isRecord(sc.error) && Array.isArray(sc.error.candidates)) {
    return sc.error.candidates.filter(isRecord)
  }
  return []
}

async function setupServer(
  seed?: FakeSimSeed,
  serverOpts?: Omit<StartMcpServerOptions, 'env'>,
): Promise<{ env: FakeSimEnv; client: McpClient }> {
  const env = await createFakeSimEnv(seed)
  let client: McpClient | undefined
  try {
    client = await startMcpServer({ env, ...serverOpts })
    await client.initialize()
    return { env, client }
  } catch (err) {
    await client?.close()
    await env.cleanup()
    throw err
  }
}

async function setDeviceState(env: FakeSimEnv, udid: string, nextState: 'Booted' | 'Shutdown' | 'Booting'): Promise<void> {
  const state = await env.getState()
  for (const list of Object.values(state.devices)) {
    for (const dev of list) {
      if (dev.udid === udid) {
        dev.state = nextState
      }
    }
  }
  await env.setState({ devices: state.devices })
}

describe('Tier 2 — Boundary, Corner & Negative/Error Matrix (F01–F15)', () => {
  describe('[F01] List simulators boundaries & errors', () => {
    it('[F01] returns empty devices list and zeroed counts when filters match nothing', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ListStructured>('ios_simulator_list', {
          query: 'nonexistent-device-xyz',
        })
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.devices, [])
        assert.deepEqual(res.structuredContent?.counts, {
          total: 0,
          booted: 0,
          shutdown: 0,
          unavailable: 0,
        })
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] handles empty simulator inventory (0 devices) gracefully', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({ state: { devices: {} } })
      try {
        const res = await client.callTool<ListStructured>('ios_simulator_list', {})
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.devices, [])
        assert.deepEqual(res.structuredContent?.counts, {
          total: 0,
          booted: 0,
          shutdown: 0,
          unavailable: 0,
        })
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] returns UNSUPPORTED_PLATFORM when xcrun is missing from PATH', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const res = await client.callTool('ios_simulator_list', {})
        assertToolError(res, 'UNSUPPORTED_PLATFORM')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] returns COMMAND_FAILED when simctl list outputs malformed JSON', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [{ subcommand: 'list', once: true, exitCode: 0, stdout: '{corrupt-json' }],
      })
      try {
        const res = await client.callTool('ios_simulator_list', {})
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] returns COMMAND_FAILED on non-zero simctl list exit and redacts secrets in stderr', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const secret = 'glpat-secret1234567890abcdef'
      const { env, client } = await setupServer({
        faults: [{ subcommand: 'list', once: true, exitCode: 1, stderr: `list failed ${secret}` }],
      })
      try {
        const res = await client.callTool('ios_simulator_list', {})
        const err = assertToolError(res, 'COMMAND_FAILED')
        const combined = `${err.text}\n${JSON.stringify(err.structuredContent ?? {})}`
        assert.equal(combined.includes(secret), false, 'Secret leaked in error output')
        assert.ok(err.text.includes('list failed'), 'Expected non-secret stderr context "list failed" to be preserved')
        assert.match(err.text, /glpat-\*\*\*|\[REDACTED/i, 'Expected redacted token placeholder in error text')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F02] Start / boot boundaries & errors', () => {
    it('[F02] returns INVALID_IDENTIFIER when both udid and name are missing or whitespace-only', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const emptyRes = await client.callTool('ios_simulator_start', {})
        assertToolError(emptyRes, 'INVALID_IDENTIFIER')

        const blankRes = await client.callTool('ios_simulator_start', { udid: '   ', name: '   ' })
        assertToolError(blankRes, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] returns INVALID_IDENTIFIER for unknown UDID or unknown name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const byUdid = await client.callTool('ios_simulator_start', { udid: UDID_UNKNOWN })
        assertToolError(byUdid, 'INVALID_IDENTIFIER')

        const byName = await client.callTool('ios_simulator_start', { name: 'Ghost Phone' })
        assertToolError(byName, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] returns AMBIGUOUS_NAME with structured candidates array for duplicate name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_start', { name: 'Shared Test iPhone' })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        const candidates = extractCandidates(err)
        assert.equal(candidates.length, 2)
        const udids = candidates.map((c) => c.udid).sort()
        assert.deepEqual(udids, [UDID_SHARED_IOS_26_4, UDID_SHARED_IOS_26_5].sort())
        for (const c of candidates) {
          assert.equal(typeof c.name, 'string')
          assert.equal(typeof c.runtime, 'string')
          assert.equal(typeof c.state, 'string')
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] returns INVALID_STATE when starting Booted simulator without ignoreIfBooted', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_start', { udid: UDID_IPHONE_17_BOOTED })
        assertToolError(res, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] returns INVALID_STATE when starting Creating simulator and UNAVAILABLE_RUNTIME for unavailable simulator', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const creatingRes = await client.callTool('ios_simulator_start', { udid: UDID_CREATING })
        assertToolError(creatingRes, 'INVALID_STATE')

        const unavailRes = await client.callTool('ios_simulator_start', { udid: UDID_LEGACY_UNAVAILABLE })
        assertToolError(unavailRes, 'UNAVAILABLE_RUNTIME')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] returns INVALID_IDENTIFIER when udid exists on a different runtime than requested', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_start', {
          udid: UDID_IPHONE_16_SHUTDOWN,
          runtime: 'iOS 26.5',
        })
        assertToolError(res, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F03] Stop / shutdown boundaries & errors', () => {
    it('[F03] returns INVALID_IDENTIFIER when udid, name, and all are all omitted', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const omitted = await client.callTool('ios_simulator_stop', {})
        assertToolError(omitted, 'INVALID_IDENTIFIER')

        const allFalse = await client.callTool('ios_simulator_stop', { all: false })
        assertToolError(allFalse, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] returns AMBIGUOUS_NAME with candidates when stopping duplicate name without runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_stop', { name: 'Shared Test iPhone' })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        const candidates = extractCandidates(err)
        assert.equal(candidates.length, 2)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] returns INVALID_STATE when stopping Shutdown or Creating simulator without ignoreIfShutdown', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const shutdownRes = await client.callTool('ios_simulator_stop', { udid: UDID_IPHONE_16_SHUTDOWN })
        assertToolError(shutdownRes, 'INVALID_STATE')

        const creatingRes = await client.callTool('ios_simulator_stop', { udid: UDID_CREATING })
        assertToolError(creatingRes, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] never calls "simctl shutdown booted" silent no-op guard', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const firstStop = await client.callTool('ios_simulator_stop', { udid: UDID_IPHONE_17_BOOTED })
        assert.equal(firstStop.isError, false)

        const allNoop = await client.callTool('ios_simulator_stop', {
          all: true,
          ignoreIfShutdown: true,
        })
        assert.equal(allNoop.isError, false)

        const targetedNoop = await client.callTool('ios_simulator_stop', {
          udid: UDID_IPHONE_17_BOOTED,
          ignoreIfShutdown: true,
        })
        assert.equal(targetedNoop.isError, false)

        const log = await env.getCommandLog()
        const shutdownBooted = log.some(
          (e) =>
            e.tool === 'xcrun' &&
            e.args[1] === 'shutdown' &&
            e.args.some((arg) => arg.toLowerCase() === 'booted'),
        )
        assert.equal(shutdownBooted, false, 'Must never invoke simctl shutdown booted')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] returns INVALID_STATE when all=true and ignoreIfShutdown=false with no booted simulators', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_IPHONE_17_BOOTED, 'Shutdown')
        const res = await client.callTool('ios_simulator_stop', {
          all: true,
          ignoreIfShutdown: false,
        })
        assertToolError(res, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] returns INVALID_IDENTIFIER for nonexistent UDID even when ignoreIfShutdown=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_stop', {
          udid: '99999999-9999-4999-8999-999999999999',
          ignoreIfShutdown: true,
        })
        assertToolError(res, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F04] Create simulator boundaries & errors', () => {
    it('[F04] rejects empty or whitespace-only simulator name with INVALID_IDENTIFIER', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const emptyName = await client.callTool('ios_simulator_create', {
          name: '',
          deviceType: 'iPhone 17',
        })
        assertToolError(emptyName, 'INVALID_IDENTIFIER')

        const spaceName = await client.callTool('ios_simulator_create', {
          name: '   ',
          deviceType: 'iPhone 17',
        })
        assertToolError(spaceName, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] rejects unknown or empty deviceType with INVALID_DEVICE_TYPE', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const unknownDt = await client.callTool('ios_simulator_create', {
          name: 'Test',
          deviceType: 'iPhone 99 Ultra',
        })
        assertToolError(unknownDt, 'INVALID_DEVICE_TYPE')

        const blankDt = await client.callTool('ios_simulator_create', {
          name: 'Test',
          deviceType: '   ',
        })
        assertToolError(blankDt, 'INVALID_DEVICE_TYPE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] rejects unknown or unavailable runtime (iOS 18.0) with UNAVAILABLE_RUNTIME', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const unavailRt = await client.callTool('ios_simulator_create', {
          name: 'Test',
          deviceType: 'iPhone 16',
          runtime: 'iOS 18.0',
        })
        assertToolError(unavailRt, 'UNAVAILABLE_RUNTIME')

        const unknownRt = await client.callTool('ios_simulator_create', {
          name: 'Test',
          deviceType: 'iPhone 16',
          runtime: 'iOS 99.0',
        })
        assertToolError(unknownRt, 'UNAVAILABLE_RUNTIME')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] rejects incompatible deviceType/runtime pair (iPhone 18 Pro on iOS 26.4) with INCOMPATIBLE_PAIR', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const tooOldRt = await client.callTool('ios_simulator_create', {
          name: 'Bad Pair',
          deviceType: 'iPhone 18 Pro',
          runtime: 'iOS 26.4',
        })
        assertToolError(tooOldRt, 'INCOMPATIBLE_PAIR')

        const crossPlatform = await client.callTool('ios_simulator_create', {
          name: 'Watch on iOS',
          deviceType: 'Apple Watch Series 11 (46mm)',
          runtime: 'iOS 26.5',
        })
        assertToolError(crossPlatform, 'INCOMPATIBLE_PAIR')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] rejects duplicate (name, runtime) when allowDuplicateName is false/omitted with DUPLICATE_SIMULATOR', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_create', {
          name: 'Shared Test iPhone',
          deviceType: 'iPhone 17',
          runtime: 'iOS 26.4',
        })
        assertToolError(res, 'DUPLICATE_SIMULATOR')

        const explicitFalse = await client.callTool('ios_simulator_create', {
          name: 'Shared Test iPhone',
          deviceType: 'iPhone 17',
          runtime: 'iOS 26.4',
          allowDuplicateName: false,
        })
        assertToolError(explicitFalse, 'DUPLICATE_SIMULATOR')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] allows same name across a DIFFERENT runtime without allowDuplicateName', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_create', {
          name: 'iPhone 16',
          deviceType: 'iPhone 16',
          runtime: 'iOS 26.5',
        })
        assert.equal(res.isError, false)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F05] Delete / remove simulator boundaries & errors', () => {
    it('[F05] returns INVALID_IDENTIFIER when udid, name, and unavailable are omitted', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_delete', {})
        assertToolError(res, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] returns INVALID_IDENTIFIER for nonexistent UDID or name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const byUdid = await client.callTool('ios_simulator_delete', {
          udid: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
        })
        assertToolError(byUdid, 'INVALID_IDENTIFIER')

        const byName = await client.callTool('ios_simulator_delete', {
          name: 'Nonexistent Simulator',
        })
        assertToolError(byName, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] returns AMBIGUOUS_NAME with candidates when deleting duplicate name without runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_delete', { name: 'Shared Test iPhone' })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        assert.equal(extractCandidates(err).length, 2)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] returns INVALID_STATE when deleting Booted simulator without force=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res1 = await client.callTool('ios_simulator_delete', { udid: UDID_IPHONE_17_BOOTED })
        assertToolError(res1, 'INVALID_STATE')

        const res2 = await client.callTool('ios_simulator_delete', {
          udid: UDID_IPHONE_17_BOOTED,
          force: false,
        })
        assertToolError(res2, 'INVALID_STATE')

        const state = await env.getState()
        const stillExists = Object.values(state.devices)
          .flat()
          .some((d) => d.udid === UDID_IPHONE_17_BOOTED)
        assert.equal(stillExists, true)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] returns empty deleted array cleanly when unavailable=true and no unavailable devices exist', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const first = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          unavailable: true,
        })
        assert.equal(first.isError, false)
        assert.equal(first.structuredContent?.deleted.length, 1)

        const second = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          unavailable: true,
        })
        assert.equal(second.isError, false)
        assert.deepEqual(second.structuredContent?.deleted, [])
        assert.equal(Boolean(second.structuredContent?.wasBootedStopped), false)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F06] Discovery: runtimes boundaries & errors', () => {
    it('[F06] handles empty runtimes list gracefully', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({ state: { runtimes: [] } })
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
        })
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.runtimes, [])
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] returns empty array when availableOnly=true and all runtimes are unavailable', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const state = await env.getState()
        const onlyUnavailable = state.runtimes.filter((r) => r.identifier === RUNTIME_IOS_18_0)
        await env.setState({ runtimes: onlyUnavailable })

        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
          availableOnly: true,
        })
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.runtimes, [])
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] returns UNSUPPORTED_PLATFORM when xcrun is missing', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'runtimes' })
        assertToolError(res, 'UNSUPPORTED_PLATFORM')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] returns COMMAND_FAILED on malformed simctl list JSON', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [{ subcommand: 'list', once: true, exitCode: 0, stdout: 'not-json' }],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'runtimes' })
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] returns COMMAND_FAILED on non-zero simctl list exit code', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'list',
            once: true,
            exitCode: 70,
            stderr: 'CoreSimulatorService connection interrupted',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'runtimes' })
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F07] Discovery: devicetypes boundaries & errors', () => {
    it('[F07] handles empty devicetypes list gracefully', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({ state: { devicetypes: [] } })
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.deviceTypes, [])
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] handles malformed devicetypes JSON structure with COMMAND_FAILED', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [{ subcommand: 'list', once: true, exitCode: 0, stdout: '{"devicetypes":"bad"}' }],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'devicetypes' })
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] handles device type missing required identifier/name fields with COMMAND_FAILED', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'list',
            once: true,
            exitCode: 0,
            stdout: '{"devicetypes":[{"productFamily":"iPhone"}]}',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'devicetypes' })
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] returns UNSUPPORTED_PLATFORM when xcrun is stripped from PATH', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'devicetypes' })
        assertToolError(res, 'UNSUPPORTED_PLATFORM')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] redacts secret tokens in stderr when simctl list fails during devicetypes', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const secretToken = 'super-secret-bearer-token-99999'
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'list',
            once: true,
            exitCode: 1,
            stderr: `Authorization: Bearer ${secretToken}`,
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'devicetypes' })
        const err = assertToolError(res, 'COMMAND_FAILED')
        const combined = `${err.text}\n${JSON.stringify(err.structuredContent ?? {})}`
        assert.equal(combined.includes(secretToken), false, 'Bearer secret leaked in error output')
        assert.ok(err.text.includes('Authorization: Bearer'), 'Expected non-secret stderr context "Authorization: Bearer" to be preserved')
        assert.match(err.text, /Bearer\s+(\*\*\*|\[REDACTED)/i, 'Expected redacted Bearer placeholder in error text')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F08] Bootstatus boundaries & errors', () => {
    it('[F08] returns INVALID_IDENTIFIER when target udid/name is missing or unknown', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const missing = await client.callTool('ios_simulator_manage', { action: 'bootstatus' })
        assertToolError(missing, 'INVALID_IDENTIFIER')

        const unknown = await client.callTool('ios_simulator_manage', {
          action: 'bootstatus',
          udid: UDID_UNKNOWN,
        })
        assertToolError(unknown, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] returns AMBIGUOUS_NAME with candidates on duplicate name without runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_SHARED_IOS_26_4, 'Booted')
        await setDeviceState(env, UDID_SHARED_IOS_26_5, 'Booted')
        const res = await client.callTool('ios_simulator_manage', {
          action: 'bootstatus',
          name: 'Shared Test iPhone',
        })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        assert.equal(extractCandidates(err).length, 2)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] returns INVALID_STATE when called on Shutdown or Creating simulator', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const shutdownRes = await client.callTool('ios_simulator_manage', {
          action: 'bootstatus',
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assertToolError(shutdownRes, 'INVALID_STATE')

        const creatingRes = await client.callTool('ios_simulator_manage', {
          action: 'bootstatus',
          udid: UDID_CREATING,
        })
        assertToolError(creatingRes, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] returns COMMAND_FAILED when simctl bootstatus exits non-zero', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'bootstatus',
            once: true,
            exitCode: 1,
            stderr: 'Unable to monitor bootstatus',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'bootstatus',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] recovers cleanly when bootstatus emits non-progress chatter before failing', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'bootstatus',
            once: true,
            streamLines: [{ text: 'Waiting on device...' }, { text: 'Unexpected chatter line' }],
            exitCode: 2,
            stderr: 'Boot failed',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'bootstatus',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assertToolError(res, 'COMMAND_FAILED')
        const pingRes = await client.ping()
        assert.ok(isRecord(pingRes))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F09] Erase boundaries & errors', () => {
    it('[F09] returns INVALID_STATE when erasing a Booted simulator', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'erase',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assertToolError(res, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] returns INVALID_STATE when erasing a Creating simulator', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'erase',
          udid: UDID_CREATING,
        })
        assertToolError(res, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] returns INVALID_IDENTIFIER when udid/name is missing or nonexistent', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const missing = await client.callTool('ios_simulator_manage', { action: 'erase' })
        assertToolError(missing, 'INVALID_IDENTIFIER')

        const unknown = await client.callTool('ios_simulator_manage', {
          action: 'erase',
          name: 'Does Not Exist',
        })
        assertToolError(unknown, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] returns AMBIGUOUS_NAME with candidates when erasing duplicate name without runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'erase',
          name: 'Shared Test iPhone',
        })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        assert.equal(extractCandidates(err).length, 2)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] maps simctl erase exit 149 / SimError 405 fault to INVALID_STATE', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'erase',
            once: true,
            exitCode: 149,
            stderr:
              'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to erase contents and settings in current state: Booted',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'erase',
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assertToolError(res, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F10] Rename boundaries & errors', () => {
    it('[F10] returns INVALID_IDENTIFIER when newName is missing, empty, or whitespace-only', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        for (const payload of [
          { action: 'rename', udid: UDID_IPHONE_16_SHUTDOWN },
          { action: 'rename', udid: UDID_IPHONE_16_SHUTDOWN, newName: '' },
          { action: 'rename', udid: UDID_IPHONE_16_SHUTDOWN, newName: '   ' },
        ]) {
          const res = await client.callTool('ios_simulator_manage', payload)
          assertToolError(res, 'INVALID_IDENTIFIER')
        }

        const state = await env.getState()
        const dev = (state.devices[RUNTIME_IOS_26_4] ?? []).find(
          (d) => d.udid === UDID_IPHONE_16_SHUTDOWN,
        )
        assert.equal(dev?.name, 'iPhone 16')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] returns INVALID_IDENTIFIER when target udid/name is missing or nonexistent', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const missing = await client.callTool('ios_simulator_manage', {
          action: 'rename',
          newName: 'X',
        })
        assertToolError(missing, 'INVALID_IDENTIFIER')

        const unknown = await client.callTool('ios_simulator_manage', {
          action: 'rename',
          udid: UDID_UNKNOWN,
          newName: 'X',
        })
        assertToolError(unknown, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] returns AMBIGUOUS_NAME with candidates on duplicate name without runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'rename',
          name: 'Shared Test iPhone',
          newName: 'Unique Name',
        })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        assert.equal(extractCandidates(err).length, 2)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] returns COMMAND_FAILED when simctl rename fails unexpectedly', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'rename',
            once: true,
            exitCode: 1,
            stderr: 'rename permission denied',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'rename',
          udid: UDID_IPHONE_16_SHUTDOWN,
          newName: 'New Name',
        })
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] allows renaming to a name with special characters and spaces cleanly', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const targetName = 'iPhone 16 — QA (v2.1) [smoke]'
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'rename',
          udid: UDID_IPHONE_16_SHUTDOWN,
          newName: targetName,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.name, targetName)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F11] Open GUI boundaries & errors', () => {
    it('[F11] returns INVALID_IDENTIFIER when udid or name is supplied but nonexistent', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'open_gui',
          udid: UDID_UNKNOWN,
        })
        assertToolError(res, 'INVALID_IDENTIFIER')
        assert.equal((await env.getOpenCalls()).length, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] returns AMBIGUOUS_NAME with candidates when name is ambiguous', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'open_gui',
          name: 'Shared Test iPhone',
        })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        assert.equal(extractCandidates(err).length, 2)
        assert.equal((await env.getOpenCalls()).length, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] returns COMMAND_FAILED when "open" exits non-zero and redacts secrets', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const secret = 'sk-ant-api03-secretkeyvalue1234567890'
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'open',
            once: true,
            exitCode: 1,
            stderr: `LSOpenURLsWithRole failed ${secret}`,
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', { action: 'open_gui' })
        const err = assertToolError(res, 'COMMAND_FAILED')
        const combined = `${err.text}\n${JSON.stringify(err.structuredContent ?? {})}`
        assert.equal(combined.includes(secret), false, 'Anthropic key leaked in error output')
        assert.ok(err.text.includes('LSOpenURLsWithRole failed'), 'Expected non-secret stderr context "LSOpenURLsWithRole failed" to be preserved')
        assert.match(err.text, /sk-ant-\*\*\*|\[REDACTED/i, 'Expected redacted key placeholder in error text')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] returns UNSUPPORTED_PLATFORM when xcrun/host is unsupported', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'open_gui',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assertToolError(res, 'UNSUPPORTED_PLATFORM')

        const resNoUdid = await client.callTool('ios_simulator_manage', {
          action: 'open_gui',
        })
        assertToolError(resNoUdid, 'UNSUPPORTED_PLATFORM')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] returns INVALID_IDENTIFIER when udid exists on a different runtime than requested', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'open_gui',
          udid: UDID_IPHONE_16_SHUTDOWN,
          runtime: 'iOS 26.5',
        })
        assertToolError(res, 'INVALID_IDENTIFIER')
        assert.equal((await env.getOpenCalls()).length, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F12] Headless screenshot boundaries & errors', () => {
    it('[F12] rejects Shutdown simulator with INVALID_STATE immediately without hanging', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assertToolError(res, 'INVALID_STATE')
        const log = await env.getCommandLog()
        assert.equal(
          log.some((e) => e.tool === 'xcrun' && e.args[1] === 'io'),
          false,
          'Pre-flight guard must block simctl io before invocation',
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] rejects Booting and Creating simulators with INVALID_STATE', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_IPHONE_16_SHUTDOWN, 'Booting')
        const bootingRes = await client.callTool('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assertToolError(bootingRes, 'INVALID_STATE')

        const creatingRes = await client.callTool('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_CREATING,
        })
        assertToolError(creatingRes, 'INVALID_STATE')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] rejects missing or unknown identifier with INVALID_IDENTIFIER', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const missing = await client.callTool('ios_simulator_manage', { action: 'screenshot' })
        assertToolError(missing, 'INVALID_IDENTIFIER')

        const unknown = await client.callTool('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_UNKNOWN,
        })
        assertToolError(unknown, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] rejects ambiguous name with AMBIGUOUS_NAME and candidates', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_SHARED_IOS_26_4, 'Booted')
        await setDeviceState(env, UDID_SHARED_IOS_26_5, 'Booted')
        const res = await client.callTool('ios_simulator_manage', {
          action: 'screenshot',
          name: 'Shared Test iPhone',
        })
        const err = assertToolError(res, 'AMBIGUOUS_NAME')
        assert.equal(extractCandidates(err).length, 2)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] cleans up temp PNG file and returns COMMAND_FAILED when simctl io fails', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'io',
            once: true,
            exitCode: 1,
            stderr: 'Failed to capture framebuffer',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assertToolError(res, 'COMMAND_FAILED')

        const log = await env.getCommandLog()
        const ioEntry = log.find((e) => e.tool === 'xcrun' && e.args[1] === 'io')
        assert.ok(ioEntry !== undefined)
        const outPath = ioEntry.args[ioEntry.args.length - 1]
        assert.ok(outPath !== undefined && !fs.existsSync(outPath))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] returns COMMAND_FAILED on screenshot timeout without hanging server', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [{ subcommand: 'io', once: true, delayMs: 20_000 }],
      })
      try {
        const startedAt = Date.now()
        const res = await client.callTool(
          'ios_simulator_manage',
          { action: 'screenshot', udid: UDID_IPHONE_17_BOOTED },
          { timeoutMs: 25_000 },
        )
        const elapsedMs = Date.now() - startedAt
        assertToolError(res, 'COMMAND_FAILED')
        assert.ok(elapsedMs >= 14_000, `Expected server screenshot timeout (~15s), got ${elapsedMs}ms`)

        const log = await env.getCommandLog()
        const ioEntry = log.find((e) => e.tool === 'xcrun' && e.args[1] === 'io')
        assert.ok(ioEntry !== undefined)
        const outPath = ioEntry.args[ioEntry.args.length - 1]
        assert.ok(outPath !== undefined && !fs.existsSync(outPath))

        const pingRes = await client.ping()
        assert.ok(isRecord(pingRes))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F13] Hub entrypoint & UI resource boundaries & errors', () => {
    it('[F13] returns JSON-RPC error for unknown resource URI on resources/read', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await assert.rejects(
          () => client.readResource('ui://ios-device-hub/unknown.html'),
          /resources\/read failed/i,
        )
        const pingRes = await client.ping()
        assert.ok(isRecord(pingRes))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] returns JSON-RPC error when resources/read omits uri or passes non-string uri', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const missingUri = await client.request('resources/read', {})
        assert.ok(isRecord(missingUri.error))
        assert.ok(typeof missingUri.error.code === 'number' && missingUri.error.code < 0)

        const badTypeUri = await client.request('resources/read', { uri: 12345 })
        assert.ok(isRecord(badTypeUri.error))
        assert.ok(typeof badTypeUri.error.code === 'number' && badTypeUri.error.code < 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] recovers from corrupt persisted state file on ios_device_hub and backs up corrupt file', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        initialDataFiles: { 'ios-device-hub-state.json': '{not valid json' },
      })
      try {
        const res = await client.callTool<HubStructured>('ios_device_hub', {})
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.prefs, {
          version: 1,
          pinnedUdids: [],
          lastFilter: {},
        })

        const files = await fsp.readdir(env.dataDir)
        assert.ok(
          files.some((f) => f.startsWith('ios-device-hub-state.json.corrupt-')),
          `Expected corrupt backup file in ${JSON.stringify(files)}`,
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] handles missing xcrun on ios_device_hub cleanly without crashing server', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const res = await client.callTool<HubStructured>('ios_device_hub', {})
        if (res.isError) {
          assertToolError(res, 'UNSUPPORTED_PLATFORM')
        } else {
          assert.equal(res.structuredContent?.hostSupported, false)
          assert.deepEqual(res.structuredContent?.devices, [])
          assert.equal(res.structuredContent?.prefs.version, 1)
        }
        const pingRes = await client.ping()
        assert.ok(isRecord(pingRes))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] returns empty devices list when hub filters match zero simulators', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<HubStructured>('ios_device_hub', {
          state: 'Booted',
          query: 'no-match-xyz',
        })
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.devices, [])
        assert.deepEqual(res.structuredContent?.counts, {
          total: 0,
          booted: 0,
          shutdown: 0,
          unavailable: 0,
        })
        assert.equal(res.structuredContent?.runtimes.length, 7)
        assert.equal(res.structuredContent?.deviceTypes.length, 8)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F14] App-only UI tools boundaries & errors', () => {
    it('[F14] ios_ui_screenshot rejects missing, empty, and unknown udid', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const rawMissing = await client.request('tools/call', {
          name: 'ios_ui_screenshot',
          arguments: {},
        })
        if (isRecord(rawMissing.error)) {
          assert.ok(typeof rawMissing.error.code === 'number' && rawMissing.error.code < 0)
        } else {
          assertToolError(parseToolResult(rawMissing), 'INVALID_IDENTIFIER')
        }

        const blank = await client.callTool('ios_ui_screenshot', { udid: '   ' })
        assertToolError(blank, 'INVALID_IDENTIFIER')

        const unknown = await client.callTool('ios_ui_screenshot', { udid: UDID_UNKNOWN })
        assertToolError(unknown, 'INVALID_IDENTIFIER')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_screenshot rejects Shutdown simulator with INVALID_STATE without hanging', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool('ios_ui_screenshot', { udid: UDID_IPHONE_16_SHUTDOWN })
        assertToolError(res, 'INVALID_STATE')
        const log = await env.getCommandLog()
        assert.equal(
          log.some((e) => e.tool === 'xcrun' && e.args[1] === 'io'),
          false,
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_snapshot reports hostSupported=false or UNSUPPORTED_PLATFORM safely when xcrun is missing', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const res = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        if (res.isError) {
          assertToolError(res, 'UNSUPPORTED_PLATFORM')
        } else {
          assert.equal(res.structuredContent?.hostSupported, false)
          assert.equal(res.structuredContent?.prefs.version, 1)
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_prefs_update rejects empty pinnedUdids and deduplicates, trims, filters >128, and caps at 200', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        for (const badPinned of [[''], ['   '], ['UDID-A', '   ']]) {
          const badRes = await client.callTool('ios_ui_prefs_update', {
            pinnedUdids: badPinned,
          })
          assertToolError(badRes, 'INVALID_IDENTIFIER')
        }

        const huge = Array.from({ length: 250 }, (_, idx) => `UDID-${idx}`)
        const tooLong = 'X'.repeat(129)
        const upd = await client.callTool('ios_ui_prefs_update', {
          pinnedUdids: ['  UDID-A  ', 'UDID-A', 'UDID-B', tooLong, ...huge],
        })
        assert.equal(upd.isError, false)

        const snap = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        const pinned = snap.structuredContent?.prefs.pinnedUdids ?? []
        assert.equal(pinned[0], 'UDID-A')
        assert.equal(pinned[1], 'UDID-B')
        assert.equal(pinned.filter((u) => u === 'UDID-A').length, 1)
        assert.equal(pinned.includes(tooLong), false)
        assert.equal(pinned.length, 200)
        assert.equal(pinned.includes('UDID-197'), true)
        assert.equal(pinned.includes('UDID-198'), false)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_prefs_update rejects invalid lastFilter.state and clears/trims empty or padded fields', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const badState = await client.callTool('ios_ui_prefs_update', {
          lastFilter: {
            state: 'BogusState',
            runtime: 'iOS 26.5',
            query: 'Pro',
          },
        })
        assertToolError(badState, 'INVALID_IDENTIFIER')

        const upd = await client.callTool('ios_ui_prefs_update', {
          defaultRuntime: '   ',
          lastFilter: {
            state: '',
            runtime: '  iOS 26.5  ',
            query: '  Pro  ',
          },
        })
        assert.equal(upd.isError, false)

        const snap = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        assert.equal(snap.structuredContent?.prefs.defaultRuntime, undefined)
        assert.equal(snap.structuredContent?.prefs.lastFilter.state, undefined)
        assert.equal(snap.structuredContent?.prefs.lastFilter.runtime, 'iOS 26.5')
        assert.equal(snap.structuredContent?.prefs.lastFilter.query, 'Pro')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_prefs_update recovers from corrupt state file and serializes concurrent updates', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        initialDataFiles: { 'ios-device-hub-state.json': 'not-json-at-all' },
      })
      try {
        const [r1, r2] = await Promise.all([
          client.callTool('ios_ui_prefs_update', { pinnedUdids: [UDID_IPHONE_17_BOOTED] }),
          client.callTool('ios_ui_prefs_update', { defaultRuntime: 'iOS 26.5' }),
        ])
        assert.equal(r1.isError, false)
        assert.equal(r2.isError, false)

        const snap = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        assert.equal(snap.structuredContent?.prefs.version, 1)
        assert.deepEqual(snap.structuredContent?.prefs.pinnedUdids, [UDID_IPHONE_17_BOOTED])
        assert.equal(snap.structuredContent?.prefs.defaultRuntime, 'iOS 26.5')

        const files = await fsp.readdir(env.dataDir)
        assert.ok(files.some((f) => f.startsWith('ios-device-hub-state.json.corrupt-')))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_snapshot sanitizes legacy or invalid fields when loading ios-device-hub-state.json from disk', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        initialDataFiles: {
          'ios-device-hub-state.json': JSON.stringify({
            version: 99,
            pinnedUdids: [123, '', '   ', '  UDID-DISK  ', 'UDID-DISK'],
            defaultRuntime: '   ',
            lastFilter: {
              state: 'BogusState',
              runtime: '  iOS 26.5  ',
              query: '  Pro  ',
            },
          }),
        },
      })
      try {
        const snap = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        assert.equal(snap.structuredContent?.prefs.version, 1)
        assert.deepEqual(snap.structuredContent?.prefs.pinnedUdids, ['UDID-DISK'])
        assert.equal(snap.structuredContent?.prefs.defaultRuntime, undefined)
        assert.equal(snap.structuredContent?.prefs.lastFilter.state, undefined)
        assert.equal(snap.structuredContent?.prefs.lastFilter.runtime, 'iOS 26.5')
        assert.equal(snap.structuredContent?.prefs.lastFilter.query, 'Pro')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F15] Error taxonomy, concurrency & MCP protocol resilience', () => {
    it('[F15] scrubs secret environment variables before spawning xcrun and open while preserving SIMCTL_CHILD_*', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const secretKeys = [
        'AWS_SECRET_ACCESS_KEY',
        'GITHUB_TOKEN',
        'GITLAB_TOKEN',
        'ANTHROPIC_API_KEY',
        'NPM_TOKEN',
        'FASTLANE_SESSION',
        'APPLE_ID_PASSWORD',
      ]
      const { env, client } = await setupServer(
        { captureEnvKeys: [...secretKeys, 'SIMCTL_CHILD_E2E_KEEP', 'PATH'] },
        {
          extraEnv: {
            AWS_SECRET_ACCESS_KEY: 'aws-secret-value-1',
            GITHUB_TOKEN: 'ghp_1234567890abcdef1234567890abcdef1234',
            GITLAB_TOKEN: 'glpat-1234567890abcdefghij',
            ANTHROPIC_API_KEY: 'sk-ant-api03-secretvalue123456',
            NPM_TOKEN: 'npm_secret_value_123',
            FASTLANE_SESSION: 'fastlane-session-secret',
            APPLE_ID_PASSWORD: 'apple-password-secret',
            SIMCTL_CHILD_E2E_KEEP: 'keep-me-123',
          },
        },
      )
      try {
        const listRes = await client.callTool('ios_simulator_list', {})
        assert.equal(listRes.isError, false)
        const openRes = await client.callTool('ios_simulator_manage', { action: 'open_gui' })
        assert.equal(openRes.isError, false)

        const log = await env.getCommandLog()
        const xcrunEntry = log.find((e) => e.tool === 'xcrun')
        const openEntry = log.find((e) => e.tool === 'open')
        assert.ok(xcrunEntry !== undefined, 'Expected xcrun command log entry')
        assert.ok(openEntry !== undefined, 'Expected open command log entry')

        for (const entry of [xcrunEntry, openEntry]) {
          for (const secretKey of secretKeys) {
            assert.equal(
              entry.envKeys.includes(secretKey),
              false,
              `Secret env key ${secretKey} leaked to ${entry.tool}`,
            )
            assert.equal(
              entry.capturedEnv?.[secretKey],
              undefined,
              `Secret env value ${secretKey} leaked to ${entry.tool}`,
            )
          }
          assert.equal(entry.envKeys.includes('SIMCTL_CHILD_E2E_KEEP'), true)
          assert.equal(entry.capturedEnv?.SIMCTL_CHILD_E2E_KEEP, 'keep-me-123')
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] redacts all secret token patterns (glpat, gh, sk-ant, AKIA, JWT, Bearer, URL creds, private key) in tool error output', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const tokens = {
        glpat: 'glpat-1234567890abcdefghij',
        ghp: 'ghp_1234567890abcdef1234567890abcdef1234',
        skAnt: 'sk-ant-api03-1234567890abcdef1234567890',
        akia: 'AKIAIOSFODNN7EXAMPLE',
        jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
        bearerSecret: 'my-secret-bearer-token-9876543210',
        urlPass: 'supersecretpass123',
        pemBody: 'MIIEowIBAAKCAQEAsecretkeymaterialbody',
      }
      const stderrWithSecrets = [
        `gl=${tokens.glpat}`,
        `gh=${tokens.ghp}`,
        `ant=${tokens.skAnt}`,
        `aws=${tokens.akia}`,
        `jwt=${tokens.jwt}`,
        `Authorization: Bearer ${tokens.bearerSecret}`,
        `https://deployuser:${tokens.urlPass}@git.example.com/org/repo.git`,
        `-----BEGIN RSA PRIVATE KEY-----\n${tokens.pemBody}\n-----END RSA PRIVATE KEY-----`,
      ].join('\n')

      const { env, client } = await setupServer({
        faults: [{ subcommand: 'list', once: true, exitCode: 1, stderr: stderrWithSecrets }],
      })
      try {
        const res = await client.callTool('ios_simulator_list', {})
        const err = assertToolError(res, 'COMMAND_FAILED')
        const combined = `${err.text}\n${JSON.stringify(err.structuredContent ?? {})}`
        for (const [label, secretVal] of Object.entries(tokens)) {
          assert.equal(
            combined.includes(secretVal),
            false,
            `Raw secret (${label}) was not redacted from tool error output`,
          )
        }
        assert.equal(combined.includes('deployuser'), false, 'URL username was not redacted from tool error output')
        for (const expectedFragment of [
          'gl=glpat-***',
          'gh=gh_***',
          'ant=sk-ant-***',
          'aws=AKIA***',
          'jwt=jwt.***',
          'Authorization: Bearer ***',
          'https://***:***@git.example.com/org/repo.git',
          '[REDACTED PRIVATE KEY]',
        ]) {
          assert.ok(
            err.text.includes(expectedFragment),
            `Expected redacted stderr fragment "${expectedFragment}" in error text: ${err.text}`,
          )
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] returns JSON-RPC error for unknown tool name and unknown JSON-RPC method', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const unknownToolRes = await client.request('tools/call', {
          name: 'ios_nonexistent_tool',
          arguments: {},
        })
        if (isRecord(unknownToolRes.error)) {
          assert.ok(typeof unknownToolRes.error.code === 'number' && unknownToolRes.error.code < 0)
        } else {
          const parsed = parseToolResult(unknownToolRes)
          assert.equal(parsed.isError, true)
        }

        const unknownMethodRes = await client.request('unknown/method', {})
        assert.ok(isRecord(unknownMethodRes.error))
        assert.ok(
          typeof unknownMethodRes.error.code === 'number' && unknownMethodRes.error.code < 0,
        )

        const pingRes = await client.ping()
        assert.ok(isRecord(pingRes))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] rejects malformed tool arguments (wrong types, unknown action enum, missing required fields) without crashing', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const badCreate = await client.request('tools/call', {
          name: 'ios_simulator_create',
          arguments: { name: 123, deviceType: null },
        })
        if (isRecord(badCreate.error)) {
          assert.ok(typeof badCreate.error.code === 'number' && badCreate.error.code < 0)
        } else {
          assert.equal(parseToolResult(badCreate).isError, true)
        }

        const badManage = await client.request('tools/call', {
          name: 'ios_simulator_manage',
          arguments: { action: 'invalid_action' },
        })
        if (isRecord(badManage.error)) {
          assert.ok(typeof badManage.error.code === 'number' && badManage.error.code < 0)
        } else {
          assert.equal(parseToolResult(badManage).isError, true)
        }

        const pingRes = await client.ping()
        assert.ok(isRecord(pingRes))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] handles malformed JSON-RPC line on stdin with parse error (-32700) and stays alive', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const env = await createFakeSimEnv()
      const child: ChildProcessWithoutNullStreams = spawn(
        process.execPath,
        [getServerEntrypointPath(), `--data-dir=${env.dataDir}`],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      )
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      let stderr = ''
      let closing = false
      let fatalError: Error | undefined
      const lineQueue: Array<Record<string, unknown>> = []
      const waiters: Array<{
        resolve: (msg: Record<string, unknown>) => void
        reject: (err: Error) => void
        timer: NodeJS.Timeout
      }> = []

      const failAll = (err: Error): void => {
        if (!fatalError) {
          fatalError = err
        }
        while (waiters.length > 0) {
          const waiter = waiters.shift()
          if (waiter) {
            clearTimeout(waiter.timer)
            waiter.reject(err)
          }
        }
      }

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk
      })

      child.stdin.on('error', (err) => {
        if (!closing) {
          failAll(new Error(`Server stdin error: ${err.message}. stderr: ${stderr}`))
        }
      })

      child.on('error', (err) => {
        failAll(new Error(`Server child error: ${err.message}. stderr: ${stderr}`))
      })

      child.on('exit', (code, signal) => {
        if (!closing) {
          failAll(new Error(`Server exited unexpectedly (code=${String(code)}, signal=${String(signal)}). stderr: ${stderr}`))
        }
      })

      rl.on('line', (line: string) => {
        if (!line.trim()) return
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch (err) {
          failAll(new Error(`Non-JSON stdout line "${line}": ${String(err)}. stderr: ${stderr}`))
          return
        }
        if (!isRecord(parsed)) {
          failAll(new Error(`Expected JSON object on stdout, got: ${line}. stderr: ${stderr}`))
          return
        }
        const waiter = waiters.shift()
        if (waiter) {
          clearTimeout(waiter.timer)
          waiter.resolve(parsed)
        } else {
          lineQueue.push(parsed)
        }
      })

      const nextJsonLine = (timeoutMs = 5_000): Promise<Record<string, unknown>> => {
        const queued = lineQueue.shift()
        if (queued !== undefined) {
          return Promise.resolve(queued)
        }
        if (fatalError !== undefined) {
          return Promise.reject(fatalError)
        }
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => {
            const idx = waiters.findIndex((w) => w.resolve === resolve)
            if (idx >= 0) waiters.splice(idx, 1)
            reject(new Error(`Timed out after ${timeoutMs}ms waiting for stdout JSON-RPC line. stderr: ${stderr}`))
          }, timeoutMs)
          waiters.push({ resolve, reject, timer })
        })
      }

      try {
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              clientInfo: { name: 'ios-e2e-raw-stdio', version: '1.0.0' },
            },
          })}\n`,
        )
        const initRes = await nextJsonLine(5_000)
        assert.equal(initRes.jsonrpc, '2.0')
        assert.equal(initRes.id, 1)
        assert.ok(isRecord(initRes.result) && isRecord(initRes.result.serverInfo))

        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`)
        child.stdin.write('{not-valid-jsonrpc\n')

        const parseErr = await nextJsonLine(5_000)
        assert.equal(parseErr.jsonrpc, '2.0')
        assert.equal(parseErr.id, null)
        assert.ok(isRecord(parseErr.error), `Expected JSON-RPC error object, got ${JSON.stringify(parseErr)}`)
        assert.equal(parseErr.error.code, -32700)
        assert.ok(typeof parseErr.error.message === 'string' && parseErr.error.message.length > 0)

        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: {} })}\n`)
        const pingRes = await nextJsonLine(5_000)
        assert.equal(pingRes.jsonrpc, '2.0')
        assert.equal(pingRes.id, 2)
        assert.equal(pingRes.error, undefined)
        assert.ok(isRecord(pingRes.result))
      } finally {
        closing = true
        failAll(new Error('Test cleanup'))
        rl.close()
        if (!child.stdin.destroyed) {
          child.stdin.end()
        }
        if (child.exitCode === null && child.signalCode === null) {
          await new Promise<void>((resolve) => {
            let killTimer: NodeJS.Timeout | undefined
            const termTimer = setTimeout(() => {
              if (child.exitCode === null && child.signalCode === null) {
                child.kill('SIGTERM')
              }
              killTimer = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                  child.kill('SIGKILL')
                }
                resolve()
              }, 2_000)
            }, 500)
            child.once('exit', () => {
              clearTimeout(termTimer)
              if (killTimer) clearTimeout(killTimer)
              resolve()
            })
          })
        }
        await env.cleanup()
      }
    })

    it('[F15] handles UNSUPPORTED_PLATFORM across all mutating/read tools when xcrun is stripped from PATH', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer(undefined, { stripXcrunFromPath: true })
      try {
        const calls: Array<[string, Record<string, unknown>]> = [
          ['ios_simulator_start', { udid: UDID_IPHONE_16_SHUTDOWN }],
          ['ios_simulator_stop', { udid: UDID_IPHONE_17_BOOTED }],
          ['ios_simulator_create', { name: 'New', deviceType: 'iPhone 17' }],
          ['ios_simulator_delete', { udid: UDID_IPHONE_16_SHUTDOWN }],
          ['ios_simulator_manage', { action: 'erase', udid: UDID_IPHONE_16_SHUTDOWN }],
        ]
        for (const [toolName, args] of calls) {
          const res = await client.callTool(toolName, args)
          assertToolError(res, 'UNSUPPORTED_PLATFORM')
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] maps COMMAND_FAILED on simctl timeout error', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer({
        faults: [
          {
            subcommand: 'list',
            once: true,
            exitCode: 124,
            stderr: 'xcrun simctl timed out after 30000ms',
          },
        ],
      })
      try {
        const res = await client.callTool('ios_simulator_list', {})
        assertToolError(res, 'COMMAND_FAILED')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] keeps MCP stdout strictly JSON-RPC clean across error and success storms', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const results = await Promise.all([
          client.callTool('ios_simulator_list', {}),
          client.callTool('ios_simulator_start', { udid: UDID_UNKNOWN }),
          client.callTool('ios_simulator_stop', { udid: UDID_IPHONE_16_SHUTDOWN }),
          client.callTool('ios_simulator_manage', { action: 'runtimes' }),
          client.callTool('ios_simulator_manage', {
            action: 'screenshot',
            udid: UDID_IPHONE_16_SHUTDOWN,
          }),
          client.callTool('ios_device_hub', {}),
        ])
        assert.equal(results[0].isError, false)
        assertToolError(results[1], 'INVALID_IDENTIFIER')
        assertToolError(results[2], 'INVALID_STATE')
        assert.equal(results[3].isError, false)
        assertToolError(results[4], 'INVALID_STATE')
        assert.equal(results[5].isError, false)
        assert.equal(client.getProtocolError(), undefined)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })
})
