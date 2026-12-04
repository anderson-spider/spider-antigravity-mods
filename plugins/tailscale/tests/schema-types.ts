// Type-level checks for server/schema.ts, verified by tsc only (no test runner loads this file).
import type { ToolInputs } from '../server/inputs.ts'
import { allOf, type SchemaFor } from '../server/schema.ts'

type Input = { text: string; mode?: 'plain' | 'upper'; on?: boolean; count?: number; tags?: string[]; body?: unknown }
type NoneRequired = { text?: string }

const MODE = allOf<Input['mode']>()('plain', 'upper')
const T = { type: 'string' } as const

;({ type: 'object', properties: { path: T, fields: { type: 'array', items: T } }, required: ['path'] }) satisfies SchemaFor<ToolInputs['tailscale_get']>
;({ type: 'object', properties: { method: { type: 'string', enum: allOf<ToolInputs['tailscale_write']['method']>()('POST', 'PUT', 'PATCH', 'DELETE') }, path: T, body: {}, ifMatch: T }, required: ['method', 'path'] }) satisfies SchemaFor<ToolInputs['tailscale_write']>
;({ type: 'object', properties: { text: T, mode: { type: 'string', enum: MODE }, on: { type: 'boolean' }, count: { type: 'number' }, tags: { type: 'array', items: T }, body: {} }, required: ['text'] }) satisfies SchemaFor<Input>
;({ type: 'object', properties: { text: T } }) satisfies SchemaFor<NoneRequired>
;({ type: 'object', properties: { text: T }, required: [] }) satisfies SchemaFor<NoneRequired>

// @ts-expect-error a missing enum member
allOf<'a' | 'b'>()('a')
// @ts-expect-error an extra property not in ToolInputs
;({ type: 'object', properties: { path: T, extra: T }, required: ['path'] }) satisfies SchemaFor<ToolInputs['tailscale_get']>
