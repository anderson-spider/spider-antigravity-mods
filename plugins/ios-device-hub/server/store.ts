import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface SimulatorFilterPrefs {
  state?: string
  runtime?: string
  query?: string
}

export interface HubPreferences {
  version: 1
  pinnedUdids: string[]
  defaultRuntime?: string
  lastFilter: SimulatorFilterPrefs
}

export interface HubPrefsPatch {
  pinnedUdids?: readonly string[]
  pinUdid?: string
  unpinUdid?: string
  defaultRuntime?: string | null
  lastFilter?: SimulatorFilterPrefs | null
}

export interface PrefsStore {
  load(): Promise<HubPreferences>
  update(patch: HubPrefsPatch): Promise<HubPreferences>
  togglePin(udid: string, pinned?: boolean): Promise<HubPreferences>
  unpin(udids: readonly string[]): Promise<HubPreferences>
}

const STATE_FILENAME = 'ios-device-hub-state.json'
const MAX_PINNED_UDIDS = 200
const MAX_UDID_LEN = 128
const MAX_STR_LEN = 256
const MAX_QUERY_LEN = 300

const ALLOWED_FILTER_STATES = new Set([
  'Booted',
  'Shutdown',
  'Booting',
  'Shutting Down',
  'Creating',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function defaultPreferences(): HubPreferences {
  return {
    version: 1,
    pinnedUdids: [],
    lastFilter: {},
  }
}

function sanitizePinnedUdids(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_UDID_LEN || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= MAX_PINNED_UDIDS) break
  }
  return result
}

function sanitizeDefaultRuntime(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().slice(0, MAX_STR_LEN)
  return trimmed.length > 0 ? trimmed : undefined
}

function sanitizeFilter(raw: unknown): SimulatorFilterPrefs {
  if (!isPlainObject(raw)) return {}
  const out: SimulatorFilterPrefs = {}

  if (typeof raw.state === 'string') {
    const trimmedState = raw.state.trim()
    if (ALLOWED_FILTER_STATES.has(trimmedState)) {
      out.state = trimmedState
    }
  }
  if (typeof raw.runtime === 'string') {
    const trimmedRuntime = raw.runtime.trim().slice(0, MAX_STR_LEN)
    if (trimmedRuntime.length > 0) {
      out.runtime = trimmedRuntime
    }
  }
  if (typeof raw.query === 'string') {
    const trimmedQuery = raw.query.trim().slice(0, MAX_QUERY_LEN)
    if (trimmedQuery.length > 0) {
      out.query = trimmedQuery
    }
  }

  return out
}

export function sanitizePreferences(raw: unknown): HubPreferences {
  if (!isPlainObject(raw)) return defaultPreferences()
  const pinnedUdids = sanitizePinnedUdids(raw.pinnedUdids)
  const defaultRuntime = sanitizeDefaultRuntime(raw.defaultRuntime)
  const lastFilter = sanitizeFilter(raw.lastFilter)

  return {
    version: 1,
    pinnedUdids,
    ...(defaultRuntime !== undefined ? { defaultRuntime } : {}),
    lastFilter,
  }
}

export function createStore(dataDir?: string): PrefsStore {
  const cleanDir = typeof dataDir === 'string' && dataDir.trim().length > 0 ? dataDir.trim() : undefined
  const filePath = cleanDir ? join(cleanDir, STATE_FILENAME) : undefined
  let memory: HubPreferences | undefined
  let queue: Promise<void> = Promise.resolve()

  async function readDisk(): Promise<HubPreferences> {
    if (!filePath) {
      if (!memory) memory = defaultPreferences()
      return structuredClone(memory)
    }
    try {
      const raw = await readFile(filePath, 'utf8')
      try {
        memory = sanitizePreferences(JSON.parse(raw))
      } catch {
        await rename(filePath, `${filePath}.corrupt-${Date.now()}`).catch(() => undefined)
        memory = defaultPreferences()
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        memory = defaultPreferences()
      } else {
        throw err
      }
    }
    return structuredClone(memory)
  }

  async function writeDisk(data: HubPreferences): Promise<void> {
    if (!filePath || !cleanDir) {
      memory = structuredClone(data)
      return
    }
    await mkdir(cleanDir, { recursive: true, mode: 0o700 })
    const tmpPath = join(
      cleanDir,
      `.${STATE_FILENAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`,
    )
    const payload = `${JSON.stringify(data, null, 2)}\n`
    try {
      await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      await rename(tmpPath, filePath)
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined)
      throw err
    }
    memory = structuredClone(data)
  }

  function enqueue(mutator: (current: HubPreferences) => HubPreferences): Promise<HubPreferences> {
    const task = queue.then(async () => {
      const current = await readDisk()
      const next = sanitizePreferences(mutator(current))
      await writeDisk(next)
      return structuredClone(next)
    })
    queue = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  return {
    load: () => queue.then(() => readDisk()),

    update: (patch) =>
      enqueue((current) => {
        let pinnedUdids = patch.pinnedUdids !== undefined ? [...patch.pinnedUdids] : [...current.pinnedUdids]
        if (patch.pinUdid !== undefined) {
          const cleanPin = patch.pinUdid.trim()
          if (cleanPin) {
            pinnedUdids = [cleanPin, ...pinnedUdids.filter((id) => id.toLowerCase() !== cleanPin.toLowerCase())]
          }
        }
        if (patch.unpinUdid !== undefined) {
          const cleanUnpin = patch.unpinUdid.trim().toLowerCase()
          if (cleanUnpin) {
            pinnedUdids = pinnedUdids.filter((id) => id.toLowerCase() !== cleanUnpin)
          }
        }
        const next: HubPreferences = {
          version: 1,
          pinnedUdids,
          lastFilter:
            patch.lastFilter === null
              ? {}
              : patch.lastFilter !== undefined
                ? patch.lastFilter
                : { ...current.lastFilter },
        }
        if (patch.defaultRuntime === null) {
          // Cleared explicitly
        } else if (patch.defaultRuntime !== undefined) {
          next.defaultRuntime = patch.defaultRuntime
        } else if (current.defaultRuntime !== undefined) {
          next.defaultRuntime = current.defaultRuntime
        }
        return next
      }),

    togglePin: (udid, pinned) =>
      enqueue((current) => {
        const cleanUdid = udid.trim()
        if (!cleanUdid) {
          throw new Error('Simulator UDID must be a non-empty string.')
        }
        const exists = current.pinnedUdids.includes(cleanUdid)
        const shouldPin = pinned !== undefined ? pinned : !exists
        const pinnedUdids = shouldPin
          ? exists
            ? current.pinnedUdids
            : [...current.pinnedUdids, cleanUdid]
          : current.pinnedUdids.filter((item) => item !== cleanUdid)

        return {
          ...current,
          pinnedUdids,
        }
      }),

    unpin: (udids) => {
      const removeSet = new Set(udids.map((id) => id.trim().toLowerCase()).filter((id) => id.length > 0))
      if (removeSet.size === 0) {
        return queue.then(() => readDisk())
      }
      const task = queue.then(async () => {
        const current = await readDisk()
        const remaining = current.pinnedUdids.filter((id) => !removeSet.has(id.toLowerCase()))
        if (remaining.length === current.pinnedUdids.length) {
          return structuredClone(current)
        }
        const next = sanitizePreferences({
          ...current,
          pinnedUdids: remaining,
        })
        await writeDisk(next)
        return structuredClone(next)
      })
      queue = task.then(
        () => undefined,
        () => undefined,
      )
      return task
    },
  }
}
