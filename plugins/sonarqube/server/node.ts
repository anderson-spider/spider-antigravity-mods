// What a SonarQube call needs from outside, on Node: fetch (dropping Authorization on cross-origin redirects),
// environment variables, and filesystem reads for sonar-project.properties detection.
import { access, readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { ENV_NAMES, type EnvName } from './access.ts'
import type { Fetch } from './api.ts'
import type { Deps } from './run.ts'

const REDIRECTS = 3

/**
 * fetch for SonarQube GET requests. Redirects are followed manually up to 3 hops, permanently dropping the
 * Authorization header once a redirect leaves the configured origin so the Basic token never travels to another host.
 */
export const nodeFetch = async (
  url: string,
  init: Parameters<Fetch>[1],
  fetcher: typeof fetch = fetch,
): Promise<Awaited<ReturnType<Fetch>>> => {
  const origin = new URL(url).origin
  let at = url
  let sameOrigin = true
  let response = await fetcher(at, { method: init.method, headers: init.headers, redirect: 'manual' })
  for (let hop = 0; hop < REDIRECTS && response.status >= 300 && response.status < 400 && response.headers.get('location'); hop++) {
    const location = response.headers.get('location')!
    await response.body?.cancel().catch(() => {})
    at = new URL(location, at).toString()
    sameOrigin = sameOrigin && new URL(at).origin === origin
    const headers = sameOrigin
      ? init.headers
      : Object.fromEntries(Object.entries(init.headers).filter(([name]) => name.toLowerCase() !== 'authorization'))
    response = await fetcher(at, { method: 'GET', headers, redirect: 'manual' })
  }
  return { status: response.status, ok: response.ok, text: await response.text() }
}

/** Validates an optional `cwd` tool argument, falling back to `fallbackCwd` when omitted. */
export async function resolveCwd(
  inputCwd: unknown,
  fallbackCwd: string,
  isDir: (path: string) => Promise<boolean> = async path => {
    try {
      return (await stat(path)).isDirectory()
    } catch {
      return false
    }
  },
): Promise<{ cwd: string; error?: undefined } | { cwd?: undefined; error: string }> {
  if (inputCwd === undefined || inputCwd === null) return { cwd: fallbackCwd }
  if (typeof inputCwd !== 'string' || !inputCwd.trim()) return { error: 'cwd must be a non-empty absolute directory path.' }
  const dir = inputCwd.trim()
  if (!isAbsolute(dir)) return { error: 'cwd must be an absolute directory path.' }
  if (!(await isDir(dir))) return { error: `cwd is not an existing directory: ${dir}` }
  return { cwd: resolve(dir) }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** The deps of one call in `cwd`, using `envSnapshot` when provided or reading `process.env` as fallback. */
export function nodeDeps(cwd: string, envSnapshot?: Partial<Record<EnvName, string>>): Deps {
  return {
    fetch: nodeFetch,
    access: {
      env: async () => {
        if (envSnapshot) return { ...envSnapshot }
        const values: Partial<Record<EnvName, string>> = {}
        for (const name of ENV_NAMES) values[name] = process.env[name]
        return values
      },
    },
    project: {
      cwd: async () => cwd,
      exists: pathExists,
      read: async path => {
        try {
          return await readFile(path, 'utf8')
        } catch {
          return undefined
        }
      },
    },
  }
}
