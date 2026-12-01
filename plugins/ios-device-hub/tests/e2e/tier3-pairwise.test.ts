import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { crc32 } from './fake-xcrun.ts'
import {
  assertToolError,
  createFakeSimEnv,
  requireServerOrSkip,
  startMcpServer,
  type FakeSimEnv,
  type McpClient,
} from './harness.ts'

interface DeviceView {
  udid: string
  name: string
  state: string
  isAvailable: boolean
  deviceTypeIdentifier: string
  runtimeIdentifier: string
  runtimeName: string
  platform?: string
  dataPathSize?: number
  logPathSize?: number
}

interface RuntimeView {
  identifier: string
  name: string
  platform: string
  version: string
  isAvailable: boolean
  supportedArchitectures?: string[]
  supportedDeviceTypes?: Array<{ identifier: string; name: string; productFamily: string }>
}

interface DeviceTypeView {
  identifier: string
  name: string
  productFamily: string
}

interface CountsView {
  total: number
  booted: number
  shutdown: number
  unavailable: number
}

interface ListResultView {
  devices: DeviceView[]
  runtimes?: RuntimeView[]
  deviceTypes?: DeviceTypeView[]
  counts: CountsView
}

interface StartResultView {
  device: DeviceView
  alreadyBooted: boolean
  bootWaited: boolean
  guiOpened: boolean
}

interface StopResultView {
  stopped: DeviceView[]
  alreadyShutdown: boolean
}

interface CreateResultView {
  device: DeviceView
  udid: string
  name: string
  deviceType: string
  runtime: string
}

interface DeleteResultView {
  deleted: Array<{ udid: string; name?: string; runtime?: string }>
  wasBootedStopped?: boolean
}

interface ManageRuntimesView {
  action: 'runtimes'
  runtimes: RuntimeView[]
}

interface ManageDeviceTypesView {
  action: 'devicetypes'
  deviceTypes: DeviceTypeView[]
}

interface ManageDeviceView {
  action: 'bootstatus' | 'erase' | 'rename' | 'open_gui'
  device?: DeviceView
}

interface ManageScreenshotView {
  action: 'screenshot'
  device: DeviceView
  mimeType: string
  byteLength: number
  pngBase64?: string
}

function extractImageBlockBase64(res: { content: Array<{ type: string; data?: unknown }> }): string {
  const block = res.content.find((c) => c.type === 'image')
  assert.ok(block !== undefined && typeof block.data === 'string' && block.data.length > 0, 'Expected image content block')
  return block.data
}

interface PrefsView {
  version?: number
  pinnedUdids: string[]
  defaultRuntime?: string
  lastFilter?: { state?: string; runtime?: string; query?: string }
}

interface HubView {
  devices: DeviceView[]
  runtimes: RuntimeView[]
  deviceTypes: DeviceTypeView[]
  counts: CountsView
  prefs: PrefsView
  hostSupported?: boolean
}

interface UiScreenshotView {
  udid: string
  mimeType: string
  pngBase64: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractPrefs(sc: unknown): PrefsView {
  assert.ok(isRecord(sc), 'Expected structuredContent object in response')
  const raw = isRecord(sc.prefs) ? sc.prefs : sc
  assert.ok(Array.isArray(raw.pinnedUdids), 'Expected prefs.pinnedUdids array')
  return {
    ...(typeof raw.version === 'number' ? { version: raw.version } : {}),
    pinnedUdids: raw.pinnedUdids.filter((item): item is string => typeof item === 'string'),
    ...(typeof raw.defaultRuntime === 'string' ? { defaultRuntime: raw.defaultRuntime } : {}),
    ...(isRecord(raw.lastFilter)
      ? {
          lastFilter: {
            ...(typeof raw.lastFilter.state === 'string' ? { state: raw.lastFilter.state } : {}),
            ...(typeof raw.lastFilter.runtime === 'string' ? { runtime: raw.lastFilter.runtime } : {}),
            ...(typeof raw.lastFilter.query === 'string' ? { query: raw.lastFilter.query } : {}),
          },
        }
      : {}),
  }
}

function verifyValidPngBase64(b64: string): void {
  const buf = Buffer.from(b64, 'base64')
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
  assert.equal(chunks[0], 'IHDR', 'First PNG chunk must be IHDR')
  assert.equal(chunks[chunks.length - 1], 'IEND', 'Last PNG chunk must be IEND')
  assert.ok(chunks.includes('IDAT'), 'PNG must contain at least one IDAT chunk')
}

async function withFakeServer(
  run: (ctx: { env: FakeSimEnv; client: McpClient }) => Promise<void>,
  opts: {
    seed?: Parameters<typeof createFakeSimEnv>[0]
    stripXcrunFromPath?: boolean
    extraEnv?: Record<string, string | undefined>
    requestTimeoutMs?: number
  } = {},
): Promise<void> {
  const env = await createFakeSimEnv(opts.seed)
  const client = await startMcpServer({
    env,
    ...(opts.stripXcrunFromPath ? { stripXcrunFromPath: true } : {}),
    ...(opts.extraEnv ? { extraEnv: opts.extraEnv } : {}),
    ...(opts.requestTimeoutMs !== undefined ? { requestTimeoutMs: opts.requestTimeoutMs } : {}),
  })
  try {
    await client.initialize()
    await run({ env, client })
    assert.equal(client.getProtocolError(), undefined, 'Unexpected MCP protocol error')
  } finally {
    await client.close()
    await env.cleanup()
  }
}

describe('Tier 3: Pairwise cross-feature and concurrency tests', () => {
  it('P01: list combines state, runtime, availableOnly, query, includeRuntimes, and includeDeviceTypes', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const res = await client.callTool<ListResultView>('ios_simulator_list', {
        state: 'Shutdown',
        runtime: 'iOS 26.5',
        availableOnly: true,
        query: 'Pro',
        includeRuntimes: true,
        includeDeviceTypes: true,
      })
      assert.equal(res.isError, false)
      const sc = res.structuredContent
      assert.ok(sc)
      assert.equal(sc.devices.length, 2)
      const names = sc.devices.map((d) => d.name).sort()
      assert.deepEqual(names, ['iPad Pro 13-inch (M4)', 'iPhone 17 Pro'])
      assert.deepEqual(sc.counts, { total: 2, booted: 0, shutdown: 2, unavailable: 0 })
      assert.ok(Array.isArray(sc.runtimes) && sc.runtimes.length >= 4)
      assert.ok(Array.isArray(sc.deviceTypes) && sc.deviceTypes.length >= 6)
    })
  })

  it('P02: create with omitted runtime selects newest compatible runtime and appears in list', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const before = await client.callTool<ListResultView>('ios_simulator_list', {})
      const beforeTotal = before.structuredContent?.counts.total ?? 0

      const created = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Pairwise-AutoNewest',
        deviceType: 'iPhone 17',
      })
      assert.equal(created.isError, false)
      const csc = created.structuredContent
      assert.ok(csc)
      assert.equal(csc.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-27-0')
      assert.equal(csc.device.state, 'Shutdown')
      assert.equal(csc.device.deviceTypeIdentifier, 'com.apple.CoreSimulator.SimDeviceType.iPhone-17')

      const listed = await client.callTool<ListResultView>('ios_simulator_list', {
        runtime: 'iOS 27.0',
        query: 'Pairwise-AutoNewest',
      })
      assert.equal(listed.isError, false)
      assert.equal(listed.structuredContent?.devices.length, 1)
      assert.equal(listed.structuredContent?.devices[0]?.udid, csc.udid)

      const after = await client.callTool<ListResultView>('ios_simulator_list', {})
      assert.equal(after.structuredContent?.counts.total, beforeTotal + 1)
      assert.equal(after.structuredContent?.counts.shutdown, (before.structuredContent?.counts.shutdown ?? 0) + 1)
    })
  })

  it('P03: manage(runtimes/devicetypes) compatibility matrix pairs with create valid vs INCOMPATIBLE_PAIR', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const rts = await client.callTool<ManageRuntimesView>('ios_simulator_manage', {
        action: 'runtimes',
        availableOnly: true,
      })
      const dts = await client.callTool<ManageDeviceTypesView>('ios_simulator_manage', {
        action: 'devicetypes',
      })
      assert.equal(rts.isError, false)
      assert.equal(dts.isError, false)

      const rt264 = rts.structuredContent?.runtimes.find((r) => r.identifier.endsWith('iOS-26-4'))
      const rt270 = rts.structuredContent?.runtimes.find((r) => r.identifier.endsWith('iOS-27-0'))
      const dt18Pro = dts.structuredContent?.deviceTypes.find((d) => d.name === 'iPhone 18 Pro')
      assert.ok(rt264 && rt270 && dt18Pro)

      const bad = await client.callTool('ios_simulator_create', {
        name: 'Incompatible-18Pro',
        deviceType: dt18Pro.identifier,
        runtime: rt264.identifier,
      })
      assertToolError(bad, 'INCOMPATIBLE_PAIR')

      const good = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Compatible-18Pro',
        deviceType: dt18Pro.identifier,
        runtime: rt270.identifier,
      })
      assert.equal(good.isError, false)
      assert.equal(good.structuredContent?.runtime, rt270.identifier)
    })
  })

  it('P04: create + start(waitForBoot: false) + manage(bootstatus) + manage(screenshot) chain with progress', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ env, client }) => {
      const created = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Boot-Chain-Sim',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      const udid = created.structuredContent?.udid
      assert.ok(udid)

      const started = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        waitForBoot: false,
      })
      assert.equal(started.isError, false)
      assert.equal(started.structuredContent?.bootWaited, false)
      assert.equal(started.structuredContent?.guiOpened, false)

      const bs = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'bootstatus',
        udid,
      })
      assert.equal(bs.isError, false)
      assert.equal(bs.structuredContent?.device?.state, 'Booted')
      assert.ok(bs.progressNotifications.length >= 1, 'Expected progress notifications during bootstatus')

      const shot = await client.callTool<ManageScreenshotView>('ios_simulator_manage', {
        action: 'screenshot',
        udid,
      })
      assert.equal(shot.isError, false)
      assert.equal(shot.structuredContent?.mimeType, 'image/png')
      assert.equal(shot.structuredContent?.pngBase64, undefined)
      assert.ok((shot.structuredContent?.byteLength ?? 0) >= 8)
      verifyValidPngBase64(extractImageBlockBase64(shot))

      const cmdLog = await env.getCommandLog()
      const ioCall = cmdLog.find((entry) => entry.tool === 'xcrun' && entry.args.includes('screenshot'))
      assert.ok(ioCall, 'Expected screenshot command in commandLog')
      assert.equal(ioCall.args.includes('-'), false, 'Screenshot output path must never be "-"')
    })
  })

  it('P05: create + rename + start(by new name) + stop(by new name) + list(query)', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const created = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'PreRename-Sim',
        deviceType: 'iPhone 16',
        runtime: 'iOS 26.4',
      })
      const udid = created.structuredContent?.udid
      assert.ok(udid)

      const renamed = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'rename',
        udid,
        newName: 'PostRename-QA-Sim',
      })
      assert.equal(renamed.isError, false)
      assert.equal(renamed.structuredContent?.device?.name, 'PostRename-QA-Sim')

      const oldStart = await client.callTool('ios_simulator_start', { name: 'PreRename-Sim' })
      assertToolError(oldStart, 'INVALID_IDENTIFIER')

      const listed = await client.callTool<ListResultView>('ios_simulator_list', { query: 'PostRename-QA-Sim' })
      assert.equal(listed.structuredContent?.devices.length, 1)
      assert.equal(listed.structuredContent?.devices[0]?.udid, udid)

      const started = await client.callTool<StartResultView>('ios_simulator_start', { name: 'PostRename-QA-Sim' })
      assert.equal(started.isError, false)
      assert.equal(started.structuredContent?.device.state, 'Booted')

      const stopped = await client.callTool<StopResultView>('ios_simulator_stop', { name: 'PostRename-QA-Sim' })
      assert.equal(stopped.isError, false)
      assert.equal(stopped.structuredContent?.stopped[0]?.state, 'Shutdown')
    })
  })

  it('P06: start + erase rejection(INVALID_STATE) -> stop -> erase(dataPathSize===0) -> start', async (t) => {
    if (!requireServerOrSkip(t)) return
    const udid = '22222222-2222-4222-8222-222222222201'
    await withFakeServer(async ({ env, client }) => {
      const booted = await client.callTool<StartResultView>('ios_simulator_start', { udid })
      assert.equal(booted.isError, false)
      assert.equal(booted.structuredContent?.device.state, 'Booted')

      const eraseWhileBooted = await client.callTool('ios_simulator_manage', {
        action: 'erase',
        udid,
      })
      assertToolError(eraseWhileBooted, 'INVALID_STATE')

      const stopped = await client.callTool<StopResultView>('ios_simulator_stop', { udid })
      assert.equal(stopped.isError, false)

      const erased = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'erase',
        udid,
      })
      assert.equal(erased.isError, false)

      const state = await env.getState()
      const sim = (state.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-5'] ?? []).find((d) => d.udid === udid)
      assert.ok(sim)
      assert.equal(sim.dataPathSize, 0)
      assert.equal(sim.logPathSize, 0)

      const rebooted = await client.callTool<StartResultView>('ios_simulator_start', { udid })
      assert.equal(rebooted.isError, false)
      assert.equal(rebooted.structuredContent?.device.state, 'Booted')
    })
  })

  it('P07: start + delete without force (INVALID_STATE) vs delete({ force: true })', async (t) => {
    if (!requireServerOrSkip(t)) return
    const udid = '11111111-1111-4111-8111-111111111101' // Booted in default seed
    await withFakeServer(async ({ client }) => {
      const blocked = await client.callTool('ios_simulator_delete', { udid })
      assertToolError(blocked, 'INVALID_STATE')

      const forced = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        udid,
        force: true,
      })
      assert.equal(forced.isError, false)
      assert.equal(forced.structuredContent?.wasBootedStopped, true)
      assert.equal(forced.structuredContent?.deleted[0]?.udid, udid)

      const listed = await client.callTool<ListResultView>('ios_simulator_list', { query: udid })
      assert.equal(listed.structuredContent?.devices.length, 0)
    })
  })

  it('P08: create duplicate name across runtimes + AMBIGUOUS_NAME vs runtime disambiguation across start/stop/rename/erase/delete', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const c264 = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'DualOS-Phone',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.4',
      })
      const c265 = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'DualOS-Phone',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      assert.equal(c264.isError, false)
      assert.equal(c265.isError, false)

      const dupSameRt = await client.callTool('ios_simulator_create', {
        name: 'DualOS-Phone',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      assertToolError(dupSameRt, 'DUPLICATE_SIMULATOR')

      const ambStart = await client.callTool('ios_simulator_start', { name: 'DualOS-Phone' })
      const ambParsed = assertToolError(ambStart, 'AMBIGUOUS_NAME')
      assert.ok(ambParsed.text.includes('iOS 26.4') && ambParsed.text.includes('iOS 26.5'))

      const boot265 = await client.callTool<StartResultView>('ios_simulator_start', {
        name: 'DualOS-Phone',
        runtime: 'iOS 26.5',
      })
      assert.equal(boot265.isError, false)
      assert.equal(boot265.structuredContent?.device.udid, c265.structuredContent?.udid)

      const ambRename = await client.callTool('ios_simulator_manage', {
        action: 'rename',
        name: 'DualOS-Phone',
        newName: 'Nope',
      })
      assertToolError(ambRename, 'AMBIGUOUS_NAME')

      const eraseBooted = await client.callTool('ios_simulator_manage', {
        action: 'erase',
        name: 'DualOS-Phone',
        runtime: 'iOS 26.5',
      })
      assertToolError(eraseBooted, 'INVALID_STATE')

      const stop265 = await client.callTool<StopResultView>('ios_simulator_stop', {
        name: 'DualOS-Phone',
        runtime: 'iOS 26.5',
      })
      assert.equal(stop265.isError, false)

      const erase265 = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'erase',
        name: 'DualOS-Phone',
        runtime: 'iOS 26.5',
      })
      assert.equal(erase265.isError, false)

      const ren264 = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'rename',
        name: 'DualOS-Phone',
        runtime: 'iOS 26.4',
        newName: 'DualOS-264-Renamed',
      })
      assert.equal(ren264.isError, false)

      const del265 = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        name: 'DualOS-Phone',
        runtime: 'iOS 26.5',
      })
      assert.equal(del265.isError, false)
      assert.equal(del265.structuredContent?.deleted[0]?.udid, c265.structuredContent?.udid)
    })
  })

  it('P09: create({ allowDuplicateName: true }) + list({ query }) returning both + UDID-targeted delete', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const c1 = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Clone-Sim',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      const c2 = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Clone-Sim',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
        allowDuplicateName: true,
      })
      assert.equal(c1.isError, false)
      assert.equal(c2.isError, false)
      const u1 = c1.structuredContent?.udid
      const u2 = c2.structuredContent?.udid
      assert.ok(u1 && u2 && u1 !== u2)

      const listed = await client.callTool<ListResultView>('ios_simulator_list', { query: 'Clone-Sim' })
      assert.equal(listed.structuredContent?.devices.length, 2)

      const ambDel = await client.callTool('ios_simulator_delete', {
        name: 'Clone-Sim',
        runtime: 'iOS 26.5',
      })
      assertToolError(ambDel, 'AMBIGUOUS_NAME')

      const delOne = await client.callTool<DeleteResultView>('ios_simulator_delete', { udid: u1 })
      assert.equal(delOne.isError, false)
      assert.equal(delOne.structuredContent?.deleted[0]?.udid, u1)

      const after = await client.callTool<ListResultView>('ios_simulator_list', { query: 'Clone-Sim' })
      assert.equal(after.structuredContent?.devices.length, 1)
      assert.equal(after.structuredContent?.devices[0]?.udid, u2)
    })
  })

  it('P10: start({ openGui: true, waitForBoot: true, arch }) + ignoreIfBooted + manage(open_gui) openCalls verification', async (t) => {
    if (!requireServerOrSkip(t)) return
    const udid = '22222222-2222-4222-8222-222222222201'
    await withFakeServer(async ({ env, client }) => {
      const s1 = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        waitForBoot: true,
        openGui: true,
        arch: 'arm64',
      })
      assert.equal(s1.isError, false)
      assert.equal(s1.structuredContent?.alreadyBooted, false)
      assert.equal(s1.structuredContent?.bootWaited, true)
      assert.equal(s1.structuredContent?.guiOpened, true)
      assert.ok(s1.progressNotifications.length >= 1)

      const logAfterStart = await env.getCommandLog()
      const bootCmd = logAfterStart.find((c) => c.tool === 'xcrun' && c.args.includes('boot'))
      assert.ok(bootCmd)
      assert.ok(
        bootCmd.args.some((a) => a === '--arch=arm64') ||
          (bootCmd.args.includes('--arch') && bootCmd.args.includes('arm64')),
        `Expected --arch=arm64 in boot args: ${JSON.stringify(bootCmd.args)}`,
      )

      await env.clearCommandLog()

      const s2 = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        ignoreIfBooted: true,
        openGui: true,
      })
      assert.equal(s2.isError, false)
      assert.equal(s2.structuredContent?.alreadyBooted, true)
      assert.equal(s2.structuredContent?.bootWaited, false)
      assert.equal(s2.structuredContent?.guiOpened, true)

      const logAfterIgnore = await env.getCommandLog()
      assert.equal(
        logAfterIgnore.some((c) => c.tool === 'xcrun' && c.args.includes('boot')),
        false,
        'ignoreIfBooted must not invoke simctl boot again',
      )

      const guiGlobal = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'open_gui',
      })
      assert.equal(guiGlobal.isError, false)

      const guiTargeted = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'open_gui',
        name: 'iPhone 17 Pro',
        runtime: 'iOS 26.5',
      })
      assert.equal(guiTargeted.isError, false)

      const openCalls = await env.getOpenCalls()
      assert.equal(openCalls.length, 3)
      assert.equal(openCalls[0]?.app, 'Simulator')
      assert.equal(openCalls[0]?.udid, udid)
      assert.equal(openCalls[1]?.app, 'Simulator')
      assert.equal(openCalls[1]?.udid, undefined)
      assert.equal(openCalls[2]?.app, 'Simulator')
      assert.equal(openCalls[2]?.udid, udid)
    })
  })

  it('P11: start({ waitForBoot: true }) on Booting simulator waits via bootstatus with progress', async (t) => {
    if (!requireServerOrSkip(t)) return
    const udid = '11111111-1111-4111-8111-111111111102'
    await withFakeServer(async ({ env, client }) => {
      const state = await env.getState()
      const list = state.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-4'] ?? []
      const target = list.find((d) => d.udid === udid)
      assert.ok(target)
      target.state = 'Booting'
      await env.setState({ devices: state.devices })
      await env.clearCommandLog()

      const res = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        waitForBoot: true,
      })
      assert.equal(res.isError, false)
      assert.equal(res.structuredContent?.alreadyBooted, false)
      assert.equal(res.structuredContent?.bootWaited, true)
      assert.equal(res.structuredContent?.device.state, 'Booted')
      assert.ok(res.progressNotifications.length >= 1)

      const cmds = await env.getCommandLog()
      assert.equal(
        cmds.some((c) => c.tool === 'xcrun' && c.args.includes('boot')),
        false,
        'Booting device should wait on bootstatus without re-issuing simctl boot',
      )
      assert.ok(cmds.some((c) => c.tool === 'xcrun' && c.args.includes('bootstatus')))
    })
  })

  it('P12: stop({ all: true, runtime }) + stop({ all: true }) + ignoreIfShutdown: false + never simctl shutdown booted', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ env, client }) => {
      await client.callTool('ios_simulator_start', { udid: '22222222-2222-4222-8222-222222222201' })

      const stop264 = await client.callTool<StopResultView>('ios_simulator_stop', {
        all: true,
        runtime: 'iOS 26.4',
      })
      assert.equal(stop264.isError, false)
      assert.equal(stop264.structuredContent?.stopped.length, 1)
      assert.equal(stop264.structuredContent?.stopped[0]?.udid, '11111111-1111-4111-8111-111111111101')

      const stillBooted = await client.callTool<ListResultView>('ios_simulator_list', { state: 'Booted' })
      assert.equal(stillBooted.structuredContent?.devices.length, 1)
      assert.equal(stillBooted.structuredContent?.devices[0]?.udid, '22222222-2222-4222-8222-222222222201')

      const stopRest = await client.callTool<StopResultView>('ios_simulator_stop', { all: true })
      assert.equal(stopRest.isError, false)
      assert.equal(stopRest.structuredContent?.stopped.length, 1)

      const emptyBooted = await client.callTool<ListResultView>('ios_simulator_list', { state: 'Booted' })
      assert.equal(emptyBooted.structuredContent?.devices.length, 0)

      await env.clearCommandLog()
      const noopAll = await client.callTool<StopResultView>('ios_simulator_stop', { all: true })
      assert.equal(noopAll.isError, false)
      assert.equal(noopAll.structuredContent?.alreadyShutdown, true)
      assert.deepEqual(noopAll.structuredContent?.stopped, [])

      const cmds = await env.getCommandLog()
      assert.equal(
        cmds.some((c) => c.tool === 'xcrun' && c.args.includes('shutdown')),
        false,
        'Must never execute simctl shutdown booted when nothing is booted',
      )

      const strictFail = await client.callTool('ios_simulator_stop', {
        all: true,
        ignoreIfShutdown: false,
      })
      assertToolError(strictFail, 'INVALID_STATE')
    })
  })

  it('P13: delete({ unavailable: true }) with Booted unavailable device requires force and updates counts', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ env, client }) => {
      const state = await env.getState()
      const unavail = (state.devices['com.apple.CoreSimulator.SimRuntime.iOS-18-0'] ?? [])[0]
      assert.ok(unavail)
      unavail.state = 'Booted'
      await env.setState({ devices: state.devices })

      const denied = await client.callTool('ios_simulator_delete', { unavailable: true })
      assertToolError(denied, 'INVALID_STATE')

      const purged = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        unavailable: true,
        force: true,
      })
      assert.equal(purged.isError, false)
      assert.equal(purged.structuredContent?.wasBootedStopped, true)
      assert.equal(purged.structuredContent?.deleted.length, 1)
      assert.equal(purged.structuredContent?.deleted[0]?.udid, unavail.udid)

      const listed = await client.callTool<ListResultView>('ios_simulator_list', {})
      assert.equal(listed.structuredContent?.counts.unavailable, 0)
      assert.ok((listed.structuredContent?.counts.total ?? 0) >= 8)
    })
  })

  it('P14: ios_device_hub + resources + ios_ui_prefs_update + ios_ui_snapshot + ios_ui_screenshot', async (t) => {
    if (!requireServerOrSkip(t)) return
    const bootedUdid = '11111111-1111-4111-8111-111111111101'
    const shutdownUdid = '11111111-1111-4111-8111-111111111102'
    await withFakeServer(async ({ client }) => {
      const tools = await client.listTools()
      const uiSnapshotTool = tools.find((tool) => tool.name === 'ios_ui_snapshot')
      assert.ok(uiSnapshotTool)
      const vis = (uiSnapshotTool._meta?.ui as { visibility?: unknown } | undefined)?.visibility
      assert.ok(Array.isArray(vis) && vis.includes('app'))

      const resources = await client.listResources()
      const uiRes = resources.find((r) => r.uri === 'ui://ios-device-hub/app.html')
      assert.ok(uiRes)
      assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app')

      const contents = await client.readResource('ui://ios-device-hub/app.html')
      assert.ok(contents[0]?.text && contents[0].text.toLowerCase().includes('<html'))

      const hub = await client.callTool<HubView>('ios_device_hub', {})
      assert.equal(hub.isError, false)
      assert.ok(hub.structuredContent?.devices.length)
      assert.ok(hub.structuredContent?.runtimes.length)
      assert.ok(hub.structuredContent?.deviceTypes.length)

      const updated = await client.callTool('ios_ui_prefs_update', {
        pinnedUdids: [bootedUdid],
        defaultRuntime: 'iOS 26.5',
        lastFilter: { state: 'Booted', query: 'iPhone' },
      })
      assert.equal(updated.isError, false)
      const prefs = extractPrefs(updated.structuredContent)
      assert.deepEqual(prefs.pinnedUdids, [bootedUdid])
      assert.equal(prefs.defaultRuntime, 'iOS 26.5')
      assert.equal(prefs.lastFilter?.state, 'Booted')

      const snap = await client.callTool<HubView>('ios_ui_snapshot', { state: 'Booted' })
      assert.equal(snap.isError, false)
      assert.equal(snap.structuredContent?.hostSupported, process.platform === 'darwin')
      assert.equal(snap.structuredContent?.devices.length, process.platform === 'darwin' ? 1 : 0)
      assert.deepEqual(extractPrefs(snap.structuredContent).pinnedUdids, [bootedUdid])

      const uiShot = await client.callTool<UiScreenshotView>('ios_ui_screenshot', { udid: bootedUdid })
      assert.equal(uiShot.isError, false)
      assert.equal(uiShot.structuredContent?.mimeType, 'image/png')
      assert.ok(uiShot.structuredContent?.pngBase64)
      verifyValidPngBase64(uiShot.structuredContent.pngBase64)

      const badUiShot = await client.callTool('ios_ui_screenshot', { udid: shutdownUdid })
      assertToolError(badUiShot, 'INVALID_STATE')
    })
  })

  it('P15: ios_simulator_delete automatically unpins deleted UDIDs from Hub prefs', async (t) => {
    if (!requireServerOrSkip(t)) return
    const bootedUdid = '11111111-1111-4111-8111-111111111101'
    const keepUdid = '11111111-1111-4111-8111-111111111102'
    await withFakeServer(async ({ client }) => {
      await client.callTool('ios_ui_prefs_update', {
        pinnedUdids: [bootedUdid, keepUdid],
      })

      const del = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        udid: bootedUdid,
        force: true,
      })
      assert.equal(del.isError, false)
      assert.equal(del.structuredContent?.wasBootedStopped, true)

      const snap = await client.callTool<HubView>('ios_ui_snapshot', {})
      assert.equal(snap.isError, false)
      const prefs = extractPrefs(snap.structuredContent)
      assert.deepEqual(prefs.pinnedUdids, [keepUdid])
    })
  })

  it('P16: KeyedMutex serializes concurrent same-UDID mutations while parallel distinct-UDID mutations succeed', async (t) => {
    if (!requireServerOrSkip(t)) return
    const sameUdid = '11111111-1111-4111-8111-111111111102'
    const otherUdid = '22222222-2222-4222-8222-222222222201'
    await withFakeServer(
      async ({ env, client }) => {
        // Distinct UDIDs in parallel
        const [cRes, sRes, rRes] = await Promise.all([
          client.callTool<CreateResultView>('ios_simulator_create', {
            name: 'Parallel-New',
            deviceType: 'iPhone 17',
          }),
          client.callTool<StartResultView>('ios_simulator_start', { udid: otherUdid }),
          client.callTool<ManageDeviceView>('ios_simulator_manage', {
            action: 'rename',
            udid: '22222222-2222-4222-8222-222222222203',
            newName: 'Renamed-iPad-Parallel',
          }),
        ])
        assert.equal(cRes.isError, false)
        assert.equal(sRes.isError, false)
        assert.equal(rRes.isError, false)

        // Two concurrent start calls without ignoreIfBooted on same Shutdown UDID
        const [race1, race2] = await Promise.all([
          client.callTool<StartResultView>('ios_simulator_start', { udid: sameUdid }),
          client.callTool<StartResultView>('ios_simulator_start', { udid: sameUdid }),
        ])
        const successes = [race1, race2].filter((r) => !r.isError)
        const failures = [race1, race2].filter((r) => r.isError)
        assert.equal(successes.length, 1, 'Exactly one concurrent non-idempotent start must succeed')
        assert.equal(failures.length, 1, 'Second concurrent start must hit INVALID_STATE')
        const failed = failures[0]
        assert.ok(failed)
        assertToolError(failed, 'INVALID_STATE')

        const state = await env.getState()
        const sim = (state.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-4'] ?? []).find(
          (d) => d.udid === sameUdid,
        )
        assert.equal(sim?.state, 'Booted')

        // Verify KeyedMutex serialized the concurrent start calls so simctl boot executed exactly once
        const cmdLog = await env.getCommandLog()
        const bootCallsForSameUdid = cmdLog.filter(
          (entry) =>
            entry.tool === 'xcrun' &&
            entry.args[0] === 'simctl' &&
            entry.args[1] === 'boot' &&
            entry.args.includes(sameUdid),
        )
        assert.equal(
          bootCallsForSameUdid.length,
          1,
          `Expected exactly 1 simctl boot invocation for serialized ${sameUdid}, got ${bootCallsForSameUdid.length}`,
        )
      },
      {
        seed: {
          faults: [{ subcommand: 'boot', delayMs: 40 }],
        },
      },
    )
  })

  it('P17: concurrent duplicate create calls serialize so only one succeeds and one fails DUPLICATE_SIMULATOR', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(
      async ({ client }) => {
        const [a, b] = await Promise.all([
          client.callTool<CreateResultView>('ios_simulator_create', {
            name: 'Concurrent-Dup',
            deviceType: 'iPhone 17',
            runtime: 'iOS 26.5',
          }),
          client.callTool<CreateResultView>('ios_simulator_create', {
            name: 'Concurrent-Dup',
            deviceType: 'iPhone 17',
            runtime: 'iOS 26.5',
          }),
        ])
        const okCount = [a, b].filter((r) => !r.isError).length
        const errRes = [a, b].find((r) => r.isError)
        assert.equal(okCount, 1)
        assert.ok(errRes)
        assertToolError(errRes, 'DUPLICATE_SIMULATOR')

        const listed = await client.callTool<ListResultView>('ios_simulator_list', { query: 'Concurrent-Dup' })
        assert.equal(listed.structuredContent?.devices.length, 1)
      },
      {
        seed: {
          faults: [{ subcommand: 'create', delayMs: 30 }],
        },
      },
    )
  })

  it('P18: stripXcrunFromPath fails lifecycle/runtimes with UNSUPPORTED_PLATFORM while UI resources and prefs keep working', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(
      async ({ client }) => {
        const listErr = await client.callTool('ios_simulator_list', {})
        assertToolError(listErr, 'UNSUPPORTED_PLATFORM')

        const rtErr = await client.callTool('ios_simulator_manage', { action: 'runtimes' })
        assertToolError(rtErr, 'UNSUPPORTED_PLATFORM')

        const createErr = await client.callTool('ios_simulator_create', {
          name: 'NoXcrun',
          deviceType: 'iPhone 17',
        })
        assertToolError(createErr, 'UNSUPPORTED_PLATFORM')

        const contents = await client.readResource('ui://ios-device-hub/app.html')
        assert.ok(contents[0]?.text && contents[0].text.toLowerCase().includes('<html'))

        const prefRes = await client.callTool('ios_ui_prefs_update', {
          defaultRuntime: 'iOS 26.5',
          pinnedUdids: ['11111111-1111-4111-8111-111111111101'],
        })
        assert.equal(prefRes.isError, false)

        const snap = await client.callTool<HubView>('ios_ui_snapshot', {})
        assert.equal(snap.isError, false)
        assert.equal(snap.structuredContent?.hostSupported, false)
        assert.equal(extractPrefs(snap.structuredContent).defaultRuntime, 'iOS 26.5')
      },
      { stripXcrunFromPath: true },
    )
  })

  it('P19: fault injection on boot & open_gui triggers COMMAND_FAILED while scrubbing env and redacting secrets', async (t) => {
    if (!requireServerOrSkip(t)) return
    const secretGlpat = 'glpat-supersecret123456'
    const secretBearer = 'Bearer secret_bearer_tok_998877'
    const secretAnthropic = 'sk-ant-api03-supersecretkey'
    const secretUrlPass = 'https://ciuser:supersecretpass@hooks.example.com/notify'

    await withFakeServer(
      async ({ env, client }) => {
        const bootFail = await client.callTool('ios_simulator_start', {
          udid: '22222222-2222-4222-8222-222222222201',
        })
        const bootParsed = assertToolError(bootFail, 'COMMAND_FAILED')
        const bootStructuredJson = JSON.stringify(bootFail.structuredContent ?? {})
        for (const secret of [secretGlpat, secretBearer, 'secret_bearer_tok_998877', secretAnthropic]) {
          assert.equal(bootParsed.text.includes(secret), false, `Secret "${secret}" leaked in boot error text`)
          assert.equal(
            bootStructuredJson.includes(secret),
            false,
            `Secret "${secret}" leaked in boot error structuredContent`,
          )
        }

        const openFail = await client.callTool('ios_simulator_manage', {
          action: 'open_gui',
          udid: '11111111-1111-4111-8111-111111111101',
        })
        const openParsed = assertToolError(openFail, 'COMMAND_FAILED')
        const openStructuredJson = JSON.stringify(openFail.structuredContent ?? {})
        for (const secret of ['supersecretpass', secretUrlPass]) {
          assert.equal(openParsed.text.includes(secret), false, `Secret "${secret}" leaked in open_gui error text`)
          assert.equal(
            openStructuredJson.includes(secret),
            false,
            `Secret "${secret}" leaked in open_gui error structuredContent`,
          )
        }

        const stderrText = client.getStderr()
        for (const secret of [
          secretGlpat,
          secretBearer,
          'secret_bearer_tok_998877',
          secretAnthropic,
          'supersecretpass',
          secretUrlPass,
        ]) {
          assert.equal(stderrText.includes(secret), false, `Secret "${secret}" leaked in server stderr`)
        }

        const cmdLog = await env.getCommandLog()
        assert.ok(cmdLog.length >= 2)
        for (const entry of cmdLog) {
          assert.equal(entry.envKeys.includes('GITHUB_TOKEN'), false, 'GITHUB_TOKEN must be scrubbed')
          assert.equal(entry.envKeys.includes('AWS_SECRET_ACCESS_KEY'), false, 'AWS_SECRET_ACCESS_KEY must be scrubbed')
          assert.equal(entry.capturedEnv?.GITHUB_TOKEN, undefined)
          assert.equal(entry.capturedEnv?.AWS_SECRET_ACCESS_KEY, undefined)
          assert.equal(entry.capturedEnv?.SIMCTL_CHILD_E2E_FLAG, 'enabled-safe')
        }
      },
      {
        seed: {
          captureEnvKeys: ['GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'SIMCTL_CHILD_E2E_FLAG', 'PATH'],
          faults: [
            {
              subcommand: 'boot',
              once: true,
              exitCode: 1,
              stderr: `boot failure ${secretGlpat} ${secretBearer} ${secretAnthropic}`,
            },
            {
              subcommand: 'open',
              once: true,
              exitCode: 1,
              stderr: `open failed calling ${secretUrlPass}`,
            },
          ],
        },
        extraEnv: {
          GITHUB_TOKEN: 'ghp_secret_e2e_token_123456',
          AWS_SECRET_ACCESS_KEY: 'aws_secret_e2e_key_123456',
          SIMCTL_CHILD_E2E_FLAG: 'enabled-safe',
        },
      },
    )
  })

  it('P20: non-iPhone family create + platform filter + prefs clearing (defaultRuntime/lastFilter null)', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const watchCreate = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Pairwise-Watch',
        deviceType: 'Apple Watch Series 11 (46mm)',
      })
      assert.equal(watchCreate.isError, false)
      assert.equal(watchCreate.structuredContent?.runtime, 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4')

      const watchList = await client.callTool<ListResultView>('ios_simulator_list', { platform: 'watchOS' })
      assert.equal(watchList.structuredContent?.devices.length, 1)
      assert.equal(watchList.structuredContent?.devices[0]?.udid, watchCreate.structuredContent?.udid)

      const tools = await client.listTools()
      const prefsTool = tools.find((tool) => tool.name === 'ios_ui_prefs_update')
      assert.ok(prefsTool, 'Expected ios_ui_prefs_update in tools/list')
      const prefsProps = prefsTool.inputSchema.properties as {
        defaultRuntime?: { type?: unknown }
        lastFilter?: {
          type?: unknown
          properties?: {
            state?: { type?: unknown }
            runtime?: { type?: unknown }
            query?: { type?: unknown }
          }
        }
      }
      assert.deepEqual(prefsProps.defaultRuntime?.type, ['string', 'null'])
      assert.deepEqual(prefsProps.lastFilter?.type, ['object', 'null'])
      assert.deepEqual(prefsProps.lastFilter?.properties?.state?.type, ['string', 'null'])
      assert.deepEqual(prefsProps.lastFilter?.properties?.runtime?.type, ['string', 'null'])
      assert.deepEqual(prefsProps.lastFilter?.properties?.query?.type, ['string', 'null'])

      await client.callTool('ios_ui_prefs_update', {
        defaultRuntime: 'iOS 26.5',
        lastFilter: { state: 'Booted', query: 'iPhone' },
      })
      const cleared = await client.callTool('ios_ui_prefs_update', {
        defaultRuntime: null,
        lastFilter: null,
      })
      assert.equal(cleared.isError, false)
      const clearedPrefs = extractPrefs(cleared.structuredContent)
      assert.equal(clearedPrefs.defaultRuntime, undefined)
      assert.deepEqual(clearedPrefs.lastFilter ?? {}, {})
    })
  })
})
