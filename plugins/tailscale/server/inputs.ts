// Tool input shapes for the Tailscale MCP server, checked against `SPECS` in tools.ts via `SchemaFor`.

export type WriteMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface ToolInputs {
  tailscale_get: {
    path: string
    fields?: readonly string[]
  }
  tailscale_write: {
    method: WriteMethod
    path: string
    body?: unknown
    ifMatch?: string
  }
}
