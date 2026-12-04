// Tailscale MCP tool definitions (`tailscale_get`, `tailscale_write`), compile-time schema checks, and dispatch.
import type { TokenProvider } from './access.ts'
import { WRITE_METHODS, call, type Fetch, type Reply } from './api.ts'
import type { ToolInputs } from './inputs.ts'
import { allOf, type SchemaFor } from './schema.ts'

type Inputs = ToolInputs

const PATH_HELP =
  'API path under https://api.tailscale.com/api/v2, starting with "/". "-" is the default tailnet (/tailnet/-/devices).'

export type ToolAnnotations = {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export type ToolSpec = {
  name: keyof ToolInputs
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required: readonly string[] }
  annotations?: ToolAnnotations
}

export const SPECS: readonly ToolSpec[] = [
  {
    name: 'tailscale_get',
    description:
      'Read the Tailscale API v2 with GET. Lists are unpaginated and answers past 60,000 characters are cut, so use fields to limit output. ' +
      'Secret fields (*Key, *Secret, *Token) are filtered. For ACL edits, GET /tailnet/-/acl first and keep its ETag.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: PATH_HELP },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Response keys to keep, at any nesting level.',
        },
      },
      required: ['path'],
    } satisfies SchemaFor<Inputs['tailscale_get']>,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'tailscale_write',
    description:
      'Change tailnet resources via Tailscale API v2 after user confirmation; this writes real state. Whole-tailnet deletion (DELETE /tailnet/{tailnet}) is refused. ' +
      'For POST /tailnet/-/acl, GET first and pass its ETag in ifMatch. Write responses retain new-key secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: allOf<Inputs['tailscale_write']['method']>()(...WRITE_METHODS) },
        path: { type: 'string', description: PATH_HELP },
        body: { description: 'JSON object or string; non-JSON strings are sent as HuJSON.' },
        ifMatch: {
          type: 'string',
          description: 'Quoted ETag from GET /tailnet/-/acl; prevents overwriting a concurrent edit.',
        },
      },
      required: ['method', 'path'],
    } satisfies SchemaFor<Inputs['tailscale_write']>,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
]

export async function runTool(
  name: keyof ToolInputs,
  input: Record<string, unknown>,
  deps: { fetch: Fetch; auth: TokenProvider },
): Promise<Reply> {
  if (name === 'tailscale_get') {
    const fields = Array.isArray(input.fields) ? input.fields.filter((f): f is string => typeof f === 'string') : undefined
    return call(deps.fetch, deps.auth, { method: 'GET', path: input.path, redact: true, fields })
  }

  const method = typeof input.method === 'string' ? input.method.trim().toUpperCase() : String(input.method).toUpperCase()
  if (!(WRITE_METHODS as readonly string[]).includes(method)) {
    return { text: `Invalid method: ${method}. Use ${WRITE_METHODS.join(', ')}.`, isError: true }
  }
  const ifMatch = typeof input.ifMatch === 'string' ? input.ifMatch : undefined
  return call(deps.fetch, deps.auth, { method, path: input.path, body: input.body, ifMatch })
}
