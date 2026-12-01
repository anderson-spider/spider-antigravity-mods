import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { promisify } from 'node:util'
import { crc32 } from './fake-xcrun.ts'
import { requireServerOrSkip, startMcpServer, type McpClient } from './harness.ts'

const execFileAsync = promisify(execFile)

interface RealSimctlRuntime {
  identifier: string
  name: string
  platform?: string
  version: string
  isAvailable: boolean
  supportedDeviceTypes?: Array<{
    identifier: string
    name: string
    productFamily?: string
  }>
}

interface RealSimctlDeviceType {
  identifier: string
  name: string
  productFamily?: string
}

interface RealSimctlDevice {
  udid: string
  name: string
  state: string
}

interface ListResultView {
  devices: Array<{ udid: string; name: string; state: string; runtimeIdentifier: string }>
  counts: { total: number; booted: number; shutdown: number; unavailable: number }
}

interface CreateResultView {
  udid: string
  name: string
  deviceType: string
  runtime: string
  device: { udid: string; name: string; state: string }
}

interface StartResultView {
  device: { udid: string; name: string; state: string }
  alreadyBooted: boolean
  bootWaited: boolean
  guiOpened: boolean
}

interface StopResultView {
  stopped: Array<{ udid: string; state: string }>
  alreadyShutdown: boolean
}

interface DeleteResultView {
  deleted: Array<{ udid: string }>
}

interface ManageRuntimesView {
  action: 'runtimes'
  runtimes: RealSimctlRuntime[]
}

interface ManageDeviceTypesView {
  action: 'devicetypes'
  deviceTypes: RealSimctlDeviceType[]
}

interface ManageScreenshotView {
  action: 'screenshot'
  mimeType: string
  byteLength: number
  pngBase64?: string
}

function extractImageBlockBase64(res: { content: Array<{ type: string; data?: unknown }> }): string {
  const block = res.content.find((c) => c.type === 'image')
  assert.ok(block !== undefined && typeof block.data === 'string' && block.data.length > 0, 'Expected image content block')
  return block.data
}

function verifyValidRealPngBase64(b64: string): void {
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

async function probeRealSimctl(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const { stdout } = await execFileAsync('xcrun', ['simctl', 'list', '--json'], {
      timeout: 15_000,
    })
    const parsed = JSON.parse(stdout) as {
      runtimes?: RealSimctlRuntime[]
      devicetypes?: RealSimctlDeviceType[]
    }
    const availableIosRuntimes = (parsed.runtimes ?? []).filter(
      (rt) => rt.isAvailable && (rt.platform === 'iOS' || rt.identifier.includes('SimRuntime.iOS-')),
    )
    if (availableIosRuntimes.length === 0) {
      return { ok: false, reason: 'No available iOS simulator runtime installed for real simctl E2E' }
    }
    const allPhoneTypes = new Set(
      (parsed.devicetypes ?? [])
        .filter((dt) => dt.productFamily === 'iPhone' || dt.name.includes('iPhone'))
        .map((dt) => dt.identifier),
    )
    const hasCompatiblePair = availableIosRuntimes.some((rt) =>
      (rt.supportedDeviceTypes ?? []).some(
        (ref) => ref.productFamily === 'iPhone' || allPhoneTypes.has(ref.identifier),
      ),
    )
    if (!hasCompatiblePair && allPhoneTypes.size === 0) {
      return { ok: false, reason: 'No compatible iPhone deviceType found for real simctl E2E' }
    }
    return { ok: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, reason: `xcrun simctl unavailable on this host: ${msg}` }
  }
}

describe('Conditional macOS Real xcrun simctl E2E', () => {
  it(
    'executes full opaque-box MCP lifecycle against real xcrun simctl with guaranteed cleanup',
    { timeout: 240_000 },
    async (t) => {
      if (!requireServerOrSkip(t)) return
      if (process.platform !== 'darwin') {
        t.skip('Real xcrun simctl E2E requires macOS (darwin)')
        return
      }
      if (process.env.CI && process.env.E2E_REAL_SIMCTL !== '1') {
        t.skip('Real xcrun simctl E2E is opt-in on CI runners (set E2E_REAL_SIMCTL=1 to run)')
        return
      }

      const probe = await probeRealSimctl()
      if (!probe.ok) {
        t.skip(probe.reason)
        return
      }

      const tempDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ios-hub-real-e2e-'))
      const uniqueName = `IoshubE2E-${Date.now()}-${randomBytes(4).toString('hex')}`
      let client: McpClient | undefined
      let createdUdid: string | undefined
      let deletedConfirmed = false
      let tryErr: unknown = undefined

      try {
        // Real /usr/bin/xcrun — do NOT pass fake env shims, and NEVER open Simulator GUI.
        client = await startMcpServer({
          dataDir: tempDataDir,
          requestTimeoutMs: 30_000,
        })

        const init = await client.initialize()
        assert.equal(init.serverInfo.name, 'ios-device-hub')

        const tools = await client.listTools()
        const toolNames = new Set(tools.map((tool) => tool.name))
        for (const required of [
          'ios_simulator_list',
          'ios_simulator_start',
          'ios_simulator_stop',
          'ios_simulator_create',
          'ios_simulator_delete',
          'ios_simulator_manage',
          'ios_device_hub',
        ]) {
          assert.ok(toolNames.has(required), `Missing required MCP tool: ${required}`)
        }

        const rtsRes = await client.callTool<ManageRuntimesView>('ios_simulator_manage', {
          action: 'runtimes',
          availableOnly: true,
        })
        assert.equal(rtsRes.isError, false, `Failed listing runtimes: ${rtsRes.text}`)

        const dtsRes = await client.callTool<ManageDeviceTypesView>('ios_simulator_manage', {
          action: 'devicetypes',
        })
        assert.equal(dtsRes.isError, false, `Failed listing device types: ${dtsRes.text}`)

        const iosRuntimes = (rtsRes.structuredContent?.runtimes ?? [])
          .filter((rt) => rt.isAvailable && (rt.platform === 'iOS' || rt.identifier.includes('SimRuntime.iOS-')))
          .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
        assert.ok(iosRuntimes.length >= 1, 'Expected at least one available iOS runtime')

        const phoneTypeIds = new Set(
          (dtsRes.structuredContent?.deviceTypes ?? [])
            .filter((dt) => dt.productFamily === 'iPhone' || dt.name.includes('iPhone'))
            .map((dt) => dt.identifier),
        )

        let chosenRuntimeId: string | undefined
        let chosenDeviceTypeId: string | undefined
        for (const rt of iosRuntimes) {
          const ref = (rt.supportedDeviceTypes ?? []).find(
            (item) => item.productFamily === 'iPhone' || phoneTypeIds.has(item.identifier),
          )
          if (ref) {
            chosenRuntimeId = rt.identifier
            chosenDeviceTypeId = ref.identifier
            break
          }
        }
        if (!chosenRuntimeId || !chosenDeviceTypeId) {
          chosenRuntimeId = iosRuntimes[0]?.identifier
          chosenDeviceTypeId = [...phoneTypeIds][0]
        }
        assert.ok(chosenRuntimeId && chosenDeviceTypeId, 'Could not find compatible iOS runtime and iPhone deviceType')

        const created = await client.callTool<CreateResultView>('ios_simulator_create', {
          name: uniqueName,
          deviceType: chosenDeviceTypeId,
          runtime: chosenRuntimeId,
        })
        assert.equal(created.isError, false, `Failed creating real simulator: ${created.text}`)
        createdUdid = created.structuredContent?.udid
        assert.ok(createdUdid && createdUdid.length > 0)

        const preBootList = await client.callTool<ListResultView>('ios_simulator_list', {
          query: uniqueName,
        })
        assert.equal(preBootList.isError, false)
        const foundPreBoot = preBootList.structuredContent?.devices.find((d) => d.udid === createdUdid)
        assert.ok(foundPreBoot, 'Created simulator must appear in ios_simulator_list')
        assert.equal(foundPreBoot.state, 'Shutdown')

        const started = await client.callTool<StartResultView>(
          'ios_simulator_start',
          {
            udid: createdUdid,
            waitForBoot: true,
            openGui: false,
          },
          { timeoutMs: 120_000 },
        )
        assert.equal(started.isError, false, `Failed booting real simulator: ${started.text}`)
        assert.equal(started.structuredContent?.device.state, 'Booted')
        assert.equal(started.structuredContent?.guiOpened, false)
        assert.equal(started.structuredContent?.bootWaited, true)

        const shot = await client.callTool<ManageScreenshotView>(
          'ios_simulator_manage',
          {
            action: 'screenshot',
            udid: createdUdid,
          },
          { timeoutMs: 30_000 },
        )
        assert.equal(shot.isError, false, `Failed capturing screenshot: ${shot.text}`)
        assert.equal(shot.structuredContent?.mimeType, 'image/png')
        assert.equal(shot.structuredContent?.pngBase64, undefined)
        assert.ok((shot.structuredContent?.byteLength ?? 0) >= 8)
        verifyValidRealPngBase64(extractImageBlockBase64(shot))

        const stopped = await client.callTool<StopResultView>(
          'ios_simulator_stop',
          { udid: createdUdid },
          { timeoutMs: 30_000 },
        )
        assert.equal(stopped.isError, false, `Failed stopping real simulator: ${stopped.text}`)
        assert.equal(stopped.structuredContent?.stopped[0]?.udid, createdUdid)
        assert.equal(stopped.structuredContent?.stopped[0]?.state, 'Shutdown')

        const deleted = await client.callTool<DeleteResultView>(
          'ios_simulator_delete',
          { udid: createdUdid },
          { timeoutMs: 30_000 },
        )
        assert.equal(deleted.isError, false, `Failed deleting real simulator: ${deleted.text}`)
        assert.ok(deleted.structuredContent?.deleted.some((d) => d.udid === createdUdid))
        deletedConfirmed = true

        const postDeleteList = await client.callTool<ListResultView>('ios_simulator_list', {
          query: uniqueName,
        })
        assert.equal(postDeleteList.isError, false)
        assert.equal(postDeleteList.structuredContent?.devices.length, 0)
        assert.equal(client.getProtocolError(), undefined)
      } catch (err) {
        tryErr = err
        throw err
      } finally {
        if (client && createdUdid && !deletedConfirmed) {
          const fallbackDel = await client
            .callTool('ios_simulator_delete', { udid: createdUdid, force: true }, { timeoutMs: 30_000 })
            .catch(() => undefined)
          if (fallbackDel && !fallbackDel.isError) {
            deletedConfirmed = true
          }
        }
        if (client) {
          await client.close().catch(() => undefined)
        }
        if (!deletedConfirmed) {
          if (createdUdid) {
            await execFileAsync('xcrun', ['simctl', 'shutdown', createdUdid], { timeout: 15_000 }).catch(
              () => undefined,
            )
            await execFileAsync('xcrun', ['simctl', 'delete', createdUdid], { timeout: 15_000 }).catch(
              () => undefined,
            )
          } else {
            // Fallback cleanup when create failed or timed out after creating the simulator on host
            try {
              const { stdout: orphanStdout } = await execFileAsync('xcrun', ['simctl', 'list', '--json', 'devices'], {
                timeout: 15_000,
              })
              const orphanParsed = JSON.parse(orphanStdout) as { devices?: Record<string, RealSimctlDevice[]> }
              const orphanMatches = Object.values(orphanParsed.devices ?? {})
                .flat()
                .filter((d) => d.name === uniqueName)
              for (const dev of orphanMatches) {
                await execFileAsync('xcrun', ['simctl', 'shutdown', dev.udid], { timeout: 15_000 }).catch(
                  () => undefined,
                )
                await execFileAsync('xcrun', ['simctl', 'delete', dev.udid], { timeout: 15_000 }).catch(
                  () => undefined,
                )
              }
            } catch {
              // Never mask tryErr during orphan discovery
            }
          }
        }
        await fsp.rm(tempDataDir, { recursive: true, force: true }).catch(() => undefined)

        try {
          const { stdout } = await execFileAsync('xcrun', ['simctl', 'list', '--json', 'devices'], {
            timeout: 15_000,
          })
          const hostDevices = JSON.parse(stdout) as { devices?: Record<string, RealSimctlDevice[]> }
          const leaked = Object.values(hostDevices.devices ?? {})
            .flat()
            .filter((d) => d.name.startsWith('IoshubE2E-'))
          if (tryErr === undefined) {
            assert.equal(
              leaked.length,
              0,
              `Temporary E2E simulator(s) leaked on host: ${JSON.stringify(leaked)}`,
            )
          } else if (leaked.length > 0) {
            console.error(`Temporary E2E simulator(s) leaked on host after test failure: ${JSON.stringify(leaked)}`)
          }
        } catch (leakCheckErr) {
          if (tryErr === undefined) {
            throw leakCheckErr
          }
          console.error(`Failed checking for leaked E2E simulators after test failure: ${String(leakCheckErr)}`)
        }
      }
    },
  )
})
