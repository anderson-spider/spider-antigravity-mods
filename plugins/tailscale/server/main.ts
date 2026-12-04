// Tailscale MCP server entrypoint: captures TAILSCALE_API_KEY at startup, scrubs it from process.env,
// and serves JSON-RPC 2.0 messages over stdin/stdout.
import { createInterface } from 'node:readline'
import { ENV_NAME, createTokenProvider } from './access.ts'
import { server } from './mcp.ts'
import { nodeFetch } from './node.ts'
import { runTool } from './tools.ts'

const capturedCredential = process.env[ENV_NAME]
delete process.env[ENV_NAME]

const auth = createTokenProvider(capturedCredential, nodeFetch)

const mcp = server({
  write: line => process.stdout.write(`${line}\n`),
  log: text => process.stderr.write(`${text}\n`),
  call: (name, input) => runTool(name, input, { fetch: nodeFetch, auth }),
})

createInterface({ input: process.stdin }).on('line', line => {
  void mcp.receive(line).catch(err => {
    process.stderr.write(`tailscale: receive failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
  })
})
