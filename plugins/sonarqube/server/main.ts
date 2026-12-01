// The sonarqube MCP server: started by Antigravity from mcp_config.json, receiving credentials from plugin variables or the user's environment.
import { createInterface } from 'node:readline'
import { ENV_NAMES, type EnvName } from './access.ts'
import { server } from './mcp.ts'
import { nodeDeps, resolveCwd } from './node.ts'
import { run } from './run.ts'
import { TOOLS } from './tools.ts'

/** Captured at startup from Antigravity plugin variables (or user environment), then scrubbed from process.env. */
const capturedEnv: Partial<Record<EnvName, string>> = {}
for (const name of ENV_NAMES) {
  const value = process.env[name]
  if (value !== undefined) capturedEnv[name] = value
  delete process.env[name]
}

const mcp = server({
  write: line => process.stdout.write(`${line}\n`),
  log: text => process.stderr.write(`${text}\n`),
  call: async (name, input, context) => {
    const baseCwd = context.cwd ?? process.cwd()
    const resolved = await resolveCwd(input.cwd, baseCwd)
    if (resolved.error !== undefined) return { text: resolved.error, isError: true }
    return run(nodeDeps(resolved.cwd, capturedEnv), TOOLS[name], input, {})
  },
})

createInterface({ input: process.stdin }).on('line', line => {
  void mcp.receive(line).catch(err => {
    process.stderr.write(`sonarqube: receive failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
  })
})
