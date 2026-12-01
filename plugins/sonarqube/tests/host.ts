// The fake outside world the run tests share: environment, filesystem and the SonarQube API, as `Deps` for `run`.
import { ENV_NAMES, type EnvName } from '../server/access.ts'
import { run, type Deps, type Options } from '../server/run.ts'
import { SPECS, TOOLS, type ToolSpec } from '../server/tools.ts'
import { expect, test } from './expect.ts'

export type Tool = ToolSpec & { inputSchema: { properties: Record<string, { description?: string }>; required?: readonly string[] } }
export type Sent = { url: string; method?: string; headers?: Record<string, string> }
type Answer = { status?: number; text: string }

export const PREFIX = 'mcp_sonarqube_sonarqube_'
export const id = (name: string) => `${PREFIX}${name}`

export const BASE = 'https://sonar.example.com'
export const TOKEN = 'squ_test-token'
/** The Basic credentials SonarQube 9.x takes: the token as the user, an empty password. */
export const AUTH = `Basic ${btoa(`${TOKEN}:`)}`

export type Session = { options: Options; deps?: Deps }
type Result = { result: string; isError?: true }
export type Dollar = { tool: { call: (input: never) => Promise<Result> } }

export function hostTest(name: string, opts: { options?: Options } | (($: Dollar, on: Session) => unknown), body?: ($: Dollar, on: Session) => unknown): void {
  const [given, fn] = typeof opts === 'function' ? [{}, opts] : [opts, body!]
  test(name, () => {
    const session: Session = { options: given.options ?? {} }
    const $: Dollar = {
      tool: {
        call: async (input: never) => {
          const { tool, ...rest } = input as { tool: string } & Record<string, unknown>
          const short = tool.startsWith(PREFIX) ? (tool.slice(PREFIX.length) as keyof typeof TOOLS) : undefined
          if (!short || !TOOLS[short]) throw new Error(`no tool ${tool}`)
          if (!session.deps) throw new Error('world() first')
          const reply = await run(session.deps, TOOLS[short], rest, session.options)
          return reply.isError ? { result: reply.text, isError: true } : { result: reply.text }
        },
      },
    }
    return fn($, session)
  })
}

export function world(
  on: Session,
  opts: { env?: Record<string, string>; files?: Record<string, string>; cwd?: string; repos?: string[]; api?: Record<string, Answer> } = {},
) {
  const tools: Tool[] = []
  const sent: Sent[] = []
  const host = { env: {} as Record<string, string>, files: {} as Record<string, string>, cwd: '/proj', repos: ['/proj'], api: {} as Record<string, Answer>, ...opts, fetchError: undefined as string | undefined }

  on.deps = {
    access: {
      env: async () => {
        const values: Partial<Record<EnvName, string>> = {}
        for (const name of ENV_NAMES) values[name] = host.env[name]
        return values
      },
    },
    project: {
      cwd: async () => host.cwd,
      exists: async (path) => host.repos.some((repo) => path === `${repo}/.git`),
      read: async (path) => host.files[path],
    },
    fetch: async (url, init) => {
      sent.push({ url, method: init.method, headers: init.headers })
      if (host.fetchError) throw new Error(host.fetchError)
      const answer = host.api[url]
      const status = answer?.status ?? 200
      return { status, ok: status < 400, text: answer?.text ?? '{}' }
    },
  }

  return { tools, sent, host }
}

export async function started(_$: Dollar, tools: Tool[]): Promise<string[]> {
  tools.push(...(SPECS as unknown as Tool[]))
  expect(tools.length).toBeGreaterThan(0)
  return tools.map((tool) => tool.name)
}
