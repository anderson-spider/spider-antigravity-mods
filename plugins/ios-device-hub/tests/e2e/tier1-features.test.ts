import assert from 'node:assert/strict'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { crc32 } from './fake-xcrun.ts'
import {
  createFakeSimEnv,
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
const UDID_IPHONE_17_PRO = '22222222-2222-4222-8222-222222222201'
const UDID_SHARED_IOS_26_5 = '22222222-2222-4222-8222-222222222202'
const UDID_IPAD_PRO = '22222222-2222-4222-8222-222222222203'
const UDID_IPHONE_18_PRO = '33333333-3333-4333-8333-333333333301'
const UDID_LEGACY_UNAVAILABLE = '44444444-4444-4444-8444-444444444401'

const RUNTIME_IOS_26_4 = 'com.apple.CoreSimulator.SimRuntime.iOS-26-4'
const RUNTIME_IOS_26_5 = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5'
const RUNTIME_IOS_27_0 = 'com.apple.CoreSimulator.SimRuntime.iOS-27-0'
const RUNTIME_IOS_18_0 = 'com.apple.CoreSimulator.SimRuntime.iOS-18-0'
const RUNTIME_WATCHOS_26_4 = 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4'

interface SimDeviceOut {
  udid: string
  name: string
  state: string
  runtime?: string
  runtimeIdentifier?: string
  deviceTypeIdentifier?: string
  isAvailable: boolean
  dataPathSize?: number
  logPathSize?: number
}

interface SimRuntimeOut {
  identifier: string
  name: string
  platform: string
  version: string
  buildversion: string
  isAvailable: boolean
  availabilityError?: string
  supportedArchitectures?: string[]
  supportedDeviceTypes?: Array<{ identifier: string; name: string; productFamily?: string }>
}

interface SimDeviceTypeOut {
  identifier: string
  name: string
  productFamily: string
  modelIdentifier?: string
  minRuntimeVersion?: number
  minRuntimeVersionString?: string
  maxRuntimeVersion?: number
  maxRuntimeVersionString?: string
}

interface ListCountsOut {
  total: number
  booted: number
  shutdown: number
  unavailable: number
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

interface ListStructured {
  devices: SimDeviceOut[]
  counts: ListCountsOut
  runtimes?: SimRuntimeOut[]
  deviceTypes?: SimDeviceTypeOut[]
}

interface StartStructured {
  device: SimDeviceOut
  alreadyBooted: boolean
  bootWaited: boolean
  guiOpened: boolean
}

interface StopStructured {
  stopped: SimDeviceOut[]
  alreadyShutdown: boolean
}

interface CreateStructured {
  device: SimDeviceOut
  udid: string
  name: string
  deviceType: string
  runtime: string
}

interface DeleteStructured {
  deleted: Array<{ udid: string; name?: string; runtime?: string }>
  wasBootedStopped?: boolean
}

interface ManageStructured {
  action?: string
  runtimes?: SimRuntimeOut[]
  deviceTypes?: SimDeviceTypeOut[]
  device?: SimDeviceOut
  mimeType?: string
  byteLength?: number
  pngBase64?: string
}

function extractImageBlockBase64(res: { content: Array<{ type: string; data?: unknown }> }): string {
  const block = res.content.find((c) => c.type === 'image')
  assert.ok(block !== undefined && typeof block.data === 'string' && block.data.length > 0, 'Expected image content block')
  return block.data
}

interface HubStructured {
  devices: SimDeviceOut[]
  runtimes: SimRuntimeOut[]
  deviceTypes: SimDeviceTypeOut[]
  counts: ListCountsOut
  prefs: HubPrefsOut
}

interface UiSnapshotStructured extends HubStructured {
  hostSupported: boolean
}

interface UiScreenshotStructured {
  udid: string
  mimeType: string
  pngBase64: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractPrefs(sc: Record<string, unknown> | undefined): HubPrefsOut {
  assert.ok(sc !== undefined, 'Expected structuredContent to be defined')
  const candidate = isRecord(sc.prefs) ? sc.prefs : sc
  assert.equal(typeof candidate.version, 'number', 'Expected prefs.version to be a number')
  assert.ok(Array.isArray(candidate.pinnedUdids), 'Expected prefs.pinnedUdids to be an array')
  assert.ok(isRecord(candidate.lastFilter), 'Expected prefs.lastFilter to be an object')
  return candidate as unknown as HubPrefsOut
}

function verifyValidPng(buf: Buffer): void {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.length >= 8 + 12 * 3, `PNG buffer too short: ${buf.length}`)
  assert.deepEqual(buf.subarray(0, 8), sig, 'Missing PNG 8-byte signature')

  const chunks: string[] = []
  let offset = 8
  while (offset < buf.length) {
    assert.ok(offset + 12 <= buf.length, `Truncated PNG chunk header at ${offset}`)
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const dataStart = offset + 8
    const dataEnd = dataStart + len
    assert.ok(dataEnd + 4 <= buf.length, `Truncated PNG chunk data for ${type}`)
    const expectedCrc = buf.readUInt32BE(dataEnd)
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd))
    assert.equal(actualCrc, expectedCrc, `Invalid CRC32 for chunk ${type}`)
    chunks.push(type)
    offset = dataEnd + 4
    if (type === 'IEND') break
  }

  assert.equal(offset, buf.length, 'Trailing bytes after IEND chunk')
  assert.equal(chunks[0], 'IHDR', 'PNG must start with IHDR chunk')
  assert.ok(chunks.includes('IDAT'), 'PNG must include IDAT chunk')
  assert.equal(chunks[chunks.length - 1], 'IEND', 'PNG must end with IEND chunk')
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

async function readPluginManifest(): Promise<{ name: string; version: string }> {
  const manifestPath = fileURLToPath(new URL('../../plugin.json', import.meta.url))
  const raw = await fsp.readFile(manifestPath, 'utf8')
  const parsed = JSON.parse(raw) as { name?: unknown; version?: unknown }
  assert.equal(typeof parsed.name, 'string')
  assert.equal(typeof parsed.version, 'string')
  return { name: parsed.name as string, version: parsed.version as string }
}

describe('Tier 1 — Core Feature Happy Paths (F01–F15)', () => {
  describe('[F01] List simulators (ios_simulator_list)', () => {
    it('[F01] lists all seeded simulators with accurate summary counts', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ListStructured>('ios_simulator_list', {})
        assert.equal(res.isError, false)
        assert.ok(res.structuredContent !== undefined)
        assert.equal(res.structuredContent.devices.length, 9)
        assert.deepEqual(res.structuredContent.counts, {
          total: 9,
          booted: 1,
          shutdown: 7,
          unavailable: 1,
        })
        assert.equal(res.structuredContent.runtimes, undefined)
        assert.equal(res.structuredContent.deviceTypes, undefined)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] filters simulators by state="Booted" and state="Creating"', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const bootedRes = await client.callTool<ListStructured>('ios_simulator_list', { state: 'Booted' })
        assert.equal(bootedRes.isError, false)
        assert.equal(bootedRes.structuredContent?.devices.length, 1)
        assert.equal(bootedRes.structuredContent?.devices[0]?.udid, UDID_IPHONE_17_BOOTED)
        assert.deepEqual(bootedRes.structuredContent?.counts, {
          total: 1,
          booted: 1,
          shutdown: 0,
          unavailable: 0,
        })

        const creatingRes = await client.callTool<ListStructured>('ios_simulator_list', { state: 'Creating' })
        assert.equal(creatingRes.isError, false)
        assert.equal(creatingRes.structuredContent?.devices.length, 1)
        assert.equal(creatingRes.structuredContent?.devices[0]?.udid, UDID_CREATING)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] filters simulators by runtime name, version, and full identifier', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const expectedUdids = [UDID_IPHONE_17_PRO, UDID_SHARED_IOS_26_5, UDID_IPAD_PRO].sort()
        for (const runtimeArg of ['iOS 26.5', '26.5', RUNTIME_IOS_26_5]) {
          const res = await client.callTool<ListStructured>('ios_simulator_list', { runtime: runtimeArg })
          assert.equal(res.isError, false)
          const actualUdids = (res.structuredContent?.devices ?? []).map((d) => d.udid).sort()
          assert.deepEqual(actualUdids, expectedUdids, `Mismatch for runtime=${runtimeArg}`)
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] filters simulators by availableOnly=true and platform="iOS"', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ListStructured>('ios_simulator_list', {
          availableOnly: true,
          platform: 'iOS',
        })
        assert.equal(res.isError, false)
        const devices = res.structuredContent?.devices ?? []
        assert.equal(devices.length, 8)
        assert.equal(res.structuredContent?.counts.unavailable, 0)
        assert.equal(
          devices.some((d) => d.udid === UDID_LEGACY_UNAVAILABLE),
          false,
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] filters simulators by case-insensitive query matching name and UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const byName = await client.callTool<ListStructured>('ios_simulator_list', { query: 'ipad' })
        assert.equal(byName.isError, false)
        assert.equal(byName.structuredContent?.devices.length, 1)
        assert.equal(byName.structuredContent?.devices[0]?.udid, UDID_IPAD_PRO)

        const byUdid = await client.callTool<ListStructured>('ios_simulator_list', {
          query: UDID_IPHONE_18_PRO.toLowerCase(),
        })
        assert.equal(byUdid.isError, false)
        assert.equal(byUdid.structuredContent?.devices.length, 1)
        assert.equal(byUdid.structuredContent?.devices[0]?.udid, UDID_IPHONE_18_PRO)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F01] includes runtimes and deviceTypes when includeRuntimes and includeDeviceTypes are true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ListStructured>('ios_simulator_list', {
          includeRuntimes: true,
          includeDeviceTypes: true,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.devices.length, 9)
        assert.equal(res.structuredContent?.runtimes?.length, 7)
        assert.equal(res.structuredContent?.deviceTypes?.length, 8)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F02] Start / boot simulator (ios_simulator_start)', () => {
    it('[F02] boots a Shutdown simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>('ios_simulator_start', {
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assert.equal(res.isError, false)
        const sc = res.structuredContent
        assert.ok(sc !== undefined)
        assert.equal(sc.alreadyBooted, false)
        assert.equal(sc.bootWaited, false)
        assert.equal(sc.guiOpened, false)
        assert.equal(sc.device.udid, UDID_IPHONE_16_SHUTDOWN)
        assert.ok(sc.device.state === 'Booting' || sc.device.state === 'Booted')

        const log = await env.getCommandLog()
        assert.ok(
          log.some(
            (entry) =>
              entry.tool === 'xcrun' &&
              entry.args[0] === 'simctl' &&
              entry.args[1] === 'boot' &&
              entry.args.includes(UDID_IPHONE_16_SHUTDOWN),
          ),
        )
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] boots a Shutdown simulator by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>('ios_simulator_start', {
          name: 'iPhone 17 Pro',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.alreadyBooted, false)
        assert.equal(res.structuredContent?.device.udid, UDID_IPHONE_17_PRO)
        assert.ok(
          res.structuredContent?.device.state === 'Booting' ||
            res.structuredContent?.device.state === 'Booted',
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] disambiguates duplicate name with runtime and passes arch', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>('ios_simulator_start', {
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.5',
          arch: 'x86_64',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device.udid, UDID_SHARED_IOS_26_5)

        const log = await env.getCommandLog()
        const bootEntry = log.find((e) => e.tool === 'xcrun' && e.args[1] === 'boot')
        assert.ok(bootEntry !== undefined)
        assert.ok(bootEntry.args.includes(UDID_SHARED_IOS_26_5))
        assert.ok(
          bootEntry.args.includes('--arch=x86_64') ||
            (bootEntry.args.includes('--arch') && bootEntry.args.includes('x86_64')),
          `Expected --arch x86_64 in args: ${JSON.stringify(bootEntry.args)}`,
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] waits for boot readiness and streams progress when waitForBoot=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>(
          'ios_simulator_start',
          { udid: UDID_IPHONE_17_PRO, waitForBoot: true },
          { progressToken: 'start-wait-progress' },
        )
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.bootWaited, true)
        assert.equal(res.structuredContent?.device.state, 'Booted')
        assert.ok(res.progressNotifications.length >= 1, 'Expected at least 1 progress notification')
        assert.ok(
          res.progressNotifications.every((n) => n.progressToken === 'start-wait-progress'),
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] opens Simulator GUI when openGui=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>('ios_simulator_start', {
          udid: UDID_IPHONE_16_SHUTDOWN,
          openGui: true,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.guiOpened, true)

        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.app, 'Simulator')
        assert.equal(openCalls[0]?.udid, UDID_IPHONE_16_SHUTDOWN)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] succeeds idempotently on already-Booted simulator when ignoreIfBooted=true and opens GUI if requested', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>('ios_simulator_start', {
          udid: UDID_IPHONE_17_BOOTED,
          ignoreIfBooted: true,
          openGui: true,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.alreadyBooted, true)
        assert.equal(res.structuredContent?.bootWaited, false)
        assert.equal(res.structuredContent?.guiOpened, true)
        assert.equal(res.structuredContent?.device.udid, UDID_IPHONE_17_BOOTED)

        const log = await env.getCommandLog()
        assert.equal(
          log.some((e) => e.tool === 'xcrun' && e.args[1] === 'boot'),
          false,
        )
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.udid, UDID_IPHONE_17_BOOTED)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F02] runs bootstatus when Booted simulator is started with ignoreIfBooted=true and waitForBoot=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StartStructured>('ios_simulator_start', {
          udid: UDID_IPHONE_17_BOOTED,
          ignoreIfBooted: true,
          waitForBoot: true,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.alreadyBooted, true)
        assert.equal(res.structuredContent?.bootWaited, true)
        const log = await env.getCommandLog()
        assert.ok(
          log.some((e) => e.tool === 'xcrun' && e.args[1] === 'bootstatus' && e.args.includes(UDID_IPHONE_17_BOOTED)),
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F03] Stop / shutdown simulator (ios_simulator_stop)', () => {
    it('[F03] stops a Booted simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StopStructured>('ios_simulator_stop', {
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.alreadyShutdown, false)
        assert.equal(res.structuredContent?.stopped.length, 1)
        assert.equal(res.structuredContent?.stopped[0]?.udid, UDID_IPHONE_17_BOOTED)
        assert.equal(res.structuredContent?.stopped[0]?.state, 'Shutdown')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] stops a Booted simulator by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StopStructured>('ios_simulator_stop', {
          name: 'iPhone 17',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.alreadyShutdown, false)
        assert.equal(res.structuredContent?.stopped.length, 1)
        assert.equal(res.structuredContent?.stopped[0]?.udid, UDID_IPHONE_17_BOOTED)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] stops duplicate-named Booted simulator using runtime disambiguation', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_SHARED_IOS_26_4, 'Booted')
        await setDeviceState(env, UDID_SHARED_IOS_26_5, 'Booted')

        const res = await client.callTool<StopStructured>('ios_simulator_stop', {
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.4',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.stopped.length, 1)
        assert.equal(res.structuredContent?.stopped[0]?.udid, UDID_SHARED_IOS_26_4)

        const list = await client.callTool<ListStructured>('ios_simulator_list', { state: 'Booted' })
        const bootedUdids = (list.structuredContent?.devices ?? []).map((d) => d.udid)
        assert.ok(bootedUdids.includes(UDID_SHARED_IOS_26_5))
        assert.equal(bootedUdids.includes(UDID_SHARED_IOS_26_4), false)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] stops all booted simulators and runtime-scoped subset with all=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_IPHONE_17_PRO, 'Booted')

        const scoped = await client.callTool<StopStructured>('ios_simulator_stop', {
          all: true,
          runtime: 'iOS 26.5',
        })
        assert.equal(scoped.isError, false)
        assert.deepEqual(
          (scoped.structuredContent?.stopped ?? []).map((d) => d.udid),
          [UDID_IPHONE_17_PRO],
        )

        const remaining = await client.callTool<ListStructured>('ios_simulator_list', { state: 'Booted' })
        assert.deepEqual(
          (remaining.structuredContent?.devices ?? []).map((d) => d.udid),
          [UDID_IPHONE_17_BOOTED],
        )

        const allRes = await client.callTool<StopStructured>('ios_simulator_stop', { all: true })
        assert.equal(allRes.isError, false)
        assert.deepEqual(
          (allRes.structuredContent?.stopped ?? []).map((d) => d.udid),
          [UDID_IPHONE_17_BOOTED],
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F03] returns alreadyShutdown=true without error when ignoreIfShutdown=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<StopStructured>('ios_simulator_stop', {
          udid: UDID_IPHONE_16_SHUTDOWN,
          ignoreIfShutdown: true,
        })
        assert.equal(res.isError, false)
        assert.deepEqual(res.structuredContent?.stopped, [])
        assert.equal(res.structuredContent?.alreadyShutdown, true)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F04] Create simulator (ios_simulator_create)', () => {
    it('[F04] creates iOS simulator with default newest compatible available runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<CreateStructured>('ios_simulator_create', {
          name: 'My New iPhone',
          deviceType: 'iPhone 17',
        })
        assert.equal(res.isError, false)
        const sc = res.structuredContent
        assert.ok(sc !== undefined)
        assert.match(sc.udid, /^[0-9A-F-]{36}$/i)
        assert.equal(sc.name, 'My New iPhone')
        assert.equal(sc.deviceType, 'com.apple.CoreSimulator.SimDeviceType.iPhone-17')
        assert.equal(sc.runtime, RUNTIME_IOS_27_0)
        assert.equal(sc.device.state, 'Shutdown')

        const state = await env.getState()
        const persisted = (state.devices[RUNTIME_IOS_27_0] ?? []).find((d) => d.udid === sc.udid)
        assert.ok(persisted !== undefined)
        assert.equal(persisted.name, 'My New iPhone')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] creates simulator using full deviceType identifier and explicit runtime name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<CreateStructured>('ios_simulator_create', {
          name: 'Legacy Runner',
          deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
          runtime: 'iOS 26.4',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.runtime, RUNTIME_IOS_26_4)
        assert.equal(res.structuredContent?.deviceType, 'com.apple.CoreSimulator.SimDeviceType.iPhone-16')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] creates simulator using full runtime identifier', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<CreateStructured>('ios_simulator_create', {
          name: 'iOS 26.5 Pad',
          deviceType: 'iPad Pro 13-inch (M4)',
          runtime: RUNTIME_IOS_26_5,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.runtime, RUNTIME_IOS_26_5)
        assert.equal(
          res.structuredContent?.deviceType,
          'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB',
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] creates non-iOS simulator selecting matching platform default runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<CreateStructured>('ios_simulator_create', {
          name: 'Watch Test',
          deviceType: 'Apple Watch Series 11 (46mm)',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.runtime, RUNTIME_WATCHOS_26_4)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F04] creates duplicate simulator when allowDuplicateName=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<CreateStructured>('ios_simulator_create', {
          name: 'Shared Test iPhone',
          deviceType: 'iPhone 17',
          runtime: 'iOS 26.4',
          allowDuplicateName: true,
        })
        assert.equal(res.isError, false)
        assert.ok(res.structuredContent !== undefined)
        assert.notEqual(res.structuredContent.udid, UDID_SHARED_IOS_26_4)
        assert.equal(res.structuredContent.name, 'Shared Test iPhone')
        assert.equal(res.structuredContent.runtime, RUNTIME_IOS_26_4)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F05] Delete / remove simulator (ios_simulator_delete)', () => {
    it('[F05] deletes a Shutdown simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.deleted.length, 1)
        assert.equal(res.structuredContent?.deleted[0]?.udid, UDID_IPHONE_16_SHUTDOWN)
        assert.equal(Boolean(res.structuredContent?.wasBootedStopped), false)

        const state = await env.getState()
        const allUdids = Object.values(state.devices).flat().map((d) => d.udid)
        assert.equal(allUdids.includes(UDID_IPHONE_16_SHUTDOWN), false)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] deletes a Shutdown simulator by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          name: 'iPhone 17 Pro',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.deleted.length, 1)
        assert.equal(res.structuredContent?.deleted[0]?.udid, UDID_IPHONE_17_PRO)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] deletes duplicate-named simulator using runtime disambiguation', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.4',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.deleted.length, 1)
        assert.equal(res.structuredContent?.deleted[0]?.udid, UDID_SHARED_IOS_26_4)

        const state = await env.getState()
        const allUdids = Object.values(state.devices).flat().map((d) => d.udid)
        assert.equal(allUdids.includes(UDID_SHARED_IOS_26_4), false)
        assert.equal(allUdids.includes(UDID_SHARED_IOS_26_5), true)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] deletes all unavailable simulators with unavailable=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          unavailable: true,
        })
        assert.equal(res.isError, false)
        assert.ok(
          (res.structuredContent?.deleted ?? []).some((d) => d.udid === UDID_LEGACY_UNAVAILABLE),
        )
        assert.equal(Boolean(res.structuredContent?.wasBootedStopped), false)

        const state = await env.getState()
        const remaining = Object.values(state.devices).flat()
        assert.ok(remaining.every((d) => d.isAvailable))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F05] shuts down and deletes a Booted simulator when force=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          udid: UDID_IPHONE_17_BOOTED,
          force: true,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.wasBootedStopped, true)
        assert.equal(res.structuredContent?.deleted[0]?.udid, UDID_IPHONE_17_BOOTED)

        const log = await env.getCommandLog()
        const shutdownIdx = log.findIndex(
          (e) => e.tool === 'xcrun' && e.args[1] === 'shutdown' && e.args.includes(UDID_IPHONE_17_BOOTED),
        )
        const deleteIdx = log.findIndex(
          (e) => e.tool === 'xcrun' && e.args[1] === 'delete' && e.args.includes(UDID_IPHONE_17_BOOTED),
        )
        assert.ok(shutdownIdx >= 0, 'Expected shutdown before delete')
        assert.ok(deleteIdx > shutdownIdx, 'Expected delete after shutdown')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F06] Discovery: runtimes (ios_simulator_manage runtimes)', () => {
    it('[F06] lists all installed runtimes when availableOnly is omitted', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
        })
        assert.equal(res.isError, false)
        const runtimes = res.structuredContent?.runtimes ?? []
        assert.equal(runtimes.length, 7)
        assert.ok(runtimes.some((r) => r.identifier === RUNTIME_IOS_26_4 && r.isAvailable))
        assert.ok(runtimes.some((r) => r.identifier === RUNTIME_IOS_18_0 && !r.isAvailable))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] filters to available runtimes when availableOnly=true', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
          availableOnly: true,
        })
        assert.equal(res.isError, false)
        const runtimes = res.structuredContent?.runtimes ?? []
        assert.equal(runtimes.length, 6)
        assert.ok(runtimes.every((r) => r.isAvailable))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] exposes runtime platform, version, buildversion, and supportedArchitectures', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
        })
        assert.equal(res.isError, false)
        const ios265 = (res.structuredContent?.runtimes ?? []).find(
          (r) => r.identifier === RUNTIME_IOS_26_5,
        )
        assert.ok(ios265 !== undefined)
        assert.equal(ios265.platform, 'iOS')
        assert.equal(ios265.version, '26.5')
        assert.equal(ios265.buildversion, '23F101')
        assert.deepEqual(ios265.supportedArchitectures, ['arm64', 'x86_64'])
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] exposes supportedDeviceTypes per runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
        })
        assert.equal(res.isError, false)
        const runtimes = res.structuredContent?.runtimes ?? []
        const ios270 = runtimes.find((r) => r.identifier === RUNTIME_IOS_27_0)
        const ios264 = runtimes.find((r) => r.identifier === RUNTIME_IOS_26_4)
        assert.ok(ios270 !== undefined && ios264 !== undefined)
        assert.ok(
          (ios270.supportedDeviceTypes ?? []).some((dt) => dt.name === 'iPhone 18 Pro'),
        )
        assert.equal(
          (ios264.supportedDeviceTypes ?? []).some((dt) => dt.name === 'iPhone 18 Pro'),
          false,
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F06] preserves availabilityError on unavailable runtimes', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'runtimes',
          availableOnly: false,
        })
        assert.equal(res.isError, false)
        const ios180 = (res.structuredContent?.runtimes ?? []).find(
          (r) => r.identifier === RUNTIME_IOS_18_0,
        )
        assert.ok(ios180 !== undefined)
        assert.equal(ios180.isAvailable, false)
        assert.equal(ios180.availabilityError, 'runtime profile not found')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F07] Discovery: device types (ios_simulator_manage devicetypes)', () => {
    it('[F07] lists all seeded device types', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.deviceTypes?.length, 8)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] covers all Apple product families (iPhone, iPad, Apple Watch, Apple TV, Apple Vision)', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(res.isError, false)
        const families = new Set((res.structuredContent?.deviceTypes ?? []).map((dt) => dt.productFamily))
        assert.deepEqual(
          [...families].sort(),
          ['Apple TV', 'Apple Vision', 'Apple Watch', 'iPad', 'iPhone'],
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] exposes minRuntimeVersion and maxRuntimeVersion bounds', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(res.isError, false)
        const iphone18Pro = (res.structuredContent?.deviceTypes ?? []).find(
          (dt) => dt.name === 'iPhone 18 Pro',
        )
        assert.ok(iphone18Pro !== undefined)
        assert.equal(iphone18Pro.minRuntimeVersionString, '27.0.0')
        assert.ok(typeof iphone18Pro.minRuntimeVersion === 'number' && iphone18Pro.minRuntimeVersion > 0)
        assert.ok(typeof iphone18Pro.maxRuntimeVersion === 'number' && iphone18Pro.maxRuntimeVersion >= iphone18Pro.minRuntimeVersion)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] exposes identifier, name, and modelIdentifier fields', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(res.isError, false)
        const ipad = (res.structuredContent?.deviceTypes ?? []).find(
          (dt) => dt.name === 'iPad Pro 13-inch (M4)',
        )
        assert.ok(ipad !== undefined)
        assert.equal(ipad.identifier, 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB')
        assert.equal(ipad.modelIdentifier, 'iPad16,5')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F07] reflects dynamically added custom device types in state', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const current = await env.getState()
        current.devicetypes.push({
          productFamily: 'iPhone',
          bundlePath: '/Library/Developer/CoreSimulator/Profiles/DeviceTypes/iPhone-SE-4.simdevicetype',
          maxRuntimeVersion: 4294967295,
          maxRuntimeVersionString: '65535.255.255',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-SE-4',
          modelIdentifier: 'iPhone17,9',
          minRuntimeVersionString: '26.0.0',
          minRuntimeVersion: 1703936,
          name: 'iPhone SE (4th generation)',
        })
        await env.setState({ devicetypes: current.devicetypes })

        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(res.isError, false)
        const deviceTypes = res.structuredContent?.deviceTypes ?? []
        assert.equal(deviceTypes.length, 9)
        assert.ok(
          deviceTypes.some((dt) => dt.identifier === 'com.apple.CoreSimulator.SimDeviceType.iPhone-SE-4'),
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F08] Wait / boot readiness (ios_simulator_manage bootstatus)', () => {
    it('[F08] waits for Booting simulator by UDID and transitions to Booted', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const bootingUdid = '55555555-5555-4555-8555-555555555501'
        const state = await env.getState()
        const list = state.devices[RUNTIME_IOS_26_4] ?? []
        list.push({
          udid: bootingUdid,
          name: 'Booting Runner',
          state: 'Booting',
          deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
          isAvailable: true,
          dataPath: `/tmp/sim/${bootingUdid}/data`,
          dataPathSize: 1024,
          logPath: `/tmp/sim/${bootingUdid}/log`,
          logPathSize: 256,
        })
        state.devices[RUNTIME_IOS_26_4] = list
        await env.setState({ devices: state.devices })

        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'bootstatus',
          udid: bootingUdid,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, bootingUdid)
        assert.equal(res.structuredContent?.device?.state, 'Booted')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] emits MCP notifications/progress events during bootstatus', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>(
          'ios_simulator_manage',
          { action: 'bootstatus', udid: UDID_IPHONE_17_BOOTED },
          { progressToken: 'bootstatus-stream-1' },
        )
        assert.equal(res.isError, false)
        assert.ok(res.progressNotifications.length >= 1, 'Expected >= 1 progress notification')
        for (let i = 1; i < res.progressNotifications.length; i += 1) {
          const prev = res.progressNotifications[i - 1]
          const curr = res.progressNotifications[i]
          if (prev && curr) {
            assert.ok(curr.progress >= prev.progress, 'Expected monotonic progress values')
          }
        }
        assert.ok(res.progressNotifications.some((n) => typeof n.message === 'string' && n.message.length > 0))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] completes cleanly on already-Booted simulator by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'bootstatus',
          name: 'iPhone 17',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_IPHONE_17_BOOTED)
        assert.equal(res.structuredContent?.device?.state, 'Booted')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] resolves duplicate name with runtime filter on bootstatus', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_SHARED_IOS_26_4, 'Booting')
        await setDeviceState(env, UDID_SHARED_IOS_26_5, 'Booting')

        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'bootstatus',
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.5',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_SHARED_IOS_26_5)
        assert.equal(res.structuredContent?.device?.state, 'Booted')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F08] succeeds when client omits progressToken (progressToken: false)', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>(
          'ios_simulator_manage',
          { action: 'bootstatus', udid: UDID_IPHONE_17_BOOTED },
          { progressToken: false },
        )
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.state, 'Booted')
        assert.equal(res.progressNotifications.length, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F09] Erase simulator (ios_simulator_manage erase)', () => {
    it('[F09] erases a Shutdown simulator by UDID and resets data/log sizes', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'erase',
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_IPHONE_16_SHUTDOWN)
        assert.equal(res.structuredContent?.device?.state, 'Shutdown')
        assert.equal(res.structuredContent?.device?.dataPathSize, 0)
        assert.equal(res.structuredContent?.device?.logPathSize, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] erases a Shutdown simulator by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'erase',
          name: 'iPad Pro 13-inch (M4)',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_IPAD_PRO)
        assert.equal(res.structuredContent?.device?.dataPathSize, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] erases duplicate-named simulator with runtime disambiguation', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'erase',
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.5',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_SHARED_IOS_26_5)

        const log = await env.getCommandLog()
        assert.ok(
          log.some(
            (e) =>
              e.tool === 'xcrun' &&
              e.args[1] === 'erase' &&
              e.args.includes(UDID_SHARED_IOS_26_5),
          ),
        )
        const state = await env.getState()
        const untouched = (state.devices[RUNTIME_IOS_26_4] ?? []).find(
          (d) => d.udid === UDID_SHARED_IOS_26_4,
        )
        assert.equal(untouched?.dataPathSize, 128_000_000)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] supports stop followed by erase on previously Booted simulator', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const stopRes = await client.callTool<StopStructured>('ios_simulator_stop', {
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(stopRes.isError, false)

        const eraseRes = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'erase',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(eraseRes.isError, false)
        assert.equal(eraseRes.structuredContent?.device?.dataPathSize, 0)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F09] preserves simulator identity, UDID, name, and availability after erase', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const beforeList = await client.callTool<ListStructured>('ios_simulator_list', {
          query: UDID_IPHONE_16_SHUTDOWN,
        })
        const before = beforeList.structuredContent?.devices[0]
        assert.ok(before !== undefined)

        const eraseRes = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'erase',
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assert.equal(eraseRes.isError, false)
        const after = eraseRes.structuredContent?.device
        assert.ok(after !== undefined)
        assert.equal(after.udid, before.udid)
        assert.equal(after.name, before.name)
        assert.equal(after.isAvailable, before.isAvailable)
        assert.equal(after.deviceTypeIdentifier, before.deviceTypeIdentifier)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F10] Rename simulator (ios_simulator_manage rename)', () => {
    it('[F10] renames a Shutdown simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'rename',
          udid: UDID_IPHONE_16_SHUTDOWN,
          newName: 'QA iPhone 16',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.name, 'QA iPhone 16')

        const list = await client.callTool<ListStructured>('ios_simulator_list', {
          query: UDID_IPHONE_16_SHUTDOWN,
        })
        assert.equal(list.structuredContent?.devices[0]?.name, 'QA iPhone 16')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] renames a Booted simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'rename',
          udid: UDID_IPHONE_17_BOOTED,
          newName: 'Active iPhone 17',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.name, 'Active iPhone 17')
        assert.equal(res.structuredContent?.device?.state, 'Booted')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] renames by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'rename',
          name: 'iPhone 17 Pro',
          newName: 'Golden Pro',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_IPHONE_17_PRO)
        assert.equal(res.structuredContent?.device?.name, 'Golden Pro')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] disambiguates duplicate name with runtime when renaming', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'rename',
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.4',
          newName: 'iOS 26.4 Shared',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_SHARED_IOS_26_4)

        const state = await env.getState()
        const dev264 = (state.devices[RUNTIME_IOS_26_4] ?? []).find((d) => d.udid === UDID_SHARED_IOS_26_4)
        const dev265 = (state.devices[RUNTIME_IOS_26_5] ?? []).find((d) => d.udid === UDID_SHARED_IOS_26_5)
        assert.equal(dev264?.name, 'iOS 26.4 Shared')
        assert.equal(dev265?.name, 'Shared Test iPhone')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F10] trims surrounding whitespace from newName', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'rename',
          udid: UDID_IPHONE_16_SHUTDOWN,
          newName: '  Trimmed Name  ',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.name, 'Trimmed Name')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F11] Open Simulator GUI (ios_simulator_manage open_gui)', () => {
    it('[F11] opens Simulator.app without target device', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'open_gui',
        })
        assert.equal(res.isError, false)
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.app, 'Simulator')
        assert.equal(openCalls[0]?.udid, undefined)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] opens Simulator.app focused on Booted device by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'open_gui',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_IPHONE_17_BOOTED)
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.app, 'Simulator')
        assert.equal(openCalls[0]?.udid, UDID_IPHONE_17_BOOTED)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] opens Simulator.app targeting device by unambiguous name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'open_gui',
          name: 'iPhone 16',
        })
        assert.equal(res.isError, false)
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.udid, UDID_IPHONE_16_SHUTDOWN)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] opens Simulator.app targeting duplicate name disambiguated by runtime', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'open_gui',
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.5',
        })
        assert.equal(res.isError, false)
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.udid, UDID_SHARED_IOS_26_5)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F11] handles lowercase UDID normalization cleanly in open_gui', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'open_gui',
          udid: UDID_IPHONE_17_BOOTED.toLowerCase(),
        })
        assert.equal(res.isError, false)
        const openCalls = await env.getOpenCalls()
        assert.equal(openCalls.length, 1)
        assert.equal(openCalls[0]?.udid, UDID_IPHONE_17_BOOTED)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F12] Headless screenshot (ios_simulator_manage screenshot)', () => {
    it('[F12] captures valid base64 PNG from Booted simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.mimeType, 'image/png')
        assert.equal(res.structuredContent?.pngBase64, undefined)
        assert.ok(typeof res.structuredContent?.byteLength === 'number' && res.structuredContent.byteLength >= 8)
        const pngBuf = Buffer.from(extractImageBlockBase64(res), 'base64')
        verifyValidPng(pngBuf)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] captures screenshot by unambiguous simulator name', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'screenshot',
          name: 'iPhone 17',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_IPHONE_17_BOOTED)
        assert.equal(res.structuredContent?.mimeType, 'image/png')
        assert.equal(res.structuredContent?.pngBase64, undefined)
        verifyValidPng(Buffer.from(extractImageBlockBase64(res), 'base64'))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] captures screenshot using duplicate name + runtime disambiguation', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        await setDeviceState(env, UDID_SHARED_IOS_26_5, 'Booted')
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'screenshot',
          name: 'Shared Test iPhone',
          runtime: 'iOS 26.5',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.device?.udid, UDID_SHARED_IOS_26_5)
        assert.equal(res.structuredContent?.pngBase64, undefined)
        verifyValidPng(Buffer.from(extractImageBlockBase64(res), 'base64'))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] passes concrete temp file path (never "-") to simctl io screenshot and cleans up temp file', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
          action: 'screenshot',
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(res.isError, false)

        const log = await env.getCommandLog()
        const ioEntry = log.find((e) => e.tool === 'xcrun' && e.args[1] === 'io')
        assert.ok(ioEntry !== undefined, 'Expected simctl io call in commandLog')
        assert.equal(ioEntry.args.includes('-'), false, 'Screenshot must never pass literal "-"')
        const outPath = ioEntry.args[ioEntry.args.length - 1]
        assert.ok(outPath !== undefined && path.isAbsolute(outPath), `Expected absolute path, got ${String(outPath)}`)
        assert.ok(outPath.endsWith('.png'), `Expected .png path, got ${outPath}`)
        assert.equal(fs.existsSync(outPath), false, `Temp screenshot file still exists: ${outPath}`)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F12] supports sequential screenshots without path collisions or leftover files', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        for (let i = 0; i < 3; i += 1) {
          const res = await client.callTool<ManageStructured>('ios_simulator_manage', {
            action: 'screenshot',
            udid: UDID_IPHONE_17_BOOTED,
          })
          assert.equal(res.isError, false)
          assert.equal(res.structuredContent?.mimeType, 'image/png')
          assert.equal(res.structuredContent?.pngBase64, undefined)
          verifyValidPng(Buffer.from(extractImageBlockBase64(res), 'base64'))
        }

        const log = await env.getCommandLog()
        const ioPaths = log
          .filter((e) => e.tool === 'xcrun' && e.args[1] === 'io')
          .map((e) => e.args[e.args.length - 1])
          .filter((p): p is string => typeof p === 'string')
        assert.equal(ioPaths.length, 3)
        assert.equal(new Set(ioPaths).size, 3, 'Expected distinct temp paths across screenshots')
        for (const p of ioPaths) {
          assert.equal(fs.existsSync(p), false, `Leftover screenshot temp file: ${p}`)
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F13] Hub entrypoint & UI resource (ios_device_hub, ui://ios-device-hub/app.html)', () => {
    it('[F13] advertises ios_device_hub _meta.ui.resourceUri and Antigravity aux_pane + global entrypoints', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const tools = await client.listTools()
        const hub = tools.find((tool) => tool.name === 'ios_device_hub')
        assert.ok(hub !== undefined, 'Expected ios_device_hub in tools/list')
        assert.ok(isRecord(hub._meta), 'Expected _meta on ios_device_hub')
        assert.ok(isRecord(hub._meta.ui), 'Expected _meta.ui on ios_device_hub')
        assert.equal(hub._meta.ui.resourceUri, 'ui://ios-device-hub/app.html')

        const agyUi = hub._meta['com.google.antigravity/ui']
        assert.ok(isRecord(agyUi), 'Expected com.google.antigravity/ui metadata')
        assert.ok(Array.isArray(agyUi.entrypoints), 'Expected entrypoints array')
        const entrypoints = agyUi.entrypoints.filter(isRecord)
        assert.ok(
          entrypoints.some((ep) => ep.type === 'aux_pane' && ep.title === 'iOS Device Hub'),
          'Expected aux_pane entrypoint',
        )
        assert.ok(
          entrypoints.some((ep) => ep.type === 'global' && ep.title === 'iOS Device Hub'),
          'Expected global entrypoint',
        )
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] lists and reads ui://ios-device-hub/app.html with MIME text/html;profile=mcp-app', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const resources = await client.listResources()
        const appRes = resources.find((r) => r.uri === 'ui://ios-device-hub/app.html')
        assert.ok(appRes !== undefined, 'Expected ui://ios-device-hub/app.html in resources/list')
        assert.equal(appRes.mimeType, 'text/html;profile=mcp-app')

        const contents = await client.readResource('ui://ios-device-hub/app.html')
        assert.ok(contents.length >= 1)
        const first = contents[0]
        assert.ok(first !== undefined)
        assert.equal(first.uri, 'ui://ios-device-hub/app.html')
        assert.equal(first.mimeType, 'text/html;profile=mcp-app')
        assert.equal(typeof first.text, 'string')
        assert.match(first.text ?? '', /<!doctype html|<html/i)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] returns full hub payload (devices, runtimes, deviceTypes, counts, prefs) on ios_device_hub', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<HubStructured>('ios_device_hub', {})
        assert.equal(res.isError, false)
        const sc = res.structuredContent
        assert.ok(sc !== undefined)
        assert.equal(sc.devices.length, 9)
        assert.equal(sc.runtimes.length, 7)
        assert.equal(sc.deviceTypes.length, 8)
        assert.deepEqual(sc.counts, { total: 9, booted: 1, shutdown: 7, unavailable: 1 })
        assert.deepEqual(sc.prefs, { version: 1, pinnedUdids: [], lastFilter: {} })
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] applies optional query, state, and runtime filters on ios_device_hub', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<HubStructured>('ios_device_hub', {
          state: 'Shutdown',
          runtime: 'iOS 26.5',
          query: 'Pro',
        })
        assert.equal(res.isError, false)
        const sc = res.structuredContent
        assert.ok(sc !== undefined)
        const udids = sc.devices.map((d) => d.udid).sort()
        assert.deepEqual(udids, [UDID_IPHONE_17_PRO, UDID_IPAD_PRO].sort())
        assert.equal(sc.counts.total, 2)
        assert.equal(sc.runtimes.length, 7)
        assert.equal(sc.deviceTypes.length, 8)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F13] reflects persisted prefs in ios_device_hub response', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const upd = await client.callTool('ios_ui_prefs_update', {
          pinnedUdids: [UDID_IPHONE_17_BOOTED],
          defaultRuntime: 'iOS 26.5',
          lastFilter: { state: 'Booted', runtime: 'iOS 26.5', query: '17' },
        })
        assert.equal(upd.isError, false)

        const hubRes = await client.callTool<HubStructured>('ios_device_hub', {})
        assert.equal(hubRes.isError, false)
        assert.deepEqual(hubRes.structuredContent?.prefs.pinnedUdids, [UDID_IPHONE_17_BOOTED])
        assert.equal(hubRes.structuredContent?.prefs.defaultRuntime, 'iOS 26.5')
        assert.deepEqual(hubRes.structuredContent?.prefs.lastFilter, {
          state: 'Booted',
          runtime: 'iOS 26.5',
          query: '17',
        })
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F14] App-only UI tools (ios_ui_snapshot, ios_ui_prefs_update, ios_ui_screenshot)', () => {
    it('[F14] marks all three ios_ui_* tools with _meta.ui.visibility=["app"] in tools/list', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const tools = await client.listTools()
        const appTools = ['ios_ui_snapshot', 'ios_ui_prefs_update', 'ios_ui_screenshot']
        for (const name of appTools) {
          const tool = tools.find((item) => item.name === name)
          assert.ok(tool !== undefined, `Missing ${name} in tools/list`)
          assert.ok(isRecord(tool._meta) && isRecord(tool._meta.ui), `Missing _meta.ui on ${name}`)
          assert.deepEqual(tool._meta.ui.visibility, ['app'])
        }

        const modelTools = tools.filter((item) => !appTools.includes(item.name))
        assert.equal(modelTools.length, 7)
        for (const tool of modelTools) {
          const uiMeta = isRecord(tool._meta) && isRecord(tool._meta.ui) ? tool._meta.ui : undefined
          assert.notDeepEqual(uiMeta?.visibility, ['app'])
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_snapshot returns snapshot, prefs, and hostSupported matching host platform', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(res.isError, false)
        const sc = res.structuredContent
        assert.ok(sc !== undefined)
        assert.equal(sc.devices.length, 9)
        assert.equal(sc.runtimes.length, 7)
        assert.equal(sc.deviceTypes.length, 8)
        assert.equal(sc.counts.total, 9)
        assert.equal(sc.hostSupported, process.platform === 'darwin')
        assert.equal(sc.prefs.version, 1)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_snapshot supports query/state/runtime filtering', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {
          state: 'Booted',
          runtime: 'iOS 26.4',
          query: 'iPhone',
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.devices.length, 1)
        assert.equal(res.structuredContent?.devices[0]?.udid, UDID_IPHONE_17_BOOTED)
        assert.equal(res.structuredContent?.counts.total, 1)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_prefs_update persists pinnedUdids, defaultRuntime, and lastFilter across server restart', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const env = await createFakeSimEnv()
      let client: McpClient | undefined
      let restarted: McpClient | undefined
      try {
        client = await startMcpServer({ env })
        await client.initialize()

        const upd = await client.callTool('ios_ui_prefs_update', {
          pinnedUdids: [UDID_IPHONE_17_BOOTED],
          defaultRuntime: 'iOS 26.5',
          lastFilter: { state: 'Booted', runtime: 'iOS 26.5', query: '17' },
        })
        assert.equal(upd.isError, false)
        const updatedPrefs = extractPrefs(upd.structuredContent)
        assert.deepEqual(updatedPrefs.pinnedUdids, [UDID_IPHONE_17_BOOTED])
        assert.equal(updatedPrefs.defaultRuntime, 'iOS 26.5')
        assert.deepEqual(updatedPrefs.lastFilter, {
          state: 'Booted',
          runtime: 'iOS 26.5',
          query: '17',
        })

        await client.close()
        client = undefined

        restarted = await startMcpServer({ env })
        await restarted.initialize()
        const snap = await restarted.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        assert.deepEqual(snap.structuredContent?.prefs.pinnedUdids, [UDID_IPHONE_17_BOOTED])
        assert.equal(snap.structuredContent?.prefs.defaultRuntime, 'iOS 26.5')
        assert.deepEqual(snap.structuredContent?.prefs.lastFilter, {
          state: 'Booted',
          runtime: 'iOS 26.5',
          query: '17',
        })
      } finally {
        await restarted?.close()
        await client?.close()
        await env.cleanup()
      }
    })

    it('[F14] ios_ui_screenshot captures PNG for Booted simulator by UDID', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const res = await client.callTool<UiScreenshotStructured>('ios_ui_screenshot', {
          udid: UDID_IPHONE_17_BOOTED,
        })
        assert.equal(res.isError, false)
        assert.equal(res.structuredContent?.udid, UDID_IPHONE_17_BOOTED)
        assert.equal(res.structuredContent?.mimeType, 'image/png')
        verifyValidPng(Buffer.from(res.structuredContent?.pngBase64 ?? '', 'base64'))

        const log = await env.getCommandLog()
        const ioEntry = log.find((e) => e.tool === 'xcrun' && e.args[1] === 'io')
        assert.ok(ioEntry !== undefined)
        assert.equal(ioEntry.args.includes('-'), false)
        const outPath = ioEntry.args[ioEntry.args.length - 1]
        assert.ok(outPath !== undefined && !fs.existsSync(outPath))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F14] deleting a pinned simulator via ios_simulator_delete automatically unpins it from prefs', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const pin = await client.callTool('ios_ui_prefs_update', {
          pinnedUdids: [UDID_IPHONE_17_BOOTED, UDID_IPHONE_16_SHUTDOWN],
        })
        assert.equal(pin.isError, false)

        const del = await client.callTool<DeleteStructured>('ios_simulator_delete', {
          udid: UDID_IPHONE_16_SHUTDOWN,
        })
        assert.equal(del.isError, false)

        const snap = await client.callTool<UiSnapshotStructured>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        assert.deepEqual(snap.structuredContent?.prefs.pinnedUdids, [UDID_IPHONE_17_BOOTED])
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })

  describe('[F15] Error taxonomy, concurrency & MCP protocol resilience', () => {
    it('[F15] initialize returns serverInfo matching plugin.json name and version', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const env = await createFakeSimEnv()
      let client: McpClient | undefined
      try {
        const manifest = await readPluginManifest()
        client = await startMcpServer({ env })
        const init = await client.initialize()
        assert.equal(init.serverInfo.name, manifest.name)
        assert.equal(init.serverInfo.version, manifest.version)
        assert.ok(isRecord(init.capabilities))
      } finally {
        await client?.close()
        await env.cleanup()
      }
    })

    it('[F15] tools/list exposes all 10 contracted tools with valid object inputSchemas', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const tools = await client.listTools()
        const expectedNames = [
          'ios_simulator_list',
          'ios_simulator_start',
          'ios_simulator_stop',
          'ios_simulator_create',
          'ios_simulator_delete',
          'ios_simulator_manage',
          'ios_device_hub',
          'ios_ui_snapshot',
          'ios_ui_prefs_update',
          'ios_ui_screenshot',
        ].sort()
        assert.deepEqual(
          tools.map((tool) => tool.name).sort(),
          expectedNames,
        )
        for (const tool of tools) {
          assert.ok(typeof tool.description === 'string' && tool.description.length > 0)
          assert.equal(tool.inputSchema.type, 'object')
        }
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] responds to ping and preserves JSON-RPC request ID correlation across concurrent read calls', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const [pingRes, listRes, rtRes, dtRes] = await Promise.all([
          client.ping(),
          client.callTool<ListStructured>('ios_simulator_list', { state: 'Booted' }),
          client.callTool<ManageStructured>('ios_simulator_manage', { action: 'runtimes' }),
          client.callTool<ManageStructured>('ios_simulator_manage', { action: 'devicetypes' }),
        ])
        assert.ok(isRecord(pingRes))
        assert.equal(listRes.isError, false)
        assert.equal(listRes.structuredContent?.devices.length, 1)
        assert.equal(rtRes.isError, false)
        assert.equal(rtRes.structuredContent?.runtimes?.length, 7)
        assert.equal(dtRes.isError, false)
        assert.equal(dtRes.structuredContent?.deviceTypes?.length, 8)
        assert.equal(client.getProtocolError(), undefined)
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] serializes concurrent mutating operations on the same UDID cleanly', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const [startRes, renameRes] = await Promise.all([
          client.callTool<StartStructured>('ios_simulator_start', { udid: UDID_IPHONE_16_SHUTDOWN }),
          client.callTool<ManageStructured>('ios_simulator_manage', {
            action: 'rename',
            udid: UDID_IPHONE_16_SHUTDOWN,
            newName: 'Concurrent Renamed 16',
          }),
        ])
        assert.equal(startRes.isError, false)
        assert.equal(renameRes.isError, false)

        const list = await client.callTool<ListStructured>('ios_simulator_list', {
          query: UDID_IPHONE_16_SHUTDOWN,
        })
        const dev = list.structuredContent?.devices[0]
        assert.ok(dev !== undefined)
        assert.equal(dev.state, 'Booted')
        assert.equal(dev.name, 'Concurrent Renamed 16')
      } finally {
        await client.close()
        await env.cleanup()
      }
    })

    it('[F15] allows independent concurrent operations on distinct UDIDs', async (t: TestContext) => {
      if (!requireServerOrSkip(t)) return
      const { env, client } = await setupServer()
      try {
        const [resA, resB] = await Promise.all([
          client.callTool<StartStructured>('ios_simulator_start', { udid: UDID_IPHONE_16_SHUTDOWN }),
          client.callTool<StartStructured>('ios_simulator_start', { udid: UDID_IPHONE_17_PRO }),
        ])
        assert.equal(resA.isError, false)
        assert.equal(resB.isError, false)
        assert.equal(resA.structuredContent?.device.udid, UDID_IPHONE_16_SHUTDOWN)
        assert.equal(resB.structuredContent?.device.udid, UDID_IPHONE_17_PRO)

        const booted = await client.callTool<ListStructured>('ios_simulator_list', { state: 'Booted' })
        const udids = (booted.structuredContent?.devices ?? []).map((d) => d.udid)
        assert.ok(udids.includes(UDID_IPHONE_16_SHUTDOWN))
        assert.ok(udids.includes(UDID_IPHONE_17_PRO))
      } finally {
        await client.close()
        await env.cleanup()
      }
    })
  })
})
