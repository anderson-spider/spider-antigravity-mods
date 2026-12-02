import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore, defaultState } from '../server/store.ts'
import { expect, test } from './expect.ts'

test('persists preferences, saved views, and filesViewed across store instances', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitlab-store-test-'))
  try {
    const storeA = createStore(dir)
    const initial = await storeA.load()
    expect(initial).toEqual(defaultState())

    await storeA.savePreferences({ diffMode: 'split', listWidthPct: 999, autoRefresh: false })
    await storeA.saveView({
      id: 'v-review',
      name: 'Needs my review',
      filters: { q: 'checks:failing', state: 'opened', involvement: 'reviewing', sort: 'ready', hostOrProject: 'all' },
    })
    await storeA.setFileViewed('gitlab.example.com:g/p:12', 'sha-1', 'src/a.ts', true)
    await storeA.setFileViewed('gitlab.example.com:g/p:12', 'sha-1', 'src/b.ts', true)

    // Re-open fresh instance against the same directory
    const storeB = createStore(dir)
    const loaded = await storeB.load()
    expect(loaded.preferences.diffMode).toBe('split')
    expect(loaded.preferences.listWidthPct).toBe(70) // clamped
    expect(loaded.preferences.autoRefresh).toBe(false)
    expect(loaded.savedViews).toHaveLength(1)
    expect(loaded.savedViews[0]?.name).toBe('Needs my review')
    expect(loaded.filesViewed['gitlab.example.com:g/p:12']).toEqual({ sha: 'sha-1', paths: ['src/a.ts', 'src/b.ts'] })

    // Changing head SHA invalidates old viewed paths for that MR
    const afterPush = await storeB.setFileViewed('gitlab.example.com:g/p:12', 'sha-2', 'src/c.ts', true)
    expect(afterPush.filesViewed['gitlab.example.com:g/p:12']).toEqual({ sha: 'sha-2', paths: ['src/c.ts'] })

    // Unmarking the last file removes the record cleanly
    const afterClear = await storeB.setFileViewed('gitlab.example.com:g/p:12', 'sha-2', 'src/c.ts', false)
    expect(afterClear.filesViewed['gitlab.example.com:g/p:12']).toBeUndefined()

    const afterDelete = await storeB.deleteView('v-review')
    expect(afterDelete.savedViews).toHaveLength(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('recovers cleanly from corrupted JSON on disk with backup and supports ENOENT and in-memory fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitlab-store-corrupt-'))
  try {
    // Missing file (ENOENT) falls back to default state without creating backup files
    const store = createStore(dir)
    expect(await store.load()).toEqual(defaultState())
    expect(readdirSync(dir)).toEqual([])

    const statePath = join(dir, 'dashboard-state.json')
    writeFileSync(statePath, '{not valid json', 'utf8')
    expect(await store.load()).toEqual(defaultState())
    expect(existsSync(statePath)).toBe(false)

    const backups = readdirSync(dir).filter((f) => f.startsWith('dashboard-state.json.corrupt-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]!), 'utf8')).toBe('{not valid json')

    await store.savePreferences({ autoRefresh: false })
    expect(existsSync(statePath)).toBe(true)
    expect(readdirSync(dir).filter((f) => f.startsWith('dashboard-state.json.corrupt-'))).toEqual(backups)

    const mem = createStore(undefined)
    const saved = await mem.saveView({ name: 'In-memory view', filters: { q: 'draft:no' } })
    expect(saved.savedViews).toHaveLength(1)
    expect(saved.savedViews[0]?.filters.q).toBe('draft:no')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('persists registered repos with deduplication, removal, backwards compat, and new involvement filters', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitlab-store-repos-'))
  try {
    // Backwards compatibility: existing v0.4.0 state file without `repos`
    writeFileSync(
      join(dir, 'dashboard-state.json'),
      JSON.stringify({
        version: 1,
        preferences: { state: 'opened', involvement: 'waiting', sort: 'ready', hostOrProject: 'all', diffMode: 'unified', autoRefresh: true, showFileIndex: true, listWidthPct: 40 },
        savedViews: [{ id: 'v1', name: 'Others', filters: { q: '', state: 'opened', involvement: 'others', sort: 'ready', hostOrProject: 'all' } }],
        filesViewed: {},
      }),
      'utf8',
    )
    const store = createStore(dir)
    const loaded = await store.load()
    expect(loaded.repos).toEqual([])
    expect(loaded.preferences.involvement).toBe('waiting')
    expect(loaded.savedViews[0]?.filters.involvement).toBe('others')

    await store.addRepo({ path: '/repos/api/', host: 'GitLab.Example.Com', project: 'team/api' })
    await store.addRepo({ path: '/repos/web', host: 'gitlab.example.com', project: 'team/web' })
    // Deduplicates case-insensitively by host+project (updates path)
    const afterDedup = await store.addRepo({ path: '/repos/api-v2', host: 'gitlab.example.com', project: 'Team/API' })
    expect(afterDedup.repos).toEqual([
      { path: '/repos/web', host: 'gitlab.example.com', project: 'team/web' },
      { path: '/repos/api-v2', host: 'gitlab.example.com', project: 'Team/API' },
    ])

    // Remove by path
    const afterRemovePath = await store.removeRepo('/repos/web/')
    expect(afterRemovePath.repos).toHaveLength(1)

    // Remove by host|project (case-insensitive)
    const afterRemoveKey = await store.removeRepo('gitlab.example.com|team/api')
    expect(afterRemoveKey.repos).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('keeps the newest viewed path when an MR passes the viewed-paths cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitlab-store-viewed-cap-'))
  try {
    const mrKey = 'gitlab.example.com:g/p:7'
    const paths = Array.from({ length: 1_000 }, (_, i) => `src/file-${i}.ts`)
    writeFileSync(
      join(dir, 'dashboard-state.json'),
      JSON.stringify({ ...defaultState(), filesViewed: { [mrKey]: { sha: 'sha-1', paths } } }),
      'utf8',
    )
    const next = await createStore(dir).setFileViewed(mrKey, 'sha-1', 'src/newest.ts', true)
    const stored = next.filesViewed[mrKey]!.paths
    expect(stored).toHaveLength(1_000)
    expect(stored.includes('src/newest.ts')).toBe(true)
    expect(stored.includes('src/file-0.ts')).toBe(false)
    expect(stored.includes('src/file-999.ts')).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('refuses to save, and keeps the file, when the state file exists but cannot be read', async () => {
  // root reads a mode-000 file, so the unreadable-file case cannot be set up
  if (process.getuid?.() === 0) return
  const dir = mkdtempSync(join(tmpdir(), 'gitlab-store-unreadable-'))
  const statePath = join(dir, 'dashboard-state.json')
  try {
    await createStore(dir).saveView({ id: 'v-keep', name: 'Keep me', filters: { q: 'draft:no' } })
    const before = readFileSync(statePath, 'utf8')
    chmodSync(statePath, 0o000)

    const store = createStore(dir)
    let message = ''
    try {
      await store.savePreferences({ autoRefresh: false })
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }
    expect(message.includes('dashboard-state.json')).toBe(true)
    // Reads still answer, from the last state this process knows.
    expect(await store.load()).toEqual(defaultState())

    chmodSync(statePath, 0o600)
    expect(readFileSync(statePath, 'utf8')).toBe(before)
    expect((await createStore(dir).load()).savedViews[0]?.id).toBe('v-keep')
  } finally {
    if (existsSync(statePath)) chmodSync(statePath, 0o600)
    rmSync(dir, { recursive: true, force: true })
  }
})
