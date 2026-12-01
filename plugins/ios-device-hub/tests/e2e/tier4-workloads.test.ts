import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { crc32, createDefaultFakeSimState } from './fake-xcrun.ts'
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

describe('Tier 4: Realistic multi-feature application workloads', () => {
  it('W1: clean-slate CI test runner provisioning from discovery to boot, screenshot, stop, and cleanup', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ env, client }) => {
      const rtsRes = await client.callTool<ManageRuntimesView>('ios_simulator_manage', {
        action: 'runtimes',
        availableOnly: true,
      })
      const dtsRes = await client.callTool<ManageDeviceTypesView>('ios_simulator_manage', {
        action: 'devicetypes',
      })
      assert.equal(rtsRes.isError, false)
      assert.equal(dtsRes.isError, false)

      const iosRuntimes = (rtsRes.structuredContent?.runtimes ?? []).filter(
        (r) => r.platform === 'iOS' && r.isAvailable,
      )
      assert.ok(iosRuntimes.length >= 1)
      const latestIos = [...iosRuntimes].sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0]
      assert.ok(latestIos)

      const compatiblePhone = (dtsRes.structuredContent?.deviceTypes ?? []).find(
        (dt) =>
          dt.productFamily === 'iPhone' &&
          (latestIos.supportedDeviceTypes?.some((ref) => ref.identifier === dt.identifier) ?? true),
      )
      assert.ok(compatiblePhone)

      const created = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'CI-Ephemeral-Runner',
        deviceType: compatiblePhone.identifier,
        runtime: latestIos.identifier,
      })
      assert.equal(created.isError, false)
      const udid = created.structuredContent?.udid
      assert.ok(udid)

      const preBootList = await client.callTool<ListResultView>('ios_simulator_list', {
        query: 'CI-Ephemeral-Runner',
      })
      assert.equal(preBootList.structuredContent?.devices[0]?.state, 'Shutdown')

      const booted = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        waitForBoot: true,
      })
      assert.equal(booted.isError, false)
      assert.equal(booted.structuredContent?.device.state, 'Booted')
      assert.equal(booted.structuredContent?.bootWaited, true)
      assert.ok(booted.progressNotifications.length >= 1)

      const shot = await client.callTool<ManageScreenshotView>('ios_simulator_manage', {
        action: 'screenshot',
        udid,
      })
      assert.equal(shot.isError, false)
      assert.equal(shot.structuredContent?.mimeType, 'image/png')
      assert.equal(shot.structuredContent?.pngBase64, undefined)
      assert.ok((shot.structuredContent?.byteLength ?? 0) >= 8)
      verifyValidPngBase64(extractImageBlockBase64(shot))

      const stopped = await client.callTool<StopResultView>('ios_simulator_stop', { udid })
      assert.equal(stopped.isError, false)
      assert.equal(stopped.structuredContent?.stopped[0]?.state, 'Shutdown')

      const deleted = await client.callTool<DeleteResultView>('ios_simulator_delete', { udid })
      assert.equal(deleted.isError, false)
      assert.equal(deleted.structuredContent?.deleted[0]?.udid, udid)

      const afterList = await client.callTool<ListResultView>('ios_simulator_list', {
        query: 'CI-Ephemeral-Runner',
      })
      assert.equal(afterList.structuredContent?.devices.length, 0)

      const cmdLog = await env.getCommandLog()
      const ioCmds = cmdLog.filter((c) => c.tool === 'xcrun' && c.args.includes('screenshot'))
      assert.ok(ioCmds.length >= 1)
      for (const cmd of ioCmds) {
        assert.equal(cmd.args.includes('-'), false, 'Screenshot output path must never be "-"')
      }
      assert.equal((await env.getOpenCalls()).length, 0, 'Headless CI run must not open Simulator.app')
    })
  })

  it('W2: multi-OS matrix testing with duplicate simulator names across iOS runtimes and runtime disambiguation', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const simName = 'Matrix-App-Device'
      const c264 = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: simName,
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.4',
      })
      const c265 = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: simName,
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      assert.equal(c264.isError, false)
      assert.equal(c265.isError, false)

      const dupBlocked = await client.callTool('ios_simulator_create', {
        name: simName,
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      assertToolError(dupBlocked, 'DUPLICATE_SIMULATOR')

      const ambiguousStart = await client.callTool('ios_simulator_start', { name: simName })
      assertToolError(ambiguousStart, 'AMBIGUOUS_NAME')

      const start264 = await client.callTool<StartResultView>('ios_simulator_start', {
        name: simName,
        runtime: 'iOS 26.4',
      })
      const start265 = await client.callTool<StartResultView>('ios_simulator_start', {
        name: simName,
        runtime: 'iOS 26.5',
      })
      assert.equal(start264.isError, false)
      assert.equal(start265.isError, false)

      const bootedMatrix = await client.callTool<ListResultView>('ios_simulator_list', {
        state: 'Booted',
        query: simName,
      })
      assert.equal(bootedMatrix.structuredContent?.devices.length, 2)
      const bootedRuntimes = bootedMatrix.structuredContent?.devices.map((d) => d.runtimeName).sort()
      assert.deepEqual(bootedRuntimes, ['iOS 26.4', 'iOS 26.5'])

      const stop264 = await client.callTool<StopResultView>('ios_simulator_stop', {
        name: simName,
        runtime: 'iOS 26.4',
      })
      assert.equal(stop264.isError, false)

      const remaining = await client.callTool<ListResultView>('ios_simulator_list', {
        state: 'Booted',
        query: simName,
      })
      assert.equal(remaining.structuredContent?.devices.length, 1)
      assert.equal(remaining.structuredContent?.devices[0]?.runtimeName, 'iOS 26.5')

      const stop265 = await client.callTool<StopResultView>('ios_simulator_stop', {
        name: simName,
        runtime: 'iOS 26.5',
      })
      assert.equal(stop265.isError, false)

      const del264 = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        name: simName,
        runtime: 'iOS 26.4',
      })
      const del265 = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        name: simName,
        runtime: 'iOS 26.5',
      })
      assert.equal(del264.isError, false)
      assert.equal(del265.isError, false)

      const finalCheck = await client.callTool<ListResultView>('ios_simulator_list', { query: simName })
      assert.equal(finalCheck.structuredContent?.devices.length, 0)
    })
  })

  it('W3: continuous-use Hub session persists prefs across MCP server restarts and auto-unpins deleted UDIDs', async (t) => {
    if (!requireServerOrSkip(t)) return
    const env = await createFakeSimEnv()
    const udidA = '11111111-1111-4111-8111-111111111102'
    const udidB = '22222222-2222-4222-8222-222222222201'

    try {
      // Session 1: Inspect Hub, read UI resource, update prefs
      const client1 = await startMcpServer({ env })
      try {
        await client1.initialize()
        const hub1 = await client1.callTool<HubView>('ios_device_hub', {})
        assert.equal(hub1.isError, false)
        assert.ok(hub1.structuredContent?.devices.length)

        const resources = await client1.listResources()
        assert.ok(resources.some((r) => r.uri === 'ui://ios-device-hub/app.html'))
        const html = await client1.readResource('ui://ios-device-hub/app.html')
        assert.ok(html[0]?.text && html[0].text.toLowerCase().includes('<html'))

        const prefUpdate = await client1.callTool('ios_ui_prefs_update', {
          pinnedUdids: [udidA, udidB],
          defaultRuntime: 'iOS 26.5',
          lastFilter: { state: 'Booted', query: 'iPhone' },
        })
        assert.equal(prefUpdate.isError, false)
        assert.equal(client1.getProtocolError(), undefined)
      } finally {
        await client1.close()
      }

      // Session 2: New server process with same --data-dir verifies persistence, takes screenshot, deletes pinned UDID A
      const client2 = await startMcpServer({ env })
      try {
        await client2.initialize()
        const snap2 = await client2.callTool<HubView>('ios_ui_snapshot', {})
        assert.equal(snap2.isError, false)
        const prefs2 = extractPrefs(snap2.structuredContent)
        assert.deepEqual(prefs2.pinnedUdids, [udidA, udidB])
        assert.equal(prefs2.defaultRuntime, 'iOS 26.5')
        assert.deepEqual(prefs2.lastFilter, { state: 'Booted', query: 'iPhone' })

        const startA = await client2.callTool<StartResultView>('ios_simulator_start', { udid: udidA })
        assert.equal(startA.isError, false)

        const shot = await client2.callTool<UiScreenshotView>('ios_ui_screenshot', { udid: udidA })
        assert.equal(shot.isError, false)
        assert.equal(shot.structuredContent?.mimeType, 'image/png')
        assert.ok(shot.structuredContent?.pngBase64)
        verifyValidPngBase64(shot.structuredContent.pngBase64)

        const delA = await client2.callTool<DeleteResultView>('ios_simulator_delete', {
          udid: udidA,
          force: true,
        })
        assert.equal(delA.isError, false)
        assert.equal(delA.structuredContent?.wasBootedStopped, true)

        const snapAfterDel = await client2.callTool<HubView>('ios_ui_snapshot', {})
        assert.deepEqual(extractPrefs(snapAfterDel.structuredContent).pinnedUdids, [udidB])
        assert.equal(client2.getProtocolError(), undefined)
      } finally {
        await client2.close()
      }

      // Session 3: Verify auto-unpin survived restart
      const client3 = await startMcpServer({ env })
      try {
        await client3.initialize()
        const hub3 = await client3.callTool<HubView>('ios_device_hub', {})
        assert.deepEqual(extractPrefs(hub3.structuredContent).pinnedUdids, [udidB])
        assert.equal(hub3.structuredContent?.prefs.defaultRuntime, 'iOS 26.5')
        assert.equal(client3.getProtocolError(), undefined)
      } finally {
        await client3.close()
      }
    } finally {
      await env.cleanup()
    }
  })

  it('W4: dirty lab recovery & maintenance sweep (purge unavailable, force-delete rogue Booted, erase & rename)', async (t) => {
    if (!requireServerOrSkip(t)) return
    const baseState = createDefaultFakeSimState()
    const rogueUdid = '99999999-9999-4999-8999-999999999901'
    const deadBootedUdid = '99999999-9999-4999-8999-999999999902'
    const dirtyGoldUdid = '11111111-1111-4111-8111-111111111102'

    const ios265List = baseState.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-5'] ?? []
    ios265List.push({
      udid: rogueUdid,
      name: 'Rogue-Stuck-Worker',
      state: 'Booted',
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      isAvailable: true,
      dataPath: `/CoreSimulator/Devices/${rogueUdid}/data`,
      dataPathSize: 900_000_000,
      logPath: `/CoreSimulator/Logs/${rogueUdid}`,
      logPathSize: 50_000,
    })
    baseState.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-5'] = ios265List

    const ios18List = baseState.devices['com.apple.CoreSimulator.SimRuntime.iOS-18-0'] ?? []
    ios18List.push({
      udid: deadBootedUdid,
      name: 'Dead-Booted-18',
      state: 'Booted',
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
      isAvailable: false,
      availabilityError: 'runtime profile not found',
      dataPath: `/CoreSimulator/Devices/${deadBootedUdid}/data`,
      dataPathSize: 300_000_000,
      logPath: `/CoreSimulator/Logs/${deadBootedUdid}`,
      logPathSize: 10_000,
    })
    baseState.devices['com.apple.CoreSimulator.SimRuntime.iOS-18-0'] = ios18List

    await withFakeServer(
      async ({ env, client }) => {
        const audit = await client.callTool<ListResultView>('ios_simulator_list', { includeRuntimes: true })
        assert.ok((audit.structuredContent?.counts.unavailable ?? 0) >= 2)
        assert.ok((audit.structuredContent?.counts.booted ?? 0) >= 2)

        const unavailNoForce = await client.callTool('ios_simulator_delete', { unavailable: true })
        assertToolError(unavailNoForce, 'INVALID_STATE')

        const purgeUnavail = await client.callTool<DeleteResultView>('ios_simulator_delete', {
          unavailable: true,
          force: true,
        })
        assert.equal(purgeUnavail.isError, false)
        assert.equal(purgeUnavail.structuredContent?.wasBootedStopped, true)
        assert.equal(purgeUnavail.structuredContent?.deleted.length, 2)

        const rogueNoForce = await client.callTool('ios_simulator_delete', { udid: rogueUdid })
        assertToolError(rogueNoForce, 'INVALID_STATE')

        const roguePurge = await client.callTool<DeleteResultView>('ios_simulator_delete', {
          udid: rogueUdid,
          force: true,
        })
        assert.equal(roguePurge.isError, false)
        assert.equal(roguePurge.structuredContent?.wasBootedStopped, true)

        const stopAll = await client.callTool<StopResultView>('ios_simulator_stop', { all: true })
        assert.equal(stopAll.isError, false)

        const erased = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
          action: 'erase',
          udid: dirtyGoldUdid,
        })
        assert.equal(erased.isError, false)

        const renamed = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
          action: 'rename',
          udid: dirtyGoldUdid,
          newName: 'Lab-Golden-Baseline',
        })
        assert.equal(renamed.isError, false)
        assert.equal(renamed.structuredContent?.device?.name, 'Lab-Golden-Baseline')

        const finalState = await env.getState()
        const gold = (finalState.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-4'] ?? []).find(
          (d) => d.udid === dirtyGoldUdid,
        )
        assert.equal(gold?.dataPathSize, 0)
        assert.equal(gold?.logPathSize, 0)

        const finalList = await client.callTool<ListResultView>('ios_simulator_list', {})
        assert.equal(finalList.structuredContent?.counts.unavailable, 0)
        assert.equal(finalList.structuredContent?.counts.booted, 0)
      },
      { seed: { state: baseState } },
    )
  })

  it('W5: developer interactive GUI debugging workflow (create -> start(openGui) -> open_gui -> screenshot -> erase guard -> stop -> erase -> start)', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ env, client }) => {
      const created = await client.callTool<CreateResultView>('ios_simulator_create', {
        name: 'Dev-Debug-iPhone',
        deviceType: 'iPhone 17',
        runtime: 'iOS 26.5',
      })
      const udid = created.structuredContent?.udid
      assert.ok(udid)

      const started = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        openGui: true,
        waitForBoot: true,
      })
      assert.equal(started.isError, false)
      assert.equal(started.structuredContent?.bootWaited, true)
      assert.equal(started.structuredContent?.guiOpened, true)

      const focusGui = await client.callTool<ManageDeviceView>('ios_simulator_manage', {
        action: 'open_gui',
        udid,
      })
      assert.equal(focusGui.isError, false)

      const openCalls = await env.getOpenCalls()
      assert.equal(openCalls.length, 2)
      assert.ok(openCalls.every((c) => c.app === 'Simulator' && c.udid === udid))

      const shot = await client.callTool<ManageScreenshotView>('ios_simulator_manage', {
        action: 'screenshot',
        udid,
      })
      assert.equal(shot.isError, false)
      assert.equal(shot.structuredContent?.pngBase64, undefined)
      assert.ok((shot.structuredContent?.byteLength ?? 0) >= 8)
      verifyValidPngBase64(extractImageBlockBase64(shot))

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

      const restarted = await client.callTool<StartResultView>('ios_simulator_start', {
        udid,
        waitForBoot: true,
      })
      assert.equal(restarted.isError, false)
      assert.equal(restarted.structuredContent?.device.state, 'Booted')

      const cleaned = await client.callTool<DeleteResultView>('ios_simulator_delete', {
        udid,
        force: true,
      })
      assert.equal(cleaned.isError, false)
      assert.equal(cleaned.structuredContent?.wasBootedStopped, true)
    })
  })

  it('W6: concurrent multi-agent contention on same UDID, distinct UDIDs, prefs updates, and stop({ all: true }) vs start({ waitForBoot: true })', async (t) => {
    if (!requireServerOrSkip(t)) return
    const udidA = '11111111-1111-4111-8111-111111111102'
    const udidB = '22222222-2222-4222-8222-222222222201'
    const udidC = '22222222-2222-4222-8222-222222222203'

    const bootstatusDelayMs = 600
    await withFakeServer(
      async ({ env, client }) => {
        const startCPromise = client.callTool<StartResultView>('ios_simulator_start', {
          udid: udidC,
          waitForBoot: true,
        })

        // Wait deterministically until udidC has booted and entered simctl bootstatus
        const pollDeadline = Date.now() + 10_000
        let enteredBootstatus = false
        while (Date.now() < pollDeadline) {
          const log = await env.getCommandLog()
          if (
            log.some(
              (entry) =>
                entry.tool === 'xcrun' &&
                entry.args[0] === 'simctl' &&
                entry.args[1] === 'bootstatus' &&
                entry.args.includes(udidC),
            )
          ) {
            enteredBootstatus = true
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 15))
        }
        assert.equal(enteredBootstatus, true, `Timed out waiting for ${udidC} to enter simctl bootstatus`)

        const results = await Promise.allSettled([
          startCPromise,
          client.callTool<StopResultView>('ios_simulator_stop', { all: true }),
          client.callTool<StartResultView>('ios_simulator_start', { udid: udidA }),
          client.callTool<ManageDeviceView>('ios_simulator_manage', {
            action: 'rename',
            udid: udidA,
            newName: 'Contended-A',
          }),
          client.callTool<StartResultView>('ios_simulator_start', { udid: udidB }),
          client.callTool('ios_ui_prefs_update', { pinnedUdids: [udidA, udidB] }),
          client.callTool('ios_ui_prefs_update', { defaultRuntime: 'iOS 26.5' }),
        ])

        for (const outcome of results) {
          assert.equal(outcome.status, 'fulfilled', `Unexpected rejection: ${String(outcome)}`)
        }

        const startCRes = (results[0] as PromiseFulfilledResult<Awaited<ReturnType<McpClient['callTool']>>>)
          .value as Awaited<ReturnType<McpClient['callTool']>> & { structuredContent?: StartResultView }
        const stopAllRes = (results[1] as PromiseFulfilledResult<Awaited<ReturnType<McpClient['callTool']>>>)
          .value as Awaited<ReturnType<McpClient['callTool']>> & { structuredContent?: StopResultView }
        const startARes = (results[2] as PromiseFulfilledResult<Awaited<ReturnType<McpClient['callTool']>>>).value
        const renameARes = (results[3] as PromiseFulfilledResult<Awaited<ReturnType<McpClient['callTool']>>>).value
        const startBRes = (results[4] as PromiseFulfilledResult<Awaited<ReturnType<McpClient['callTool']>>>).value
        assert.equal(startCRes.isError, false)
        assert.equal(startCRes.structuredContent?.device.state, 'Booted')
        assert.equal(stopAllRes.isError, false)
        assert.equal(startARes.isError, false)
        assert.equal(renameARes.isError, false)
        assert.equal(startBRes.isError, false)

        const stoppedUdids = new Set((stopAllRes.structuredContent?.stopped ?? []).map((d) => d.udid))
        assert.equal(
          stoppedUdids.has('11111111-1111-4111-8111-111111111101'),
          true,
          'stop({ all: true }) must stop pre-booted seed simulator 11111111-1111-4111-8111-111111111101',
        )
        assert.equal(
          stoppedUdids.has(udidC),
          true,
          `stop({ all: true }) must stop contended simulator ${udidC} after start(waitForBoot) releases lock`,
        )

        const cmdLog = await env.getCommandLog()
        const bootCIdx = cmdLog.findIndex(
          (entry) =>
            entry.tool === 'xcrun' &&
            entry.args[0] === 'simctl' &&
            entry.args[1] === 'boot' &&
            entry.args.includes(udidC),
        )
        const bootstatusCIdx = cmdLog.findIndex(
          (entry) =>
            entry.tool === 'xcrun' &&
            entry.args[0] === 'simctl' &&
            entry.args[1] === 'bootstatus' &&
            entry.args.includes(udidC),
        )
        const shutdownCIdx = cmdLog.findIndex(
          (entry) =>
            entry.tool === 'xcrun' &&
            entry.args[0] === 'simctl' &&
            entry.args[1] === 'shutdown' &&
            entry.args.includes(udidC),
        )
        assert.ok(bootCIdx >= 0, 'Expected simctl boot log entry for udidC')
        assert.ok(bootstatusCIdx > bootCIdx, 'Expected simctl bootstatus after boot for udidC')
        assert.ok(shutdownCIdx > bootstatusCIdx, 'Expected simctl shutdown after bootstatus for udidC')

        const bootstatusEntry = cmdLog[bootstatusCIdx]
        const shutdownEntry = cmdLog[shutdownCIdx]
        assert.ok(bootstatusEntry && shutdownEntry)
        const elapsedBetweenBootstatusAndShutdownMs =
          Date.parse(shutdownEntry.timestamp) - Date.parse(bootstatusEntry.timestamp)
        assert.ok(
          elapsedBetweenBootstatusAndShutdownMs >= bootstatusDelayMs - 100,
          `KeyedMutex must serialize shutdown(${udidC}) until bootstatus(${bootstatusDelayMs}ms) completes, elapsed=${elapsedBetweenBootstatusAndShutdownMs}ms`,
        )

        const listAfter = await client.callTool<ListResultView>('ios_simulator_list', {})
        assert.equal(listAfter.isError, false)
        const simA = listAfter.structuredContent?.devices.find((d) => d.udid === udidA)
        assert.equal(simA?.name, 'Contended-A')

        // Cross-check state file integrity against MCP list
        const state = await env.getState()
        const allStateDevices = Object.values(state.devices).flat()
        assert.equal(allStateDevices.length, listAfter.structuredContent?.counts.total)

        const snap = await client.callTool<HubView>('ios_ui_snapshot', {})
        const prefs = extractPrefs(snap.structuredContent)
        assert.deepEqual(prefs.pinnedUdids, [udidA, udidB])
        assert.equal(prefs.defaultRuntime, 'iOS 26.5')
      },
      {
        seed: {
          faults: [
            { subcommand: 'bootstatus', argsMatch: udidC, delayMs: bootstatusDelayMs },
            { subcommand: 'rename', delayMs: 25 },
          ],
        },
      },
    )
  })

  it('W7: failure & secret-redaction resilience (malformed JSON, secret stderr, scrubbed env, hang timeout, stripXcrunFromPath)', async (t) => {
    if (!requireServerOrSkip(t)) return
    const secretGlpat = 'glpat-workloadsecret999'
    const secretBearer = 'Bearer tok_workload_secret_123456'
    const secretAnthropic = 'sk-ant-api03-workloadsecretkey'
    const secretAws = 'AKIAIOSFODNN7EXAMPLE'

    await withFakeServer(
      async ({ env, client }) => {
        // 1. One-shot malformed JSON on simctl list -> COMMAND_FAILED, then immediate recovery
        await env.setFaults([
          { subcommand: 'list', once: true, exitCode: 0, stdout: '{corrupt-json' },
        ])
        const malformedRes = await client.callTool('ios_simulator_list', {})
        assertToolError(malformedRes, 'COMMAND_FAILED')

        const recoveredList = await client.callTool<ListResultView>('ios_simulator_list', {})
        assert.equal(recoveredList.isError, false)
        assert.ok((recoveredList.structuredContent?.counts.total ?? 0) >= 8)

        // 2. Secret-bearing stderr on boot -> redacted in tool output & server stderr, then recovery
        await env.setFaults([
          {
            subcommand: 'boot',
            once: true,
            exitCode: 1,
            stderr: `failure ${secretGlpat} ${secretBearer} ${secretAnthropic} ${secretAws}`,
          },
        ])
        const secretBootErr = await client.callTool('ios_simulator_start', {
          udid: '22222222-2222-4222-8222-222222222201',
        })
        const parsedBootErr = assertToolError(secretBootErr, 'COMMAND_FAILED')
        const combinedOutput = `${parsedBootErr.text}\n${JSON.stringify(parsedBootErr.structuredContent ?? {})}\n${client.getStderr()}`
        for (const leaked of [secretGlpat, 'tok_workload_secret_123456', secretAnthropic, secretAws]) {
          assert.equal(combinedOutput.includes(leaked), false, `Secret "${leaked}" leaked in error/stderr`)
        }

        const recoveredBoot = await client.callTool<StartResultView>('ios_simulator_start', {
          udid: '22222222-2222-4222-8222-222222222201',
        })
        assert.equal(recoveredBoot.isError, false)

        // 3. One-shot slow/timeout fault -> client request timeout without crashing server -> ping + list recover
        await env.setFaults([{ subcommand: 'list', once: true, delayMs: 1_500 }])
        await assert.rejects(
          () => client.callTool('ios_simulator_list', {}, { timeoutMs: 400 }),
          /Timed out/i,
        )
        const pingRes = await client.ping()
        assert.deepEqual(pingRes.result, {})
        const postHangList = await client.callTool<ListResultView>('ios_simulator_list', {})
        assert.equal(postHangList.isError, false)

        // 4. Verify child env scrubbing in commandLog
        const cmdLog = await env.getCommandLog()
        assert.ok(cmdLog.length >= 4)
        for (const entry of cmdLog) {
          assert.equal(entry.envKeys.includes('GITHUB_TOKEN'), false)
          assert.equal(entry.envKeys.includes('AWS_SECRET_ACCESS_KEY'), false)
          assert.equal(entry.envKeys.includes('FASTLANE_SESSION'), false)
          assert.equal(entry.capturedEnv?.GITHUB_TOKEN, undefined)
          assert.equal(entry.capturedEnv?.AWS_SECRET_ACCESS_KEY, undefined)
          assert.equal(entry.capturedEnv?.FASTLANE_SESSION, undefined)
          assert.equal(entry.capturedEnv?.SIMCTL_CHILD_SAFE_VAR, 'ok-value')
        }

        // 5. Missing xcrun client against same dataDir fails lifecycle cleanly while UI snapshot stays up
        const noXcrunClient = await startMcpServer({ env, stripXcrunFromPath: true })
        try {
          await noXcrunClient.initialize()
          const noXcrunList = await noXcrunClient.callTool('ios_simulator_list', {})
          assertToolError(noXcrunList, 'UNSUPPORTED_PLATFORM')

          const noXcrunSnap = await noXcrunClient.callTool<HubView>('ios_ui_snapshot', {})
          assert.equal(noXcrunSnap.isError, false)
          assert.equal(noXcrunSnap.structuredContent?.hostSupported, false)
        } finally {
          await noXcrunClient.close()
        }
      },
      {
        seed: {
          captureEnvKeys: [
            'GITHUB_TOKEN',
            'AWS_SECRET_ACCESS_KEY',
            'FASTLANE_SESSION',
            'SIMCTL_CHILD_SAFE_VAR',
            'PATH',
          ],
        },
        extraEnv: {
          GITHUB_TOKEN: 'ghp_workload_secret_token',
          AWS_SECRET_ACCESS_KEY: 'aws_workload_secret_key',
          FASTLANE_SESSION: 'fastlane_workload_secret',
          SIMCTL_CHILD_SAFE_VAR: 'ok-value',
        },
      },
    )
  })

  it('W8: multi-family device fleet management across iPhone, iPad, Apple Watch, Apple TV, and Apple Vision', async (t) => {
    if (!requireServerOrSkip(t)) return
    await withFakeServer(async ({ client }) => {
      const dtsRes = await client.callTool<ManageDeviceTypesView>('ios_simulator_manage', {
        action: 'devicetypes',
      })
      const rtsRes = await client.callTool<ManageRuntimesView>('ios_simulator_manage', {
        action: 'runtimes',
        availableOnly: true,
      })
      assert.equal(dtsRes.isError, false)
      assert.equal(rtsRes.isError, false)

      const families = new Set((dtsRes.structuredContent?.deviceTypes ?? []).map((dt) => dt.productFamily))
      for (const expectedFamily of ['iPhone', 'iPad', 'Apple Watch', 'Apple TV', 'Apple Vision']) {
        assert.ok(families.has(expectedFamily), `Expected deviceType family ${expectedFamily}`)
      }

      const fleetSpecs = [
        {
          name: 'Fleet-iPhone',
          deviceType: 'iPhone 17',
          expectedRuntime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
          platform: 'iOS',
        },
        {
          name: 'Fleet-iPad',
          deviceType: 'iPad Pro 13-inch (M4)',
          expectedRuntime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
          platform: 'iOS',
        },
        {
          name: 'Fleet-Watch',
          deviceType: 'Apple Watch Series 11 (46mm)',
          expectedRuntime: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4',
          platform: 'watchOS',
        },
        {
          name: 'Fleet-TV',
          deviceType: 'Apple TV 4K (3rd generation)',
          expectedRuntime: 'com.apple.CoreSimulator.SimRuntime.tvOS-26-4',
          platform: 'tvOS',
        },
        {
          name: 'Fleet-Vision',
          deviceType: 'Apple Vision Pro',
          expectedRuntime: 'com.apple.CoreSimulator.SimRuntime.xrOS-26-4',
          platform: 'visionOS',
        },
      ] as const

      const createdUdids: string[] = []
      for (const spec of fleetSpecs) {
        const res = await client.callTool<CreateResultView>('ios_simulator_create', {
          name: spec.name,
          deviceType: spec.deviceType,
        })
        assert.equal(res.isError, false, `Failed creating ${spec.name}: ${res.text}`)
        assert.equal(res.structuredContent?.runtime, spec.expectedRuntime)
        const udid = res.structuredContent?.udid
        assert.ok(udid)
        createdUdids.push(udid)
      }

      const watchAudit = await client.callTool<ListResultView>('ios_simulator_list', { platform: 'watchOS' })
      assert.equal(watchAudit.structuredContent?.devices.length, 1)
      assert.equal(watchAudit.structuredContent?.devices[0]?.name, 'Fleet-Watch')

      const tvAudit = await client.callTool<ListResultView>('ios_simulator_list', { platform: 'tvOS' })
      assert.equal(tvAudit.structuredContent?.devices.length, 1)
      assert.equal(tvAudit.structuredContent?.devices[0]?.name, 'Fleet-TV')

      const visionAudit = await client.callTool<ListResultView>('ios_simulator_list', { platform: 'visionOS' })
      assert.equal(visionAudit.structuredContent?.devices.length, 1)
      assert.equal(visionAudit.structuredContent?.devices[0]?.name, 'Fleet-Vision')

      // Boot cross-platform subset
      const phoneUdid = createdUdids[0]
      const watchUdid = createdUdids[2]
      const tvUdid = createdUdids[3]
      assert.ok(phoneUdid && watchUdid && tvUdid)
      const startPhone = await client.callTool<StartResultView>('ios_simulator_start', { udid: phoneUdid })
      const startWatch = await client.callTool<StartResultView>('ios_simulator_start', { udid: watchUdid })
      const startTv = await client.callTool<StartResultView>('ios_simulator_start', { udid: tvUdid })
      assert.equal(startPhone.isError, false)
      assert.equal(startWatch.isError, false)
      assert.equal(startTv.isError, false)

      const bootedAudit = await client.callTool<ListResultView>('ios_simulator_list', { state: 'Booted' })
      assert.ok((bootedAudit.structuredContent?.devices.length ?? 0) >= 4)

      const stopAll = await client.callTool<StopResultView>('ios_simulator_stop', { all: true })
      assert.equal(stopAll.isError, false)

      const zeroBooted = await client.callTool<ListResultView>('ios_simulator_list', { state: 'Booted' })
      assert.equal(zeroBooted.structuredContent?.devices.length, 0)

      for (const udid of createdUdids) {
        const del = await client.callTool<DeleteResultView>('ios_simulator_delete', { udid })
        assert.equal(del.isError, false)
      }

      const postCleanupWatch = await client.callTool<ListResultView>('ios_simulator_list', { platform: 'watchOS' })
      assert.equal(postCleanupWatch.structuredContent?.devices.length, 0)
    })
  })
})
