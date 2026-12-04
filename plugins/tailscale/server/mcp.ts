// Zero-dependency Model Context Protocol server over stdio (JSON-RPC 2.0, one message per line).
import { readFileSync } from 'node:fs'
import type { Reply } from './api.ts'
import { SPECS, type ToolSpec } from './tools.ts'

function readPluginVersion(): string {
  try {
    const raw = readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export const PROTOCOL = '2025-06-18'
export const SERVER_VERSION = readPluginVersion()

type Id = string | number
type Message = { jsonrpc?: string; id?: Id | null; method?: string; params?: Record<string, unknown> }

export type Server = {
  /** Handles one line from the client; answers through `write`. */
  receive: (line: string) => Promise<void>
}

export type ServerDeps = {
  write: (line: string) => void
  call: (name: ToolSpec['name'], input: Record<string, unknown>) => Promise<Reply>
  /** Diagnostic line for stderr, never written to stdout. */
  log?: (text: string) => void
}

const NAMES: ReadonlySet<string> = new Set(SPECS.map(spec => spec.name))

export function server(deps: ServerDeps): Server {
  const send = (message: Record<string, unknown>) => deps.write(JSON.stringify({ jsonrpc: '2.0', ...message }))
  const answer = (id: Id, result: unknown) => send({ id, result })
  const fail = (id: Id, code: number, message: string) => send({ id, error: { code, message } })

  async function handleCall(id: Id, params: Record<string, unknown>): Promise<void> {
    const name = params.name
    if (typeof name !== 'string' || !NAMES.has(name)) return fail(id, -32602, `Unknown tool: ${String(name)}`)
    const args = params.arguments
    const input = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
    let reply: Reply
    try {
      reply = await deps.call(name as ToolSpec['name'], input)
    } catch (err) {
      deps.log?.(`tailscale: ${name} failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
      reply = {
        text: 'The tailscale tool failed before it could answer. Try again; if it repeats, check the Antigravity MCP logs.',
        isError: true,
      }
    }
    answer(id, { content: [{ type: 'text', text: reply.text }], ...(reply.isError ? { isError: true } : {}) })
  }

  return {
    async receive(line) {
      if (!line.trim()) return
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        return send({ id: null, error: { code: -32700, message: 'Parse error' } })
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return send({ id: null, error: { code: -32600, message: 'Invalid Request' } })
      }
      const message = raw as Message
      const { id, method } = message
      // Notifications carry no id and need no response.
      if (method === undefined || id === undefined || id === null) return

      const rawParams = message.params
      const params = rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams : {}

      switch (method) {
        case 'initialize': {
          const asked = params.protocolVersion
          return answer(id, {
            protocolVersion: typeof asked === 'string' ? asked : PROTOCOL,
            capabilities: { tools: {} },
            serverInfo: { name: 'tailscale', version: SERVER_VERSION },
          })
        }
        case 'ping':
          return answer(id, {})
        case 'tools/list':
          return answer(id, {
            tools: SPECS.map(spec => ({
              name: spec.name,
              description: spec.description,
              inputSchema: spec.inputSchema,
              ...(spec.annotations ? { annotations: spec.annotations } : {}),
            })),
          })
        case 'tools/call':
          await handleCall(id, params)
          return
        default:
          return fail(id, -32601, `Method not found: ${method}`)
      }
    },
  }
}
