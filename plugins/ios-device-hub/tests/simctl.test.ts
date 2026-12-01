import assert from 'node:assert/strict'
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  checkHostSupport,
  createNodeSimctlDeps,
  createTempScreenshotPath,
  DEFAULT_MAX_BUFFER_BYTES,
  readTempPngAndRemove,
} from '../server/node.ts'
import { redactSecrets, scrubChildEnv } from '../server/redact.ts'
import {
  buildBootArgs,
  buildBootstatusArgs,
  buildCreateArgs,
  buildDeleteArgs,
  buildEraseArgs,
  buildListArgs,
  buildRenameArgs,
  buildScreenshotArgs,
  buildShutdownArgs,
  classifySimctlError,
  compareVersionTuples,
  decodePackedVersion,
  inferPlatformFromRuntimeId,
  isDeviceTypeCompatibleWithRuntime,
  parseBootstatusLine,
  parseCreateUdid,
  parseSimctlList,
  parseVersionTuple,
  productFamilyToPlatform,
  selectDefaultRuntime,
  type SimulatorDeviceType,
  type SimulatorRuntime,
} from '../server/simctl.ts'

function sampleSimctlJson(): string {
  return JSON.stringify({
    devicetypes: [
      {
        productFamily: 'iPhone',
        bundlePath: '/Xcode.app/Contents/Developer/Platforms/iPhoneOS.platform/Library/Developer/CoreSimulator/Profiles/DeviceTypes/iPhone 17.simdevicetype',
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
        bundlePath: '/Xcode.app/Contents/Developer/Platforms/iPhoneOS.platform/Library/Developer/CoreSimulator/Profiles/DeviceTypes/iPhone 18 Pro.simdevicetype',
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
        bundlePath: '/Xcode.app/Contents/Developer/Platforms/WatchOS.platform/Library/Developer/CoreSimulator/Profiles/DeviceTypes/Apple Watch Series 11.simdevicetype',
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
        version: '26.5',
        isInternal: false,
        buildversion: '23F79',
        supportedArchitectures: ['arm64'],
        supportedDeviceTypes: [
          {
            bundlePath: '/devicetypes/iPhone 17.simdevicetype',
            name: 'iPhone 17',
            productFamily: 'iPhone',
            identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
          },
        ],
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
        platform: 'iOS',
        bundlePath: '/Volumes/iOS_26_5/iOS 26.5.simruntime',
        runtimeRoot: '/Volumes/iOS_26_5/RuntimeRoot',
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
            bundlePath: '/devicetypes/iPhone 17.simdevicetype',
            name: 'iPhone 17',
            productFamily: 'iPhone',
            identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
          },
          {
            bundlePath: '/devicetypes/iPhone 18 Pro.simdevicetype',
            name: 'iPhone 18 Pro',
            productFamily: 'iPhone',
            identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
          },
        ],
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0',
        platform: 'iOS',
        bundlePath: '/Volumes/iOS_27_0/iOS 27.0.simruntime',
        runtimeRoot: '/Volumes/iOS_27_0/RuntimeRoot',
        name: 'iOS 27.0',
      },
      {
        isAvailable: false,
        availabilityError: 'runtime profile not found',
        version: '26.4',
        isInternal: false,
        buildversion: '23E200',
        supportedArchitectures: ['arm64'],
        supportedDeviceTypes: [],
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
        platform: 'iOS',
        bundlePath: '',
        runtimeRoot: '',
        name: 'iOS 26.4',
      },
    ],
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
        {
          dataPath: '/sim/A',
          dataPathSize: 1024,
          logPath: '/logs/A',
          udid: '11111111-1111-4111-8111-111111111111',
          isAvailable: true,
          deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
          state: 'Booted',
          name: 'iPhone 17',
          lastUsedAt: '2026-11-30T10:00:00Z',
          logPathSize: 512,
        },
      ],
      'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [
        {
          dataPath: '/sim/B',
          logPath: '/logs/B',
          udid: '22222222-2222-4222-8222-222222222222',
          isAvailable: false,
          availabilityError: 'runtime profile not found',
          deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
          state: 'Shutdown',
          name: 'Legacy iPhone',
        },
      ],
    },
    pairs: {
      'PAIR-1': {
        state: '(active, disconnected)',
        watch: {
          udid: '33333333-3333-4333-8333-333333333333',
          name: 'Apple Watch Series 11',
          state: 'Shutdown',
        },
        phone: {
          udid: '11111111-1111-4111-8111-111111111111',
          name: 'iPhone 17',
          state: 'Booted',
        },
      },
    },
  })
}

describe('parseSimctlList', () => {
  test('flattens devices with runtimeIdentifier, runtimeName, platform, and availabilityError', () => {
    const parsed = parseSimctlList(sampleSimctlJson())
    assert.equal(parsed.deviceTypes.length, 3)
    assert.equal(parsed.runtimes.length, 3)
    assert.equal(parsed.devices.length, 2)
    assert.equal(parsed.pairs.length, 1)

    const booted = parsed.devices[0]
    assert.ok(booted)
    assert.equal(booted.runtimeIdentifier, 'com.apple.CoreSimulator.SimRuntime.iOS-26-5')
    assert.equal(booted.runtimeName, 'iOS 26.5')
    assert.equal(booted.platform, 'iOS')
    assert.equal(booted.isAvailable, true)
    assert.equal(booted.state, 'Booted')

    const unavailable = parsed.devices[1]
    assert.ok(unavailable)
    assert.equal(unavailable.isAvailable, false)
    assert.equal(unavailable.availabilityError, 'runtime profile not found')
    assert.equal(unavailable.runtimeName, 'iOS 26.4')

    const pair = parsed.pairs[0]
    assert.ok(pair)
    assert.equal(pair.pairId, 'PAIR-1')
    assert.equal(pair.watch?.name, 'Apple Watch Series 11')
    assert.equal(pair.phone?.udid, '11111111-1111-4111-8111-111111111111')
  })

  test('handles partial simctl list payloads without crashing', () => {
    const runtimesOnly = parseSimctlList(
      JSON.stringify({
        runtimes: [
          {
            identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
            name: 'iOS 26.5',
            platform: 'iOS',
            version: '26.5',
            buildversion: '23F79',
            isAvailable: true,
            isInternal: false,
            supportedArchitectures: [],
            supportedDeviceTypes: [],
            bundlePath: '',
            runtimeRoot: '',
          },
        ],
      }),
    )
    assert.equal(runtimesOnly.runtimes.length, 1)
    assert.deepEqual(runtimesOnly.devices, [])
    assert.deepEqual(runtimesOnly.deviceTypes, [])
    assert.deepEqual(runtimesOnly.pairs, [])
  })

  test('rejects invalid JSON and malformed sections', () => {
    assert.throws(() => parseSimctlList('not-json'), /Malformed JSON/)
    assert.throws(() => parseSimctlList('[]'), /top-level value/)
    assert.throws(() => parseSimctlList(JSON.stringify({ devices: [] })), /"devices" must be an object/)
    assert.throws(
      () => parseSimctlList(JSON.stringify({ devices: { 'iOS-26-5': 'not-an-array' } })),
      /must be an array/,
    )
  })
})

describe('parseCreateUdid & parseBootstatusLine', () => {
  test('normalizes valid UDID and rejects malformed create output', () => {
    assert.equal(
      parseCreateUdid('  aa11bb22-cc33-4dd4-8ee5-ff6677889900 \n'),
      'AA11BB22-CC33-4DD4-8EE5-FF6677889900',
    )
    assert.throws(() => parseCreateUdid('error creating device'), /valid UDID/)
  })

  test('parses bootstatus lines and ignores blanks', () => {
    assert.equal(parseBootstatusLine('   '), undefined)
    const p1 = parseBootstatusLine('Status=2 (Waiting on Data Migration), isTerminal=NO')
    assert.deepEqual(p1, {
      status: 2,
      description: 'Status=2 (Waiting on Data Migration), isTerminal=NO',
      isTerminal: false,
    })
    const p2 = parseBootstatusLine('Status=4 (Finished), isTerminal=YES')
    assert.deepEqual(p2, {
      status: 4,
      description: 'Status=4 (Finished), isTerminal=YES',
      isTerminal: true,
    })
  })
})

describe('command arg builders', () => {
  test('builds standard simctl args cleanly', () => {
    assert.deepEqual(buildListArgs(), ['list', '--json'])
    assert.deepEqual(buildListArgs('runtimes', 'available'), ['list', '--json', 'runtimes', 'available'])
    assert.deepEqual(buildBootArgs('U1'), ['boot', 'U1'])
    assert.deepEqual(buildBootArgs('U1', 'arm64'), ['boot', 'U1', '--arch=arm64'])
    assert.deepEqual(buildBootstatusArgs('U1', { bootIfNeeded: true, dataMigration: true }), [
      'bootstatus',
      'U1',
      '-b',
      '-d',
    ])
    assert.deepEqual(buildShutdownArgs('U1'), ['shutdown', 'U1'])
    assert.deepEqual(buildCreateArgs('My iPhone', 'dt.iphone', 'rt.ios'), ['create', 'My iPhone', 'dt.iphone', 'rt.ios'])
    assert.deepEqual(buildCreateArgs('My iPhone', 'dt.iphone'), ['create', 'My iPhone', 'dt.iphone'])
    assert.deepEqual(buildDeleteArgs('unavailable'), ['delete', 'unavailable'])
    assert.deepEqual(buildDeleteArgs(['U1', 'U2']), ['delete', 'U1', 'U2'])
    assert.deepEqual(buildEraseArgs('U1'), ['erase', 'U1'])
    assert.deepEqual(buildRenameArgs('U1', 'Renamed'), ['rename', 'U1', 'Renamed'])
  })

  test('buildScreenshotArgs enforces non-empty concrete path and rejects "-"', () => {
    assert.deepEqual(buildScreenshotArgs('U1', '/var/tmp/shot.png'), [
      'io',
      'U1',
      'screenshot',
      '--type=png',
      '/var/tmp/shot.png',
    ])
    assert.throws(() => buildScreenshotArgs('U1', '-'), /never "-"/)
    assert.throws(() => buildScreenshotArgs('U1', '   '), /never "-"/)
  })
})

describe('classifySimctlError', () => {
  test('maps exit codes 145-149, SimError codes, ENOENT, and timeouts', () => {
    assert.equal(classifySimctlError({ exitCode: 145, stdout: '', stderr: 'Invalid runtime: foo' }).code, 'UNAVAILABLE_RUNTIME')
    assert.equal(classifySimctlError({ exitCode: 146, stdout: '', stderr: 'Invalid device type: foo' }).code, 'INVALID_DEVICE_TYPE')
    assert.equal(
      classifySimctlError({
        exitCode: 147,
        stdout: '',
        stderr: 'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=403): Incompatible device',
      }).code,
      'INCOMPATIBLE_PAIR',
    )
    assert.equal(classifySimctlError({ exitCode: 148, stdout: '', stderr: 'Invalid device: bad' }).code, 'INVALID_IDENTIFIER')
    assert.equal(
      classifySimctlError({
        exitCode: 149,
        stdout: '',
        stderr: 'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405): Unable to boot device in current state: Booted',
      }).code,
      'INVALID_STATE',
    )
    assert.equal(
      classifySimctlError({ exitCode: 127, stdout: '', stderr: 'xcrun: error: unable to find utility "simctl"', spawnErrorCode: 'ENOENT' }).code,
      'UNSUPPORTED_PLATFORM',
    )
    assert.equal(
      classifySimctlError({ exitCode: 124, stdout: '', stderr: '', timedOut: true }).code,
      'COMMAND_FAILED',
    )
  })

  test('redacts secrets in stderr', () => {
    const classified = classifySimctlError({
      exitCode: 1,
      stdout: '',
      stderr: 'Failed with Bearer super_secret_token_12345 and ghp_abcdefghijklmnopqrstuvwxyz',
    })
    assert.equal(classified.message.includes('super_secret_token_12345'), false)
    assert.equal(classified.message.includes('ghp_abcdefghijklmnopqrstuvwxyz'), false)
    assert.match(classified.message, /Bearer \*\*\*/)
    assert.match(classified.message, /gh_\*\*\*/)
  })

  test('inspects stdout diagnostics even when stderr has non-empty warnings', () => {
    const invalidDev = classifySimctlError({
      exitCode: 1,
      stderr: 'CoreSimulator warning: benign diagnostic',
      stdout: 'Invalid device: FOO-BAR',
    })
    assert.equal(invalidDev.code, 'INVALID_IDENTIFIER')
    assert.match(invalidDev.message, /CoreSimulator warning: benign diagnostic/)
    assert.match(invalidDev.message, /Invalid device: FOO-BAR/)

    const simErr = classifySimctlError({
      exitCode: 1,
      stderr: 'Warning: retrying operation',
      stdout: 'An error was encountered (domain=com.apple.CoreSimulator.SimError, code=403): Incompatible device',
    })
    assert.equal(simErr.code, 'INCOMPATIBLE_PAIR')
    assert.equal(simErr.simErrorCode, 403)
  })
})

describe('compatibility & default runtime selection', () => {
  test('decodes packed 32-bit versions including 4294967295 without signed overflow', () => {
    assert.deepEqual(decodePackedVersion(1769472), [27, 0, 0])
    assert.deepEqual(decodePackedVersion(4294967295), [65535, 255, 255])
    assert.equal(compareVersionTuples(parseVersionTuple('27.0'), parseVersionTuple('26.5')), 1)
    assert.equal(productFamilyToPlatform('Apple Vision'), 'visionOS')
  })

  test('checks compatibility via supportedDeviceTypes and version-range fallback', () => {
    const parsed = parseSimctlList(sampleSimctlJson())
    const iphone17 = parsed.deviceTypes.find((d) => d.name === 'iPhone 17')!
    const iphone18Pro = parsed.deviceTypes.find((d) => d.name === 'iPhone 18 Pro')!
    const watch = parsed.deviceTypes.find((d) => d.name === 'Apple Watch Series 11')!
    const ios265 = parsed.runtimes.find((r) => r.version === '26.5')!
    const ios270 = parsed.runtimes.find((r) => r.version === '27.0')!

    assert.equal(isDeviceTypeCompatibleWithRuntime(iphone17, ios265), true)
    assert.equal(isDeviceTypeCompatibleWithRuntime(iphone18Pro, ios265), false)
    assert.equal(isDeviceTypeCompatibleWithRuntime(iphone18Pro, ios270), true)
    assert.equal(isDeviceTypeCompatibleWithRuntime(watch, ios270), false)

    // Fallback when supportedDeviceTypes is empty
    const minimalRuntime: SimulatorRuntime = {
      ...ios265,
      supportedDeviceTypes: [],
    }
    const minimalDeviceType: SimulatorDeviceType = { ...iphone18Pro }
    assert.equal(isDeviceTypeCompatibleWithRuntime(minimalDeviceType, minimalRuntime), false)
    assert.equal(isDeviceTypeCompatibleWithRuntime(iphone17, minimalRuntime), true)
  })

  test('selectDefaultRuntime picks newest non-internal available compatible runtime', () => {
    const parsed = parseSimctlList(sampleSimctlJson())
    const iphone17 = parsed.deviceTypes.find((d) => d.name === 'iPhone 17')!
    const internal28: SimulatorRuntime = {
      ...parsed.runtimes[1]!,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-28-0-Internal',
      name: 'iOS 28.0 Internal',
      version: '28.0',
      isInternal: true,
    }
    const selected = selectDefaultRuntime([...parsed.runtimes, internal28], iphone17)
    assert.equal(selected?.version, '27.0')
    assert.equal(selected?.isInternal, false)
  })
})

describe('redact & node runner helpers', () => {
  test('scrubChildEnv preserves Xcode/Simulator vars and strips secrets', () => {
    const scrubbed = scrubChildEnv({
      PATH: '/usr/bin',
      HOME: '/Users/example',
      TMPDIR: '/var/folders/tmp',
      DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer',
      SDKROOT: '/Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator.sdk',
      SIMCTL_CHILD_MY_FLAG: '1',
      SIMCTL_CHILD_API_KEY: 'allowed-sim-child',
      Apple_PubSub_Socket_Render: '/private/tmp/render',
      GITHUB_TOKEN: 'ghp_secret1234567890',
      FASTLANE_SESSION: 'cookie',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      CUSTOM_PASSWORD: 'pw',
    })
    assert.equal(scrubbed.DEVELOPER_DIR, '/Applications/Xcode.app/Contents/Developer')
    assert.equal(scrubbed.SIMCTL_CHILD_MY_FLAG, '1')
    assert.equal(scrubbed.SIMCTL_CHILD_API_KEY, 'allowed-sim-child')
    assert.equal(scrubbed.Apple_PubSub_Socket_Render, '/private/tmp/render')
    assert.equal('GITHUB_TOKEN' in scrubbed, false)
    assert.equal('FASTLANE_SESSION' in scrubbed, false)
    assert.equal('AWS_SECRET_ACCESS_KEY' in scrubbed, false)
    assert.equal('CUSTOM_PASSWORD' in scrubbed, false)
  })

  test('redactSecrets preserves UUIDs and masks JWTs, dotted GitLab PATs, PEM keys, and URL credentials', () => {
    const uuid = '11111111-1111-4111-8111-111111111111'
    const input = `UDID ${uuid} https://user:pass123@example.com/repo eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk token=glpat-abcdefghij123456.01.123456789.`
    const out = redactSecrets(input)
    assert.equal(out.includes(uuid), true)
    assert.equal(out.includes('pass123'), false)
    assert.equal(out.includes('eyJhbGciOiJIUzI1NiJ9'), false)
    assert.equal(out.includes('abcdefghij123456'), false)
    assert.equal(out.includes('123456789'), false)
    assert.equal(out.includes('https://***:***@example.com/repo'), true)
    assert.equal(out.includes('jwt.***'), true)
    assert.equal(out.includes('token=glpat-***.'), true)
  })

  test('createNodeSimctlDeps short-circuits cleanly on non-darwin platforms', async () => {
    const linuxDeps = createNodeSimctlDeps({ platform: 'linux' })
    const res = await linuxDeps.execSimctl(['list', '--json'])
    assert.equal(res.exitCode, 127)
    assert.match(res.stderr, /requires macOS/i)

    const support = await checkHostSupport(linuxDeps)
    assert.equal(support.supported, false)
    assert.match(support.reason ?? '', /macOS/i)
  })

  test('createTempScreenshotPath & readTempPngAndRemove handle temp cleanup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-node-test-'))
    try {
      const shotPath = createTempScreenshotPath('unit')
      assert.equal(shotPath.endsWith('.png'), true)

      const filePath = join(dir, 'sample.png')
      await writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      const b64 = await readTempPngAndRemove(filePath)
      assert.equal(Buffer.from(b64, 'base64').toString('hex'), '89504e470d0a1a0a')
      const remaining = await readdir(dir)
      assert.deepEqual(remaining, [])

      // Empty or non-PNG file throws while still cleaning up temp path
      const badPath = join(dir, 'bad.png')
      await writeFile(badPath, Buffer.from('not-a-png'))
      await assert.rejects(() => readTempPngAndRemove(badPath), /not a valid PNG/i)
      assert.deepEqual(await readdir(dir), [])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('inferPlatformFromRuntimeId, lastUsage parsing, malformed sections, arg validation, and packed-version fallback', () => {
    assert.equal(inferPlatformFromRuntimeId('com.apple.CoreSimulator.SimRuntime.watchOS-11-0'), 'watchOS')
    assert.equal(inferPlatformFromRuntimeId('com.apple.CoreSimulator.SimRuntime.tvOS-18-0'), 'tvOS')
    assert.equal(inferPlatformFromRuntimeId('com.apple.CoreSimulator.SimRuntime.xrOS-2-0'), 'visionOS')
    assert.equal(inferPlatformFromRuntimeId('com.apple.CoreSimulator.SimRuntime.visionOS-2-0'), 'visionOS')
    assert.equal(inferPlatformFromRuntimeId('com.apple.CoreSimulator.SimRuntime.macOS-15-0'), undefined)

    const withLastUsage = parseSimctlList(
      JSON.stringify({
        runtimes: [
          {
            identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
            name: 'iOS 26.5',
            version: '26.5',
            isAvailable: true,
            lastUsage: {
              '2026-01-01': '2026-01-01T00:00:00Z',
              ignoredNumber: 42,
            },
          },
        ],
        devicetypes: [],
        devices: {},
        pairs: {
          'pair-1': {
            state: 'active',
            watch: { udid: 'W-1', name: 'Watch', state: 'Shutdown' },
            phone: { udid: 'P-1', name: 'Phone', state: 'Booted' },
          },
          'pair-empty-ep': {
            state: 'disconnected',
            watch: { udid: '' },
            phone: 'invalid',
          },
        },
      }),
    )
    assert.deepEqual(withLastUsage.runtimes[0]?.lastUsage, { '2026-01-01': '2026-01-01T00:00:00Z' })
    assert.equal(withLastUsage.pairs.length, 2)
    assert.equal(withLastUsage.pairs[0]?.watch?.udid, 'W-1')
    assert.equal(withLastUsage.pairs[1]?.watch, undefined)
    assert.equal(withLastUsage.pairs[1]?.phone, undefined)

    for (const badPayload of [
      { devicetypes: 'not-array' },
      { devicetypes: ['bad-entry'] },
      { devicetypes: [{ identifier: '', name: 'NoId' }] },
      { runtimes: 'not-array' },
      { runtimes: ['bad-entry'] },
      { runtimes: [{ identifier: 'id-only', name: '' }] },
      { pairs: 'not-object' },
      { pairs: { p1: 'bad-pair' } },
    ]) {
      assert.throws(() => parseSimctlList(JSON.stringify(badPayload)), /Malformed JSON/)
    }

    assert.throws(() => buildBootArgs('   '), /non-empty simulator UDID/i)
    assert.throws(() => buildBootstatusArgs('  '), /non-empty simulator UDID/i)
    assert.throws(() => buildShutdownArgs(' '), /non-empty simulator UDID/i)
    assert.throws(() => buildCreateArgs(' ', 'dt'), /non-empty simulator name/i)
    assert.throws(() => buildCreateArgs('Phone', ' '), /non-empty device type/i)
    assert.throws(() => buildDeleteArgs(['  ', '']), /at least one target/i)
    assert.throws(() => buildEraseArgs([]), /at least one target/i)
    assert.throws(() => buildRenameArgs('', 'New'), /non-empty simulator UDID/i)
    assert.throws(() => buildRenameArgs('UDID-1', '  '), /non-empty new name/i)

    const packedDt: SimulatorDeviceType = {
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-Packed',
      name: 'iPhone Packed',
      productFamily: 'iPhone',
      modelIdentifier: 'iPhone18,1',
      bundlePath: '/dt/packed',
      minRuntimeVersion: (26 << 16) | (0 << 8),
      minRuntimeVersionString: '',
      maxRuntimeVersion: (27 << 16) | (0 << 8),
      maxRuntimeVersionString: '',
    }
    const watchRt: SimulatorRuntime = {
      identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-5',
      name: 'watchOS 26.5',
      platform: 'watchOS',
      version: '26.5',
      buildversion: '23S1',
      isAvailable: true,
      isInternal: false,
      supportedArchitectures: ['arm64'],
      supportedDeviceTypes: [],
      bundlePath: '/rt/watch',
      runtimeRoot: '/rt/watch/root',
    }
    const iosRt: SimulatorRuntime = {
      ...watchRt,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
      name: 'iOS 26.5',
      platform: 'iOS',
    }
    assert.equal(isDeviceTypeCompatibleWithRuntime(packedDt, watchRt), false)
    assert.equal(isDeviceTypeCompatibleWithRuntime(packedDt, iosRt), true)
  })

  test('runWithSpawnStream decodes split UTF-8, handles trailing lines & throwing callback, and blocks post-overflow emissions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-stream-test-'))
    try {
      await writeFile(
        join(dir, 'xcrun-utf8.mjs'),
        `const args = process.argv.slice(2);
if (args[1] === 'utf8-split') {
  process.stdout.write(Buffer.from('Status=1 ', 'utf8'));
  process.stdout.write(Buffer.from([0xe2, 0x80]));
  setTimeout(() => {
    process.stdout.write(Buffer.from([0x94]));
    process.stdout.write(Buffer.from(' ok\\ntrailing-no-newline', 'utf8'));
  }, 15);
} else if (args[1] === 'overflow') {
  process.stdout.write('BEFORE_OVERFLOW\\n');
  const chunk = Buffer.alloc(1024 * 1024, 97);
  for (let i = 0; i < 16; i += 1) {
    process.stdout.write(chunk);
  }
  setTimeout(() => {
    process.stdout.write(Buffer.from('X'.repeat(4096) + '\\nPOST_OVERFLOW\\n', 'utf8'));
  }, 10);
} else if (args[1] === 'timeout') {
  setTimeout(() => process.exit(0), 5000);
}`,
        'utf8',
      )

      const xcrunPath = join(dir, 'xcrun')
      await writeFile(xcrunPath, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'xcrun-utf8.mjs')}" "$@"\n`, 'utf8')
      await chmod(xcrunPath, 0o755)

      const deps = createNodeSimctlDeps({
        platform: 'darwin',
        env: { PATH: `${dir}:/bin:/usr/bin` },
      })

      const utf8Lines: string[] = []
      const utf8Res = await deps.execSimctl(['utf8-split'], {
        timeoutMs: 5_000,
        onStdoutLine: (line) => {
          utf8Lines.push(line)
          if (line.includes('Status=1')) {
            throw new Error('listener boom should be swallowed')
          }
        },
      })
      assert.equal(utf8Res.exitCode, 0)
      assert.deepEqual(utf8Lines, ['Status=1 — ok', 'trailing-no-newline'])
      assert.equal(utf8Lines[0]?.includes('\uFFFD'), false)

      const overflowLines: string[] = []
      const overflowRes = await deps.execSimctl(['overflow'], {
        timeoutMs: 10_000,
        onStdoutLine: (line) => {
          overflowLines.push(line)
        },
      })
      assert.equal(overflowRes.exitCode, 1)
      assert.match(overflowRes.stderr, /maxBuffer/i)
      assert.ok(overflowLines.includes('BEFORE_OVERFLOW'))
      assert.equal(overflowLines.includes('POST_OVERFLOW'), false)
      assert.ok(DEFAULT_MAX_BUFFER_BYTES >= 16 * 1024 * 1024)

      const timeoutRes = await deps.execSimctl(['timeout'], {
        timeoutMs: 80,
        onStdoutLine: () => undefined,
      })
      assert.equal(timeoutRes.exitCode, 124)
      assert.equal(timeoutRes.timedOut, true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('AbortSignal terminates active execFile & spawn processes promptly, and openSimulatorApp/checkHostSupport handle non-darwin & ENOENT', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-abort-test-'))
    const savedPath = process.env.PATH
    try {
      await writeFile(
        join(dir, 'hang.mjs'),
        `process.stdout.write('Status=1 (Waiting), isTerminal=NO\\n');
setInterval(() => {}, 1000);`,
        'utf8',
      )
      const xcrunPath = join(dir, 'xcrun')
      await writeFile(xcrunPath, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'hang.mjs')}" "$@"\n`, 'utf8')
      await chmod(xcrunPath, 0o755)

      // 1. execFile path abort
      const acExec = new AbortController()
      const depsExec = createNodeSimctlDeps({
        platform: 'darwin',
        env: { PATH: `${dir}:/bin:/usr/bin` },
        signal: acExec.signal,
      })
      const startExec = Date.now()
      const pExec = depsExec.execSimctl(['list'], { timeoutMs: 10_000 })
      setTimeout(() => acExec.abort(), 50)
      const resExec = await pExec
      const elapsedExec = Date.now() - startExec
      assert.notEqual(resExec.exitCode, 0)
      assert.notEqual(resExec.timedOut, true)
      assert.ok(elapsedExec < 1000, `Expected prompt execFile abort, took ${elapsedExec}ms`)

      // 2. spawn stream path abort
      const acSpawn = new AbortController()
      const depsSpawn = createNodeSimctlDeps({
        platform: 'darwin',
        env: { PATH: `${dir}:/bin:/usr/bin` },
        signal: acSpawn.signal,
      })
      let sawLine = false
      const startSpawn = Date.now()
      const resSpawn = await depsSpawn.execSimctl(['bootstatus', 'U1'], {
        timeoutMs: 10_000,
        onStdoutLine: () => {
          if (!sawLine) {
            sawLine = true
            acSpawn.abort()
          }
        },
      })
      const elapsedSpawn = Date.now() - startSpawn
      assert.equal(sawLine, true)
      assert.notEqual(resSpawn.exitCode, 0)
      assert.notEqual(resSpawn.timedOut, true)
      assert.ok(elapsedSpawn < 1000, `Expected prompt spawn abort, took ${elapsedSpawn}ms`)

      // Pre-aborted signal short-circuits immediately
      const preAborted = await depsSpawn.execSimctl(['list'])
      assert.notEqual(preAborted.exitCode, 0)

      // ENOENT on both spawn stream and openSimulatorApp
      const enoentDeps = createNodeSimctlDeps({
        platform: 'darwin',
        env: { PATH: '/nonexistent' },
      })
      const spawnEnoent = await enoentDeps.execSimctl(['bootstatus', 'U1'], {
        onStdoutLine: () => undefined,
      })
      assert.equal(spawnEnoent.exitCode, 127)
      assert.equal(spawnEnoent.spawnErrorCode, 'ENOENT')

      const openEnoent = await enoentDeps.openSimulatorApp()
      assert.equal(openEnoent.exitCode, 127)
      assert.equal(openEnoent.spawnErrorCode, 'ENOENT')

      // Non-darwin openSimulatorApp
      const linuxDeps = createNodeSimctlDeps({ platform: 'linux' })
      const linuxOpen = await linuxDeps.openSimulatorApp('U1')
      assert.equal(linuxOpen.exitCode, 127)
      assert.match(linuxOpen.stderr, /macOS/i)

      // checkHostSupport() with no args and stripped PATH
      process.env.PATH = '/nonexistent'
      const hostSupport = await checkHostSupport()
      assert.equal(hostSupport.supported, false)
    } finally {
      process.env.PATH = savedPath
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('review regressions: M14 Xcode errors, L19 error domain guard, L1 name guards, and L2 env/secret redaction', () => {
    // M14: Xcode license & missing developer tools -> UNSUPPORTED_PLATFORM
    assert.equal(
      classifySimctlError({
        exitCode: 69,
        stdout: '',
        stderr: 'Agreeing to the Xcode/iOS license requires admin privileges',
      }).code,
      'UNSUPPORTED_PLATFORM',
    )
    assert.equal(
      classifySimctlError({
        exitCode: 1,
        stdout: '',
        stderr: 'xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)',
      }).code,
      'UNSUPPORTED_PLATFORM',
    )

    // L19: Non-SimError domain with code 405 must NOT misclassify as INVALID_STATE
    assert.equal(
      classifySimctlError({
        exitCode: 1,
        stdout: '',
        stderr: 'An error occurred (domain=NSCocoaErrorDomain, code=405): unexpected error',
      }).code,
      'COMMAND_FAILED',
    )

    // L1: Leading hyphen and control chars rejected in create/rename builders
    assert.throws(() => buildCreateArgs('--help', 'dt'), /must not start with "-"/i)
    assert.throws(() => buildCreateArgs('bad\nname', 'dt'), /control characters/i)
    assert.throws(() => buildRenameArgs('UDID-1', '-flag'), /must not start with "-"/i)

    // L2: Extended env scrubbing and secret redaction
    const scrubbed = scrubChildEnv({
      PATH: '/usr/bin',
      PGPASSWORD: 'secret-pg-password',
      DATABASE_URL: 'postgres://user:pass@db.example.com/db',
      NODE_OPTIONS: '--require /tmp/evil.js',
      DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    })
    assert.equal('PGPASSWORD' in scrubbed, false)
    assert.equal('DATABASE_URL' in scrubbed, false)
    assert.equal('NODE_OPTIONS' in scrubbed, false)
    assert.equal('DYLD_INSERT_LIBRARIES' in scrubbed, false)
    assert.equal(scrubbed.PATH, '/usr/bin')

    const redacted = redactSecrets(
      'slack=xoxb-1234567890-secret-token npm=npm_abcdefghijklmnopqrstuvwxyz1234 password=supersecret',
    )
    assert.equal(redacted.includes('secret-token'), false)
    assert.equal(redacted.includes('abcdefghijklmnopqrstuvwxyz'), false)
    assert.equal(redacted.includes('supersecret'), false)
    assert.equal(redacted.includes('xox-***'), true)
    assert.equal(redacted.includes('npm_***'), true)
    assert.equal(redacted.includes('password=***'), true)
  })
})
