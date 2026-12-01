import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createLifecycleService, LifecycleError } from '../server/lifecycle.ts'
import type { CommandResult, SimctlDeps } from '../server/simctl.ts'
import { createStore } from '../server/store.ts'

interface FakeDeviceRecord {
  udid: string
  name: string
  state: string
  isAvailable: boolean
  availabilityError?: string
  deviceTypeIdentifier: string
  runtimeIdentifier: string
}

interface FakeHarnessOptions {
  platform?: NodeJS.Platform
  delayMs?: number
  failNextCommand?: { subcommand: string; result: CommandResult }
}

function createFakeSimctlHarness(options: FakeHarnessOptions = {}) {
  const commandLog: string[][] = []
  const openedGuiUdids: Array<string | undefined> = []
  const tempFiles = new Map<string, Buffer>()
  let nextUuidCounter = 100
  let inFlightMutations = 0
  let maxObservedOverlap = 0
  let activePerUdid = new Map<string, number>()
  let maxPerUdidOverlap = 0

  const deviceTypes = [
    {
      productFamily: 'iPhone',
      bundlePath: '/dt/iPhone 17',
      maxRuntimeVersion: 4294967295,
      maxRuntimeVersionString: '65535.255.255',
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      modelIdentifier: 'iPhone18,3',
      minRuntimeVersionString: '26.0.0',
      minRuntimeVersion: 1703936,
      name: 'iPhone 17',
    },
    {
      productFamily: 'iPhone',
      bundlePath: '/dt/iPhone 18 Pro',
      maxRuntimeVersion: 4294967295,
      maxRuntimeVersionString: '65535.255.255',
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
      modelIdentifier: 'iPhone19,1',
      minRuntimeVersionString: '27.0.0',
      minRuntimeVersion: 1769472,
      name: 'iPhone 18 Pro',
    },
    {
      productFamily: 'Apple Watch',
      bundlePath: '/dt/Watch',
      maxRuntimeVersion: 4294967295,
      maxRuntimeVersionString: '65535.255.255',
      identifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11',
      modelIdentifier: 'Watch7,10',
      minRuntimeVersionString: '11.0.0',
      minRuntimeVersion: 720896,
      name: 'Apple Watch Series 11',
    },
  ]

  const runtimes = [
    {
      isAvailable: true,
      version: '26.5',
      isInternal: false,
      buildversion: '23F79',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [
        {
          bundlePath: '/dt/iPhone 17',
          name: 'iPhone 17',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        },
      ],
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      platform: 'iOS',
      bundlePath: '/rt/iOS-26-5',
      runtimeRoot: '/rt/iOS-26-5/root',
      name: 'iOS 26.5',
    },
    {
      isAvailable: true,
      version: '27.0',
      isInternal: false,
      buildversion: '24A100',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [
        {
          bundlePath: '/dt/iPhone 17',
          name: 'iPhone 17',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        },
        {
          bundlePath: '/dt/iPhone 18 Pro',
          name: 'iPhone 18 Pro',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
        },
      ],
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
      platform: 'iOS',
      bundlePath: '/rt/iOS-27-0',
      runtimeRoot: '/rt/iOS-27-0/root',
      name: 'iOS 27.0',
    },
    {
      isAvailable: false,
      availabilityError: 'runtime profile not found',
      version: '26.4',
      isInternal: false,
      buildversion: '23E200',
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [
        {
          bundlePath: '/dt/iPhone 17',
          name: 'iPhone 17',
          productFamily: 'iPhone',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        },
      ],
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
      platform: 'iOS',
      bundlePath: '/rt/iOS-26-4',
      runtimeRoot: '/rt/iOS-26-4/root',
      name: 'iOS 26.4',
    },
  ]

  let devices: FakeDeviceRecord[] = [
    {
      udid: '11111111-1111-4111-8111-111111111111',
      name: 'iPhone 17',
      state: 'Shutdown',
      isAvailable: true,
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
    },
    {
      udid: '22222222-2222-4222-8222-222222222222',
      name: 'iPhone 17',
      state: 'Booted',
      isAvailable: true,
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
    },
    {
      udid: '33333333-3333-4333-8333-333333333333',
      name: 'Broken Sim',
      state: 'Shutdown',
      isAvailable: false,
      availabilityError: 'runtime profile not found',
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
    },
  ]

  function buildListPayload(scope?: string): string {
    const grouped: Record<string, FakeDeviceRecord[]> = {}
    for (const dev of devices) {
      const list = grouped[dev.runtimeIdentifier] ?? []
      list.push(dev)
      grouped[dev.runtimeIdentifier] = list
    }
    if (scope === 'runtimes') return JSON.stringify({ runtimes })
    if (scope === 'devicetypes') return JSON.stringify({ devicetypes: deviceTypes })
    if (scope === 'devices') return JSON.stringify({ devices: grouped })
    return JSON.stringify({ devicetypes: deviceTypes, runtimes, devices: grouped, pairs: {} })
  }

  async function maybeDelay() {
    if (options.delayMs && options.delayMs > 0) {
      await new Promise((r) => setTimeout(r, options.delayMs))
    }
  }

  let nextFail = options.failNextCommand

  const deps: SimctlDeps = {
    platform: options.platform ?? 'darwin',
    async execSimctl(args, execOptions) {
      commandLog.push([...args])
      const subcommand = args[0] ?? ''

      if (nextFail && nextFail.subcommand === subcommand) {
        const result = nextFail.result
        nextFail = undefined
        return result
      }

      if (subcommand === 'list') {
        const scope = args[2]
        return { exitCode: 0, stdout: buildListPayload(scope), stderr: '' }
      }

      const targetUdid = subcommand === 'create' ? undefined : args[1]
      inFlightMutations += 1
      if (inFlightMutations > maxObservedOverlap) maxObservedOverlap = inFlightMutations
      if (targetUdid) {
        const nextCount = (activePerUdid.get(targetUdid) ?? 0) + 1
        activePerUdid.set(targetUdid, nextCount)
        if (nextCount > maxPerUdidOverlap) maxPerUdidOverlap = nextCount
      }

      try {
        await maybeDelay()

        if (subcommand === 'boot') {
          const udid = args[1] ?? ''
          const dev = devices.find((d) => d.udid === udid)
          if (!dev) return { exitCode: 148, stdout: '', stderr: `Invalid device: ${udid}` }
          if (dev.state === 'Booted') {
            return {
              exitCode: 149,
              stdout: '',
              stderr: 'Unable to boot device in current state: Booted (domain=com.apple.CoreSimulator.SimError, code=405)',
            }
          }
          dev.state = 'Booted'
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        if (subcommand === 'bootstatus') {
          execOptions?.onStdoutLine?.('Status=2 (Waiting on Data Migration), isTerminal=NO')
          execOptions?.onStdoutLine?.('Status=4 (Finished), isTerminal=YES')
          const dev = devices.find((d) => d.udid === args[1])
          if (dev) dev.state = 'Booted'
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        if (subcommand === 'shutdown') {
          const target = args[1] ?? ''
          if (target === 'booted') {
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          const dev = devices.find((d) => d.udid === target)
          if (!dev) return { exitCode: 148, stdout: '', stderr: `Invalid device: ${target}` }
          if (dev.state === 'Shutdown') {
            return { exitCode: 149, stdout: '', stderr: 'Unable to shutdown device in current state: Shutdown' }
          }
          dev.state = 'Shutdown'
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        if (subcommand === 'create') {
          const name = args[1] ?? ''
          const deviceTypeIdentifier = args[2] ?? ''
          const runtimeIdentifier = args[3] ?? 'com.apple.CoreSimulator.SimRuntime.iOS-27-0'
          nextUuidCounter += 1
          const udid = `AAAAAAAA-AAAA-4AAA-8AAA-000000000${nextUuidCounter}`
          devices.push({
            udid,
            name,
            state: 'Shutdown',
            isAvailable: true,
            deviceTypeIdentifier,
            runtimeIdentifier,
          })
          return { exitCode: 0, stdout: `${udid}\n`, stderr: '' }
        }

        if (subcommand === 'delete') {
          const target = args[1] ?? ''
          if (target === 'unavailable') {
            devices = devices.filter((d) => d.isAvailable)
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          const before = devices.length
          devices = devices.filter((d) => d.udid !== target)
          if (devices.length === before) {
            return { exitCode: 148, stdout: '', stderr: `Invalid device: ${target}` }
          }
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        if (subcommand === 'erase') {
          const dev = devices.find((d) => d.udid === args[1])
          if (!dev) return { exitCode: 148, stdout: '', stderr: 'Invalid device' }
          if (dev.state !== 'Shutdown') {
            return { exitCode: 149, stdout: '', stderr: 'Unable to erase contents and settings in current state: Booted' }
          }
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        if (subcommand === 'rename') {
          const dev = devices.find((d) => d.udid === args[1])
          if (!dev) return { exitCode: 148, stdout: '', stderr: 'Invalid device' }
          dev.name = args[2] ?? dev.name
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        if (subcommand === 'io' && args[2] === 'screenshot') {
          const outputPath = args[args.length - 1] ?? ''
          tempFiles.set(outputPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
          return { exitCode: 0, stdout: '', stderr: '' }
        }

        return { exitCode: 1, stdout: '', stderr: `Unexpected simctl subcommand: ${subcommand}` }
      } finally {
        inFlightMutations -= 1
        if (targetUdid) {
          activePerUdid.set(targetUdid, Math.max(0, (activePerUdid.get(targetUdid) ?? 1) - 1))
        }
      }
    },
    async openSimulatorApp(udid) {
      openedGuiUdids.push(udid)
      return { exitCode: 0, stdout: '', stderr: '' }
    },
    async readTempPngAndRemove(filePath) {
      const buf = tempFiles.get(filePath)
      tempFiles.delete(filePath)
      if (!buf) {
        throw new Error(`Temp screenshot not found: ${filePath}`)
      }
      return buf.toString('base64')
    },
    createTempPngPath() {
      return `/virtual/tmp/shot-${tempFiles.size + 1}.png`
    },
  }

  return {
    deps,
    commandLog,
    openedGuiUdids,
    tempFiles,
    getDevices: () => devices,
    getMaxObservedOverlap: () => maxObservedOverlap,
    getMaxPerUdidOverlap: () => maxPerUdidOverlap,
    setFailNextCommand(subcommand: string, result: CommandResult) {
      nextFail = { subcommand, result }
    },
  }
}

describe('lifecycle service', () => {
  test('rejects non-darwin platforms without invoking execSimctl', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const harness = createFakeSimctlHarness({ platform })
      const service = createLifecycleService(harness.deps)

      await assert.rejects(
        () => service.list(),
        (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
      )
      await assert.rejects(
        () => service.start({ udid: '11111111-1111-4111-8111-111111111111' }),
        (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
      )
      await assert.rejects(
        () => service.stop({ all: true }),
        (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
      )
      await assert.rejects(
        () => service.create({ name: 'Test', deviceType: 'iPhone 17' }),
        (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
      )
      await assert.rejects(
        () => service.delete({ unavailable: true }),
        (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
      )
      await assert.rejects(
        () => service.manage({ action: 'runtimes' }),
        (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
      )
      assert.equal(harness.commandLog.length, 0)
    }
  })

  test('list filters by state, runtime, platform, availableOnly, and query with accurate counts', async () => {
    const harness = createFakeSimctlHarness()
    const service = createLifecycleService(harness.deps)

    const all = await service.list({ includeRuntimes: true, includeDeviceTypes: true })
    assert.deepEqual(all.counts, { total: 3, booted: 1, shutdown: 2, unavailable: 1 })
    assert.equal(all.runtimes?.length, 3)
    assert.equal(all.deviceTypes?.length, 3)

    const booted = await service.list({ state: 'Booted', runtime: '27.0' })
    assert.equal(booted.devices.length, 1)
    assert.equal(booted.devices[0]?.udid, '22222222-2222-4222-8222-222222222222')

    const available = await service.list({ availableOnly: true, query: 'iphone 17' })
    assert.equal(available.devices.length, 2)
    assert.equal(available.counts.unavailable, 0)
  })

  test('start handles UDID, ambiguity, disambiguation, boot guards, waitForBoot, and openGui', async () => {
    const harness = createFakeSimctlHarness()
    const service = createLifecycleService(harness.deps)

    // Missing identifier
    await assert.rejects(
      () => service.start({}),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )

    // Ambiguous name
    await assert.rejects(
      () => service.start({ name: 'iPhone 17' }),
      (err: unknown) =>
        err instanceof LifecycleError &&
        err.code === 'AMBIGUOUS_NAME' &&
        (err.candidates?.length ?? 0) === 2,
    )

    // Already booted without ignoreIfBooted
    await assert.rejects(
      () => service.start({ name: 'iPhone 17', runtime: 'iOS 27.0' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )

    // Already booted with ignoreIfBooted
    const idempotent = await service.start({
      name: 'iPhone 17',
      runtime: 'iOS 27.0',
      ignoreIfBooted: true,
      openGui: true,
    })
    assert.equal(idempotent.alreadyBooted, true)
    assert.equal(idempotent.guiOpened, true)

    // Unavailable device
    await assert.rejects(
      () => service.start({ udid: '33333333-3333-4333-8333-333333333333' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'UNAVAILABLE_RUNTIME',
    )

    // Boot shutdown device with runtime disambiguation, arch, waitForBoot, and openGui
    const progressEvents: string[] = []
    const started = await service.start(
      {
        name: 'iPhone 17',
        runtime: '26.5',
        arch: 'arm64',
        waitForBoot: true,
        openGui: true,
      },
      { onProgress: (msg) => progressEvents.push(msg) },
    )
    assert.equal(started.alreadyBooted, false)
    assert.equal(started.bootWaited, true)
    assert.equal(started.guiOpened, true)
    assert.equal(started.device.state, 'Booted')
    assert.equal(progressEvents.length, 2)
    assert.ok(
      harness.commandLog.some(
        (cmd) => cmd[0] === 'boot' && cmd[1] === '11111111-1111-4111-8111-111111111111' && cmd[2] === '--arch=arm64',
      ),
    )
  })

  test('stop enforces Shutdown guards and avoids simctl shutdown booted no-op', async () => {
    const harness = createFakeSimctlHarness()
    const service = createLifecycleService(harness.deps)

    // Stopping Shutdown simulator without ignoreIfShutdown fails
    await assert.rejects(
      () => service.stop({ udid: '11111111-1111-4111-8111-111111111111' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )

    const ignored = await service.stop({
      udid: '11111111-1111-4111-8111-111111111111',
      ignoreIfShutdown: true,
    })
    assert.deepEqual(ignored, { stopped: [], alreadyShutdown: true })

    // Stop all shuts down running simulators
    const stoppedAll = await service.stop({ all: true })
    assert.equal(stoppedAll.alreadyShutdown, false)
    assert.equal(stoppedAll.stopped.length, 1)
    assert.equal(stoppedAll.stopped[0]?.state, 'Shutdown')

    // Stop all when 0 booted does NOT run `simctl shutdown booted`
    const countBefore = harness.commandLog.length
    const noneRunning = await service.stop({ all: true })
    assert.deepEqual(noneRunning, { stopped: [], alreadyShutdown: true })
    assert.equal(
      harness.commandLog.slice(countBefore).some((cmd) => cmd[0] === 'shutdown'),
      false,
    )

    await assert.rejects(
      () => service.stop({ all: true, ignoreIfShutdown: false }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
  })

  test('create validates name, deviceType, runtime, compatibility, and duplicates', async () => {
    const harness = createFakeSimctlHarness()
    const service = createLifecycleService(harness.deps)

    await assert.rejects(
      () => service.create({ name: '   ', deviceType: 'iPhone 17' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )

    await assert.rejects(
      () => service.create({ name: 'Demo', deviceType: 'NoSuchPhone' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_DEVICE_TYPE',
    )

    await assert.rejects(
      () => service.create({ name: 'Demo', deviceType: 'iPhone 17', runtime: 'iOS 26.4' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'UNAVAILABLE_RUNTIME',
    )

    await assert.rejects(
      () => service.create({ name: 'Demo', deviceType: 'iPhone 18 Pro', runtime: 'iOS 26.5' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INCOMPATIBLE_PAIR',
    )

    await assert.rejects(
      () => service.create({ name: 'WatchSim', deviceType: 'Apple Watch Series 11' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'UNAVAILABLE_RUNTIME',
    )

    // Duplicate on iOS 27.0 (where 'iPhone 17' already exists)
    await assert.rejects(
      () => service.create({ name: 'iPhone 17', deviceType: 'iPhone 17' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'DUPLICATE_SIMULATOR',
    )

    // Same name on different runtime (iOS 26.5 already has 'iPhone 17', create 'UniquePhone' on omitted runtime -> picks iOS 27.0)
    const created = await service.create({ name: 'UniquePhone', deviceType: 'iPhone 17' })
    assert.equal(created.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-27-0')
    assert.equal(created.name, 'UniquePhone')

    // allowDuplicateName bypasses duplicate check
    const dupAllowed = await service.create({
      name: 'UniquePhone',
      deviceType: 'iPhone 17',
      allowDuplicateName: true,
    })
    assert.notEqual(dupAllowed.udid, created.udid)
  })

  test('delete guards Booted unless force=true, deletes unavailable, and unpins from store', async () => {
    const harness = createFakeSimctlHarness()
    const store = createStore(undefined)
    await store.togglePin('22222222-2222-4222-8222-222222222222', true)
    const service = createLifecycleService(harness.deps, store)

    // Booted cannot be deleted without force
    await assert.rejects(
      () => service.delete({ udid: '22222222-2222-4222-8222-222222222222' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )

    // force=true shuts down then deletes and unpins
    const forced = await service.delete({ udid: '22222222-2222-4222-8222-222222222222', force: true })
    assert.equal(forced.wasBootedStopped, true)
    assert.equal(forced.deleted.length, 1)
    assert.deepEqual((await store.load()).pinnedUdids, [])

    // unavailable=true removes unavailable devices
    const unavail = await service.delete({ unavailable: true })
    assert.equal(unavail.deleted.length, 1)
    assert.equal(unavail.deleted[0]?.udid, '33333333-3333-4333-8333-333333333333')

    // second unavailable=true is a clean empty list
    const unavailAgain = await service.delete({ unavailable: true })
    assert.deepEqual(unavailAgain, { deleted: [], wasBootedStopped: false })
  })

  test('manage covers runtimes, devicetypes, bootstatus, erase, rename, open_gui, and screenshot', async () => {
    const harness = createFakeSimctlHarness()
    const service = createLifecycleService(harness.deps)

    const rtRes = await service.manage({ action: 'runtimes', availableOnly: true })
    assert.equal(rtRes.action, 'runtimes')
    if (rtRes.action === 'runtimes') {
      assert.equal(rtRes.runtimes.length, 2)
    }

    const dtRes = await service.manage({ action: 'devicetypes' })
    assert.equal(dtRes.action, 'devicetypes')

    // Erase booted -> INVALID_STATE
    await assert.rejects(
      () => service.manage({ action: 'erase', udid: '22222222-2222-4222-8222-222222222222' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )

    // Erase shutdown -> succeeds
    const erased = await service.manage({ action: 'erase', udid: '11111111-1111-4111-8111-111111111111' })
    assert.equal(erased.action, 'erase')

    // Rename validation & success
    await assert.rejects(
      () => service.manage({ action: 'rename', udid: '11111111-1111-4111-8111-111111111111', newName: '  ' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )
    const renamed = await service.manage({
      action: 'rename',
      udid: '11111111-1111-4111-8111-111111111111',
      newName: 'iPhone 17 QA',
    })
    assert.equal(renamed.action, 'rename')
    if (renamed.action === 'rename') {
      assert.equal(renamed.device.name, 'iPhone 17 QA')
    }

    // Open GUI
    const gui = await service.manage({ action: 'open_gui', udid: '22222222-2222-4222-8222-222222222222' })
    assert.equal(gui.action, 'open_gui')
    assert.deepEqual(harness.openedGuiUdids, ['22222222-2222-4222-8222-222222222222'])

    // Screenshot on Shutdown -> INVALID_STATE without calling simctl io
    await assert.rejects(
      () => service.manage({ action: 'screenshot', udid: '11111111-1111-4111-8111-111111111111' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
    assert.equal(
      harness.commandLog.some((cmd) => cmd[0] === 'io'),
      false,
    )

    // Screenshot on Booted -> returns PNG base64 and cleans up temp file
    const shot = await service.manage({ action: 'screenshot', udid: '22222222-2222-4222-8222-222222222222' })
    assert.equal(shot.action, 'screenshot')
    if (shot.action === 'screenshot') {
      assert.equal(shot.mimeType, 'image/png')
      assert.equal(Buffer.from(shot.pngBase64, 'base64').subarray(0, 4).toString('hex'), '89504e47')
      assert.equal(harness.tempFiles.size, 0)
    }

    // Bootstatus on Shutdown -> INVALID_STATE
    await assert.rejects(
      () => service.manage({ action: 'bootstatus', udid: '11111111-1111-4111-8111-111111111111' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )

    // Bootstatus on Booted -> streams progress
    const progress: string[] = []
    const bs = await service.manage(
      { action: 'bootstatus', udid: '22222222-2222-4222-8222-222222222222' },
      { onProgress: (m) => progress.push(m) },
    )
    assert.equal(bs.action, 'bootstatus')
    assert.equal(progress.length, 2)
  })

  test('KeyedMutex serializes same-UDID mutations and duplicate creates while allowing different-UDID concurrency', async () => {
    const harness = createFakeSimctlHarness({ delayMs: 25 })
    const service = createLifecycleService(harness.deps)

    // Same UDID concurrent rename mutations must not overlap
    await Promise.all([
      service.manage({ action: 'rename', udid: '11111111-1111-4111-8111-111111111111', newName: 'Name A' }),
      service.manage({ action: 'rename', udid: '11111111-1111-4111-8111-111111111111', newName: 'Name B' }),
    ])
    assert.equal(harness.getMaxPerUdidOverlap(), 1)

    // Different UDID concurrent mutations may overlap
    await Promise.all([
      service.manage({ action: 'rename', udid: '11111111-1111-4111-8111-111111111111', newName: 'Name C' }),
      service.manage({ action: 'rename', udid: '22222222-2222-4222-8222-222222222222', newName: 'Name D' }),
    ])
    assert.equal(harness.getMaxObservedOverlap(), 2)

    // Concurrent duplicate creates serialize so second fails with DUPLICATE_SIMULATOR
    const results = await Promise.allSettled([
      service.create({ name: 'RaceSim', deviceType: 'iPhone 17' }),
      service.create({ name: 'RaceSim', deviceType: 'iPhone 17' }),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(rejected.length, 1)
    assert.ok(
      rejected[0]?.status === 'rejected' &&
        rejected[0].reason instanceof LifecycleError &&
        rejected[0].reason.code === 'DUPLICATE_SIMULATOR',
    )
  })

  test('stop({ all: true }) waits for per-UDID lock held by concurrent start({ waitForBoot: true })', async () => {
    const devA = 'AAAAAAAA-1111-4111-8111-111111111111'
    const devB = 'BBBBBBBB-2222-4222-8222-222222222222'
    const devices: FakeDeviceRecord[] = [
      {
        udid: devA,
        name: 'Phone A',
        state: 'Booted',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      },
      {
        udid: devB,
        name: 'Phone B',
        state: 'Shutdown',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      },
    ]

    const timeline: string[] = []
    let signalBootstatusBegin!: () => void
    const bootstatusBeginPromise = new Promise<void>((resolve) => {
      signalBootstatusBegin = resolve
    })

    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        const sub = args[0] ?? ''
        if (sub === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              devicetypes: [],
              runtimes: [
                {
                  isAvailable: true,
                  version: '26.5',
                  isInternal: false,
                  buildversion: '23F79',
                  supportedArchitectures: ['arm64'],
                  supportedDeviceTypes: [],
                  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
                  platform: 'iOS',
                  bundlePath: '',
                  runtimeRoot: '',
                  name: 'iOS 26.5',
                },
              ],
              devices: {
                'com.apple.CoreSimulator.SimRuntime.iOS-26-5': devices,
              },
              pairs: {},
            }),
            stderr: '',
          }
        }
        if (sub === 'boot') {
          const udid = args[1] ?? ''
          timeline.push(`boot:${udid}`)
          const dev = devices.find((d) => d.udid === udid)
          if (dev) dev.state = 'Booting'
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (sub === 'bootstatus') {
          const udid = args[1] ?? ''
          timeline.push(`bootstatus-begin:${udid}`)
          signalBootstatusBegin()
          await new Promise((r) => setTimeout(r, 40))
          const dev = devices.find((d) => d.udid === udid)
          if (dev) dev.state = 'Booted'
          timeline.push(`bootstatus-end:${udid}`)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (sub === 'shutdown') {
          const udid = args[1] ?? ''
          timeline.push(`shutdown:${udid}`)
          const dev = devices.find((d) => d.udid === udid)
          if (dev) dev.state = 'Shutdown'
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: `Unexpected: ${sub}` }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }

    const service = createLifecycleService(deps)
    const startPromise = service.start({ udid: devB, waitForBoot: true })
    await bootstatusBeginPromise
    const stopPromise = service.stop({ all: true })

    const [startRes, stopRes] = await Promise.all([startPromise, stopPromise])
    assert.equal(startRes.bootWaited, true)
    assert.deepEqual(
      stopRes.stopped.map((d) => d.udid).sort(),
      [devA, devB],
    )

    const bootstatusBeginIdx = timeline.indexOf(`bootstatus-begin:${devB}`)
    const bootstatusEndIdx = timeline.indexOf(`bootstatus-end:${devB}`)
    const shutdownBIdx = timeline.indexOf(`shutdown:${devB}`)
    assert.ok(bootstatusBeginIdx >= 0 && bootstatusEndIdx > bootstatusBeginIdx)
    assert.ok(
      shutdownBIdx > bootstatusEndIdx,
      `shutdown(${devB}) must run strictly after bootstatus ends; timeline=${JSON.stringify(timeline)}`,
    )
  })

  test('delete({ unavailable: true }) waits for per-UDID lock held by concurrent operation', async () => {
    const unavailableUdid = '33333333-3333-4333-8333-333333333333'
    let devices: FakeDeviceRecord[] = [
      {
        udid: unavailableUdid,
        name: 'Broken Sim',
        state: 'Shutdown',
        isAvailable: false,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
      },
    ]

    const timeline: string[] = []
    let signalRenameBegin!: () => void
    const renameBeginPromise = new Promise<void>((resolve) => {
      signalRenameBegin = resolve
    })

    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        const sub = args[0] ?? ''
        if (sub === 'list') {
          const grouped: Record<string, FakeDeviceRecord[]> = {}
          for (const d of devices) {
            grouped[d.runtimeIdentifier] = [...(grouped[d.runtimeIdentifier] ?? []), d]
          }
          return {
            exitCode: 0,
            stdout: JSON.stringify({ devicetypes: [], runtimes: [], devices: grouped, pairs: {} }),
            stderr: '',
          }
        }
        if (sub === 'rename') {
          timeline.push('rename-begin')
          signalRenameBegin()
          await new Promise((r) => setTimeout(r, 40))
          const dev = devices.find((d) => d.udid === args[1])
          if (dev) dev.name = args[2] ?? dev.name
          timeline.push('rename-end')
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (sub === 'delete') {
          const targetSet = new Set(args.slice(1))
          timeline.push('delete-unavailable')
          devices = devices.filter((d) => !targetSet.has(d.udid))
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: `Unexpected: ${sub}` }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }

    const service = createLifecycleService(deps)
    const renamePromise = service.manage({ action: 'rename', udid: unavailableUdid, newName: 'Renamed' })
    await renameBeginPromise
    const deletePromise = service.delete({ unavailable: true })

    await Promise.all([renamePromise, deletePromise])
    assert.ok(
      timeline.indexOf('delete-unavailable') > timeline.indexOf('rename-end'),
      `delete unavailable must wait for per-UDID rename lock; timeline=${JSON.stringify(timeline)}`,
    )
  })

  test('create with version-only runtime selects compatible platform runtime when another platform precedes it', async () => {
    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        const sub = args[0] ?? ''
        if (sub === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              devicetypes: [
                {
                  productFamily: 'iPhone',
                  bundlePath: '/dt/iPhone 17',
                  maxRuntimeVersion: 4294967295,
                  maxRuntimeVersionString: '65535.255.255',
                  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                  modelIdentifier: 'iPhone18,3',
                  minRuntimeVersionString: '26.0.0',
                  minRuntimeVersion: 1703936,
                  name: 'iPhone 17',
                },
              ],
              runtimes: [
                {
                  isAvailable: true,
                  version: '26.5',
                  isInternal: false,
                  buildversion: '23S1',
                  supportedArchitectures: ['arm64'],
                  supportedDeviceTypes: [
                    {
                      bundlePath: '/dt/Watch',
                      name: 'Apple Watch Series 11',
                      productFamily: 'Apple Watch',
                      identifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11',
                    },
                  ],
                  identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-5',
                  platform: 'watchOS',
                  bundlePath: '/rt/watchOS-26-5',
                  runtimeRoot: '/rt/watchOS-26-5/root',
                  name: 'watchOS 26.5',
                },
                {
                  isAvailable: true,
                  version: '26.5',
                  isInternal: false,
                  buildversion: '23F79',
                  supportedArchitectures: ['arm64'],
                  supportedDeviceTypes: [
                    {
                      bundlePath: '/dt/iPhone 17',
                      name: 'iPhone 17',
                      productFamily: 'iPhone',
                      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                    },
                  ],
                  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
                  platform: 'iOS',
                  bundlePath: '/rt/iOS-26-5',
                  runtimeRoot: '/rt/iOS-26-5/root',
                  name: 'iOS 26.5',
                },
              ],
              devices: {},
              pairs: {},
            }),
            stderr: '',
          }
        }
        if (sub === 'create') {
          assert.equal(args[3], 'com.apple.CoreSimulator.SimRuntime.iOS-26-5')
          return { exitCode: 0, stdout: 'CCCCCCCC-3333-4333-8333-333333333333\n', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }

    const service = createLifecycleService(deps)
    const created = await service.create({ name: 'MyPhone', deviceType: 'iPhone 17', runtime: '26.5' })
    assert.equal(created.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-5')

    await assert.rejects(
      () => service.create({ name: 'MyPhone2', deviceType: 'iPhone 17', runtime: 'watchOS 26.5' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INCOMPATIBLE_PAIR',
    )
  })

  test('list matches version-only runtime filter when runtime entry is absent from runtimes[]', async () => {
    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl() {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            devicetypes: [],
            runtimes: [],
            devices: {
              'com.apple.CoreSimulator.SimRuntime.iOS-15-5': [
                {
                  udid: '44444444-4444-4444-8444-444444444444',
                  name: 'OldPhone',
                  state: 'Shutdown',
                  isAvailable: false,
                  availabilityError: 'runtime profile not found',
                  deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-13',
                  dataPath: '/sim/old',
                  logPath: '/logs/old',
                },
              ],
            },
            pairs: {},
          }),
          stderr: '',
        }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }

    const service = createLifecycleService(deps)
    const byDotVersion = await service.list({ runtime: '15.5' })
    assert.equal(byDotVersion.devices.length, 1)
    assert.equal(byDotVersion.devices[0]?.udid, '44444444-4444-4444-8444-444444444444')

    const byDashVersion = await service.list({ runtime: '15-5' })
    assert.equal(byDashVersion.devices.length, 1)

    const partialSuffix = await service.list({ runtime: '5' })
    assert.equal(partialSuffix.devices.length, 0)

    const partialSuffixFour = await service.list({ runtime: '4' })
    assert.equal(partialSuffixFour.devices.length, 0)
  })

  test('delete atomically unpins deleted UDID without losing concurrent store.togglePin', async () => {
    const harness = createFakeSimctlHarness()
    const store = createStore(undefined)
    await store.togglePin('11111111-1111-4111-8111-111111111111', true)

    let triggeredConcurrentPin = false
    const wrappedDeps: SimctlDeps = {
      ...harness.deps,
      async execSimctl(args, options) {
        const res = await harness.deps.execSimctl(args, options)
        if (args[0] === 'delete' && !triggeredConcurrentPin) {
          triggeredConcurrentPin = true
          // Fire concurrent togglePin right as simctl delete finishes
          void store.togglePin('OTHER-PINNED-UDID', true)
        }
        return res
      },
    }

    const service = createLifecycleService(wrappedDeps, store)
    await service.delete({ udid: '11111111-1111-4111-8111-111111111111' })
    // Ensure queued togglePin has completed
    const prefs = await store.load()
    assert.deepEqual(prefs.pinnedUdids, ['OTHER-PINNED-UDID'])
  })

  test('manage screenshot cleans up temp path only once on simctl failure', async () => {
    let cleanupCalls = 0
    const harness = createFakeSimctlHarness({
      failNextCommand: {
        subcommand: 'io',
        result: { exitCode: 1, stdout: '', stderr: 'Failed to capture screenshot' },
      },
    })

    const deps: SimctlDeps = {
      ...harness.deps,
      async readTempPngAndRemove(filePath) {
        cleanupCalls += 1
        return harness.deps.readTempPngAndRemove!(filePath)
      },
    }

    const service = createLifecycleService(deps)
    await assert.rejects(
      () => service.manage({ action: 'screenshot', udid: '22222222-2222-4222-8222-222222222222' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'COMMAND_FAILED',
    )
    assert.equal(cleanupCalls, 1)
  })

  test('patch-versioned runtime 26.4.1 matches shorthand 26.4 in list and create without leaking single-token 4', async () => {
    let createdRuntimeArg: string | undefined
    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        const sub = args[0] ?? ''
        if (sub === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              devicetypes: [
                {
                  productFamily: 'iPhone',
                  bundlePath: '/dt/iPhone 17',
                  maxRuntimeVersion: 4294967295,
                  maxRuntimeVersionString: '65535.255.255',
                  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                  modelIdentifier: 'iPhone18,3',
                  minRuntimeVersionString: '26.0.0',
                  minRuntimeVersion: 1703936,
                  name: 'iPhone 17',
                },
                {
                  productFamily: 'Apple Watch',
                  bundlePath: '/dt/Watch',
                  maxRuntimeVersion: 4294967295,
                  maxRuntimeVersionString: '65535.255.255',
                  identifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11',
                  modelIdentifier: 'Watch7,10',
                  minRuntimeVersionString: '11.0.0',
                  minRuntimeVersion: 720896,
                  name: 'Apple Watch Series 11',
                },
              ],
              runtimes: [
                {
                  isAvailable: true,
                  version: '26.4',
                  isInternal: false,
                  buildversion: '23S1',
                  supportedArchitectures: ['arm64'],
                  supportedDeviceTypes: [
                    {
                      bundlePath: '/dt/Watch',
                      name: 'Apple Watch Series 11',
                      productFamily: 'Apple Watch',
                      identifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11',
                    },
                  ],
                  identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4',
                  platform: 'watchOS',
                  bundlePath: '/rt/watchOS-26-4',
                  runtimeRoot: '/rt/watchOS-26-4/root',
                  name: 'watchOS 26.4',
                },
                {
                  isAvailable: true,
                  version: '26.4.1',
                  isInternal: false,
                  buildversion: '23E250',
                  supportedArchitectures: ['arm64'],
                  supportedDeviceTypes: [
                    {
                      bundlePath: '/dt/iPhone 17',
                      name: 'iPhone 17',
                      productFamily: 'iPhone',
                      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                    },
                  ],
                  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
                  platform: 'iOS',
                  bundlePath: '/rt/iOS-26-4',
                  runtimeRoot: '/rt/iOS-26-4/root',
                  name: 'iOS 26.4',
                },
              ],
              devices: {
                'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [
                  {
                    udid: 'AAAAAAAA-AAAA-4AAA-8AAA-111111111111',
                    name: 'PatchPhone',
                    state: 'Shutdown',
                    isAvailable: true,
                    deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                    dataPath: '/sim/p',
                    logPath: '/logs/p',
                  },
                ],
              },
              pairs: {},
            }),
            stderr: '',
          }
        }
        if (sub === 'create') {
          createdRuntimeArg = args[3]
          return { exitCode: 0, stdout: 'DDDDDDDD-4444-4444-8444-444444444444\n', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }

    const service = createLifecycleService(deps)
    const listed = await service.list({ runtime: '26.4' })
    assert.equal(listed.devices.length, 1)
    assert.equal(listed.devices[0]?.udid, 'AAAAAAAA-AAAA-4AAA-8AAA-111111111111')

    const singleToken = await service.list({ runtime: '4' })
    assert.equal(singleToken.devices.length, 0)

    const singleTokenFive = await service.list({ runtime: '5' })
    assert.equal(singleTokenFive.devices.length, 0)

    const platformSingleToken = await service.list({ runtime: 'iOS 4' })
    assert.equal(platformSingleToken.devices.length, 0)

    const listedByPlatformPatch = await service.list({ runtime: 'iOS 26.4.1' })
    assert.equal(listedByPlatformPatch.devices.length, 1)
    assert.equal(listedByPlatformPatch.devices[0]?.udid, 'AAAAAAAA-AAAA-4AAA-8AAA-111111111111')

    const listedByWrongWatchPatch = await service.list({ runtime: 'watchOS 26.4.1' })
    assert.equal(listedByWrongWatchPatch.devices.length, 0)

    const createdPhone = await service.create({ name: 'P', deviceType: 'iPhone 17', runtime: '26.4' })
    assert.equal(createdPhone.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-4')
    assert.equal(createdRuntimeArg, 'com.apple.CoreSimulator.SimRuntime.iOS-26-4')

    const createdPhonePatch = await service.create({ name: 'P2', deviceType: 'iPhone 17', runtime: 'iOS 26.4.1' })
    assert.equal(createdPhonePatch.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-4')
    assert.equal(createdRuntimeArg, 'com.apple.CoreSimulator.SimRuntime.iOS-26-4')

    await assert.rejects(
      () => service.create({ name: 'W2', deviceType: 'Apple Watch Series 11', runtime: 'watchOS 26.4.1' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'UNAVAILABLE_RUNTIME',
    )

    const createdWatch = await service.create({
      name: 'W',
      deviceType: 'Apple Watch Series 11',
      runtime: '26.4',
    })
    assert.equal(createdWatch.runtime, 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4')
    assert.equal(createdRuntimeArg, 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4')
  })

  test('platform-prefixed major.minor query matches patch-versioned runtime when runtime.name differs', async () => {
    let createdRuntimeArg: string | undefined
    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        const sub = args[0] ?? ''
        if (sub === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              devicetypes: [
                {
                  productFamily: 'iPhone',
                  bundlePath: '/dt/iPhone 17',
                  maxRuntimeVersion: 4294967295,
                  maxRuntimeVersionString: '65535.255.255',
                  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                  modelIdentifier: 'iPhone18,3',
                  minRuntimeVersionString: '26.0.0',
                  minRuntimeVersion: 1703936,
                  name: 'iPhone 17',
                },
              ],
              runtimes: [
                {
                  isAvailable: true,
                  version: '26.4.1',
                  isInternal: false,
                  buildversion: '23E251',
                  supportedArchitectures: ['arm64'],
                  supportedDeviceTypes: [
                    {
                      bundlePath: '/dt/iPhone 17',
                      name: 'iPhone 17',
                      productFamily: 'iPhone',
                      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                    },
                  ],
                  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4-Beta',
                  platform: 'iOS',
                  bundlePath: '/rt/iOS-26-4-Beta',
                  runtimeRoot: '/rt/iOS-26-4-Beta/root',
                  name: 'iOS 26.4 Beta',
                },
              ],
              devices: {
                'com.apple.CoreSimulator.SimRuntime.iOS-26-4-Beta': [
                  {
                    udid: 'BBBBBBBB-BBBB-4BBB-8BBB-111111111111',
                    name: 'BetaPhone',
                    state: 'Shutdown',
                    isAvailable: true,
                    deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
                    dataPath: '/sim/b',
                    logPath: '/logs/b',
                  },
                ],
              },
              pairs: {},
            }),
            stderr: '',
          }
        }
        if (sub === 'create') {
          createdRuntimeArg = args[3]
          return { exitCode: 0, stdout: 'EEEEEEEE-5555-4555-8555-555555555555\n', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }

    const service = createLifecycleService(deps)
    const listedMajorMinor = await service.list({ runtime: 'iOS 26.4' })
    assert.equal(listedMajorMinor.devices.length, 1)
    assert.equal(listedMajorMinor.devices[0]?.udid, 'BBBBBBBB-BBBB-4BBB-8BBB-111111111111')

    const listedMajorOnly = await service.list({ runtime: 'iOS 26' })
    assert.equal(listedMajorOnly.devices.length, 0)

    const listedWatch = await service.list({ runtime: 'watchOS 26.4' })
    assert.equal(listedWatch.devices.length, 0)

    const created = await service.create({ name: 'Beta2', deviceType: 'iPhone 17', runtime: 'iOS 26.4' })
    assert.equal(created.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-4-Beta')
    assert.equal(createdRuntimeArg, 'com.apple.CoreSimulator.SimRuntime.iOS-26-4-Beta')
  })

  test('manage open_gui without udid/name maps ENOENT to UNSUPPORTED_PLATFORM', async () => {
    const deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl() {
        return { exitCode: 0, stdout: JSON.stringify({ devicetypes: [], runtimes: [], devices: {}, pairs: {} }), stderr: '' }
      },
      async openSimulatorApp() {
        return {
          exitCode: 127,
          stdout: '',
          stderr: 'spawn open ENOENT',
          spawnErrorCode: 'ENOENT',
        }
      },
    }

    const service = createLifecycleService(deps)
    await assert.rejects(
      () => service.manage({ action: 'open_gui' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'UNSUPPORTED_PLATFORM',
    )
  })

  test('start/stop state transitions, stop(all) skip vs fail-fast, delete(unavailable) booted & retry exhaustion, and udid+runtime mismatch', async () => {
    const makePayload = (devs: Array<{ udid: string; name: string; state: string; isAvailable: boolean }>) =>
      JSON.stringify({
        devicetypes: [],
        runtimes: [
          {
            identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
            name: 'iOS 26.5',
            platform: 'iOS',
            version: '26.5',
            buildversion: '23F79',
            isAvailable: true,
            isInternal: false,
            supportedArchitectures: ['arm64'],
            supportedDeviceTypes: [],
            bundlePath: '/rt',
            runtimeRoot: '/rt/root',
          },
        ],
        devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': devs },
        pairs: {},
      })

    // 1. start on Booting (waitForBoot, ignoreIfBooted, neither -> INVALID_STATE), Creating, Shutting Down, and udid+runtime mismatch
    let currentDevs = [
      { udid: 'U-BOOTING', name: 'BootingSim', state: 'Booting', isAvailable: true },
      { udid: 'U-CREATING', name: 'CreatingSim', state: 'Creating', isAvailable: true },
      { udid: 'U-SHUTTING', name: 'ShuttingSim', state: 'Shutting Down', isAvailable: true },
    ]
    const stateDeps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args, opts) {
        const sub = args[0] ?? ''
        if (sub === 'list') return { exitCode: 0, stdout: makePayload(currentDevs), stderr: '' }
        if (sub === 'bootstatus') {
          opts?.onStdoutLine?.('Status=4 (Finished), isTerminal=YES')
          currentDevs = currentDevs.map((d) => (d.udid === args[1] ? { ...d, state: 'Booted' } : d))
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const stateService = createLifecycleService(stateDeps)

    await assert.rejects(
      () => stateService.start({ udid: 'U-BOOTING', runtime: 'iOS 99.0' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )
    await assert.rejects(
      () => stateService.start({ udid: 'U-BOOTING' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
    const ignoreBooting = await stateService.start({ udid: 'U-BOOTING', ignoreIfBooted: true, openGui: true })
    assert.equal(ignoreBooting.alreadyBooted, true)
    assert.equal(ignoreBooting.guiOpened, true)

    const waitBooting = await stateService.start({ udid: 'U-BOOTING', waitForBoot: true, openGui: true })
    assert.equal(waitBooting.bootWaited, true)
    assert.equal(waitBooting.device.state, 'Booted')

    await assert.rejects(
      () => stateService.start({ udid: 'U-CREATING' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
    await assert.rejects(
      () => stateService.start({ udid: 'U-SHUTTING' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
    await assert.rejects(
      () => stateService.stop({ udid: 'U-CREATING' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )

    // 2. stop({ all: true }) INVALID_STATE skip vs fail-fast on exitCode 1
    let shutdownMode: 'invalid-state' | 'fail-fast' = 'invalid-state'
    const stopAllDeps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        if (args[0] === 'list') {
          return {
            exitCode: 0,
            stdout: makePayload([{ udid: 'U-RUN', name: 'Runner', state: 'Booted', isAvailable: true }]),
            stderr: '',
          }
        }
        if (args[0] === 'shutdown') {
          if (shutdownMode === 'invalid-state') {
            return { exitCode: 149, stdout: '', stderr: 'Unable to shutdown device in current state: Shutdown' }
          }
          return { exitCode: 1, stdout: '', stderr: 'fatal shutdown failure' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const stopAllService = createLifecycleService(stopAllDeps)
    const skippedStop = await stopAllService.stop({ all: true })
    assert.equal(skippedStop.alreadyShutdown, true)
    assert.deepEqual(skippedStop.stopped, [])

    shutdownMode = 'fail-fast'
    await assert.rejects(
      () => stopAllService.stop({ all: true }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'COMMAND_FAILED',
    )

    // 3. delete({ unavailable: true }) with Booted unavailable device (force=false -> INVALID_STATE, force=true -> wasBootedStopped)
    let unavailDevs = [{ udid: 'U-UNAVAIL-BOOTED', name: 'DeadBooted', state: 'Booted', isAvailable: false }]
    const unavailDeps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        if (args[0] === 'list') return { exitCode: 0, stdout: makePayload(unavailDevs), stderr: '' }
        if (args[0] === 'shutdown') {
          unavailDevs = unavailDevs.map((d) => ({ ...d, state: 'Shutdown' }))
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'delete') {
          const targetSet = new Set(args.slice(1))
          unavailDevs = unavailDevs.filter((d) => !targetSet.has(d.udid))
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const unavailService = createLifecycleService(unavailDeps)
    await assert.rejects(
      () => unavailService.delete({ unavailable: true, force: false }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
    const forcedUnavail = await unavailService.delete({ unavailable: true, force: true })
    assert.equal(forcedUnavail.wasBootedStopped, true)
    assert.equal(forcedUnavail.deleted.length, 1)

    // 4. M5: delete({ unavailable: true }) targets only locked candidate UDIDs (never newly appeared unlocked devices)
    let listCallCount = 0
    let deletedArgs: string[] = []
    const toctouSafeDeps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        if (args[0] === 'list') {
          listCallCount += 1
          if (listCallCount === 1) {
            return { exitCode: 0, stdout: makePayload([{ udid: 'U1', name: 'U1', state: 'Shutdown', isAvailable: false }]), stderr: '' }
          }
          return {
            exitCode: 0,
            stdout: makePayload([
              { udid: 'U1', name: 'U1', state: 'Shutdown', isAvailable: false },
              { udid: 'U2-UNLOCKED', name: 'U2', state: 'Shutdown', isAvailable: false },
            ]),
            stderr: '',
          }
        }
        if (args[0] === 'delete') {
          deletedArgs = args.slice(1)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const safeDelRes = await createLifecycleService(toctouSafeDeps).delete({ unavailable: true })
    assert.deepEqual(deletedArgs, ['U1'])
    assert.deepEqual(safeDelRes.deleted.map((d) => d.udid), ['U1'])
  })

  test('review regressions: H2 Booted+waitForBoot, M4 conflicting params, M6 partial/warning safety, L1 name guards, L14/L17 guards', async () => {
    // H2: start({ ignoreIfBooted: true, waitForBoot: true }) on already-Booted simulator runs bootstatus
    const harness = createFakeSimctlHarness()
    let bootstatusCalls = 0
    const bootedUdid = '22222222-2222-4222-8222-222222222222'
    const h2Deps: SimctlDeps = {
      ...harness.deps,
      async execSimctl(args, opts) {
        if (args[0] === 'bootstatus') bootstatusCalls += 1
        return harness.deps.execSimctl(args, opts)
      },
    }
    const h2Service = createLifecycleService(h2Deps)
    const bootedWaitRes = await h2Service.start({
      udid: bootedUdid,
      ignoreIfBooted: true,
      waitForBoot: true,
    })
    assert.equal(bootstatusCalls, 1)
    assert.equal(bootedWaitRes.alreadyBooted, true)
    assert.equal(bootedWaitRes.bootWaited, true)

    // M4: Conflicting parameter combinations are rejected
    await assert.rejects(
      () => h2Service.stop({ all: true, udid: bootedUdid }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )
    await assert.rejects(
      () => h2Service.delete({ unavailable: true, runtime: 'iOS 26.5' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )

    // L1: Leading hyphen and control chars rejected in create and rename
    await assert.rejects(
      () => h2Service.create({ name: '--bad', deviceType: 'iPhone 17' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )
    await assert.rejects(
      () => h2Service.manage({ action: 'rename', udid: bootedUdid, newName: 'bad\x07name' }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_IDENTIFIER',
    )

    // M6: Post-create list failure returns CreateResult with warnings (does not lose created UDID)
    let createListCount = 0
    const warnCreateDeps: SimctlDeps = {
      ...harness.deps,
      async execSimctl(args, opts) {
        if (args[0] === 'list') {
          createListCount += 1
          if (createListCount === 3) {
            return { exitCode: 1, stdout: '', stderr: 'transient post-create list failure' }
          }
        }
        return harness.deps.execSimctl(args, opts)
      },
    }
    const warnCreated = await createLifecycleService(warnCreateDeps).create({
      name: 'PostWarn-Phone',
      deviceType: 'iPhone 17',
    })
    assert.equal(warnCreated.name, 'PostWarn-Phone')
    assert.ok((warnCreated.warnings ?? []).some((w) => /Post-operation refresh skipped/i.test(w)))

    // M6: Unpin error after delete returns DeleteResult with warnings instead of failing delete
    const failingUnpinStore = {
      load: async () => ({ version: 1 as const, pinnedUdids: [], lastFilter: {} }),
      update: async () => ({ version: 1 as const, pinnedUdids: [], lastFilter: {} }),
      togglePin: async () => ({ version: 1 as const, pinnedUdids: [], lastFilter: {} }),
      unpin: async () => {
        throw new Error('EACCES writing state')
      },
    }
    const delWarnRes = await createLifecycleService(harness.deps, failingUnpinStore).delete({
      udid: '11111111-1111-4111-8111-111111111111',
    })
    assert.equal(delWarnRes.deleted[0]?.udid, '11111111-1111-4111-8111-111111111111')
    assert.ok((delWarnRes.warnings ?? []).some((w) => /could not update pinned preferences/i.test(w)))

    // L14: wasBootedStopped stays false if shutdown returned INVALID_STATE (already stopped before shutdown call)
    const l14Deps: SimctlDeps = {
      platform: 'darwin',
      async execSimctl(args) {
        if (args[0] === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              devicetypes: [],
              runtimes: [],
              devices: {
                'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
                  {
                    udid: 'U-RACE',
                    name: 'RaceBooted',
                    state: 'Booted',
                    isAvailable: true,
                    deviceTypeIdentifier: 'dt',
                    dataPath: '',
                    logPath: '',
                  },
                ],
              },
              pairs: {},
            }),
            stderr: '',
          }
        }
        if (args[0] === 'shutdown') {
          return { exitCode: 149, stdout: '', stderr: 'Unable to shutdown device in current state: Shutdown' }
        }
        if (args[0] === 'delete') return { exitCode: 0, stdout: '', stderr: '' }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
      async openSimulatorApp() {
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const l14Del = await createLifecycleService(l14Deps).delete({ udid: 'U-RACE', force: true })
    assert.equal(l14Del.wasBootedStopped, false)

    // L17: delete rejects transitional Creating / Shutting Down, open_gui rejects unavailable target
    await assert.rejects(
      () =>
        h2Service.manage({
          action: 'open_gui',
          udid: '33333333-3333-4333-8333-333333333333',
        }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'UNAVAILABLE_RUNTIME',
    )
    const creatingService = createLifecycleService({
      ...harness.deps,
      async execSimctl(args) {
        if (args[0] === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              devicetypes: [],
              runtimes: [],
              devices: {
                'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
                  {
                    udid: 'U-CREATING',
                    name: 'CreatingSim',
                    state: 'Creating',
                    isAvailable: true,
                    deviceTypeIdentifier: 'dt',
                    dataPath: '',
                    logPath: '',
                  },
                ],
              },
              pairs: {},
            }),
            stderr: '',
          }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })
    await assert.rejects(
      () => creatingService.delete({ udid: 'U-CREATING', force: true }),
      (err: unknown) => err instanceof LifecycleError && err.code === 'INVALID_STATE',
    )
  })
})
