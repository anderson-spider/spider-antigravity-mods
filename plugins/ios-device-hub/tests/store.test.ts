import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { createStore, defaultPreferences } from '../server/store.ts'

describe('store', () => {
  test('load on empty directory returns defaults without creating side-effect files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-'))
    try {
      const store = createStore(dir)
      const prefs = await store.load()
      assert.deepEqual(prefs, defaultPreferences())
      const entries = await readdir(dir)
      assert.deepEqual(entries, [])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('creates nested directory with secure modes and leaves no leftover temp files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-nested-'))
    const nested = join(root, 'nested', 'state')
    try {
      const store = createStore(nested)
      await store.update({ defaultRuntime: 'iOS 26.5' })

      const entries = await readdir(nested)
      assert.deepEqual(entries, ['ios-device-hub-state.json'])

      if (process.platform !== 'win32') {
        const dirStats = await stat(nested)
        const fileStats = await stat(join(nested, 'ios-device-hub-state.json'))
        assert.equal(dirStats.mode & 0o777, 0o700)
        assert.equal(fileStats.mode & 0o777, 0o600)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('persists deduplicated pinnedUdids, defaultRuntime, and lastFilter across instances', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-persist-'))
    try {
      const storeA = createStore(dir)
      await storeA.update({
        pinnedUdids: ['UDID-1', 'UDID-1', 'UDID-2'],
        defaultRuntime: 'iOS 26.5',
        lastFilter: { state: 'Booted', runtime: 'iOS 26.5', query: 'iPhone' },
      })

      const storeB = createStore(dir)
      const loaded = await storeB.load()
      assert.deepEqual(loaded, {
        version: 1,
        pinnedUdids: ['UDID-1', 'UDID-2'],
        defaultRuntime: 'iOS 26.5',
        lastFilter: { state: 'Booted', runtime: 'iOS 26.5', query: 'iPhone' },
      })

      const cleared = await storeB.update({ defaultRuntime: null, lastFilter: null })
      assert.deepEqual(cleared, {
        version: 1,
        pinnedUdids: ['UDID-1', 'UDID-2'],
        lastFilter: {},
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('backs up corrupt JSON and recovers cleanly on next write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-corrupt-'))
    try {
      const stateFile = join(dir, 'ios-device-hub-state.json')
      await writeFile(stateFile, '{not valid json', 'utf8')

      const store = createStore(dir)
      const loaded = await store.load()
      assert.deepEqual(loaded, defaultPreferences())

      const entriesAfterLoad = await readdir(dir)
      const backupName = entriesAfterLoad.find((name) => name.startsWith('ios-device-hub-state.json.corrupt-'))
      assert.ok(backupName)
      assert.equal(await readFile(join(dir, backupName), 'utf8'), '{not valid json')

      await store.togglePin('U1', true)
      const entriesAfterUpdate = await readdir(dir)
      assert.equal(entriesAfterUpdate.includes('ios-device-hub-state.json'), true)
      assert.equal(entriesAfterUpdate.includes(backupName), true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('sanitizes malformed fields on load', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-sanitize-'))
    try {
      const stateFile = join(dir, 'ios-device-hub-state.json')
      await writeFile(
        stateFile,
        JSON.stringify({
          version: 99,
          pinnedUdids: [123, '', '  U1  ', 'U1'],
          defaultRuntime: '   ',
          lastFilter: { state: 'BogusState', query: '  17  ' },
        }),
        'utf8',
      )

      const loaded = await createStore(dir).load()
      assert.deepEqual(loaded, {
        version: 1,
        pinnedUdids: ['U1'],
        lastFilter: { query: '17' },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('serializes concurrent updates without losing any patch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-concurrent-'))
    try {
      const store = createStore(dir)
      await Promise.all([
        store.togglePin('U1', true),
        store.togglePin('U2', true),
        store.update({ defaultRuntime: 'iOS 27.0' }),
        store.update({ lastFilter: { state: 'Booted' } }),
      ])

      const reloaded = await createStore(dir).load()
      assert.deepEqual(reloaded, {
        version: 1,
        pinnedUdids: ['U1', 'U2'],
        defaultRuntime: 'iOS 27.0',
        lastFilter: { state: 'Booted' },
      })

      const entries = await readdir(dir)
      assert.deepEqual(entries, ['ios-device-hub-state.json'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('in-memory fallback persists across operations when dataDir is undefined', async () => {
    const store = createStore(undefined)
    assert.deepEqual(await store.load(), defaultPreferences())
    await store.togglePin('U1', true)
    await store.update({ defaultRuntime: 'iOS 26.5', lastFilter: { query: 'Pro' } })
    assert.deepEqual(await store.load(), {
      version: 1,
      pinnedUdids: ['U1'],
      defaultRuntime: 'iOS 26.5',
      lastFilter: { query: 'Pro' },
    })
  })

  test('unpin removes UDIDs case-insensitively and serializes atomically with concurrent togglePin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-unpin-'))
    try {
      const store = createStore(dir)
      await store.togglePin('AAAAAAAA-1111-4111-8111-111111111111', true)

      await Promise.all([
        store.unpin(['aaaaaaaa-1111-4111-8111-111111111111']),
        store.togglePin('OTHER-PINNED-UDID', true),
      ])

      const loaded = await createStore(dir).load()
      assert.deepEqual(loaded.pinnedUdids, ['OTHER-PINNED-UDID'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('unpin with no matching UDIDs does not create side-effect files on empty directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-unpin-noop-'))
    try {
      const store = createStore(dir)
      const prefs = await store.unpin(['NON-EXISTENT-UDID'])
      assert.deepEqual(prefs, defaultPreferences())
      assert.deepEqual(await readdir(dir), [])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('cleans up orphaned .tmp file when rename fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-rename-fail-'))
    try {
      // Force rename() to fail by placing a directory at the target state file path
      await mkdir(join(dir, 'ios-device-hub-state.json'))
      const store = createStore(dir)

      await assert.rejects(() => store.update({ defaultRuntime: 'iOS 27.0' }))
      const entries = await readdir(dir)
      assert.deepEqual(entries, ['ios-device-hub-state.json'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('togglePin rejects blank UDID and unpin with empty/blank inputs is a disk no-op', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-empty-unpin-'))
    try {
      const store = createStore(dir)
      await assert.rejects(() => store.togglePin('   '), /non-empty string/i)
      assert.deepEqual(await readdir(dir), [])

      const p1 = await store.unpin([])
      assert.deepEqual(p1, defaultPreferences())
      assert.deepEqual(await readdir(dir), [])

      const p2 = await store.unpin(['  ', ''])
      assert.deepEqual(p2, defaultPreferences())
      assert.deepEqual(await readdir(dir), [])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('propagates non-ENOENT read errors instead of wiping preferences and supports atomic pinUdid/unpinUdid', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-eisdir-'))
    try {
      // M8: EISDIR when state file path is a directory must throw instead of silently returning defaults
      await mkdir(join(dir, 'ios-device-hub-state.json'))
      const brokenStore = createStore(dir)
      await assert.rejects(() => brokenStore.load())
    } finally {
      await rm(dir, { recursive: true, force: true })
    }

    const dir2 = await mkdtemp(join(tmpdir(), 'ios-device-hub-store-delta-pin-'))
    try {
      const store = createStore(dir2)
      await Promise.all([
        store.update({ pinUdid: 'UDID-1' }),
        store.update({ pinUdid: 'UDID-2' }),
      ])
      const afterPin = await store.load()
      assert.deepEqual(afterPin.pinnedUdids, ['UDID-2', 'UDID-1'])

      const afterUnpin = await store.update({ unpinUdid: 'udid-1' })
      assert.deepEqual(afterUnpin.pinnedUdids, ['UDID-2'])
    } finally {
      await rm(dir2, { recursive: true, force: true })
    }
  })
})
