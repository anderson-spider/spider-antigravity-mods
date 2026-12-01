// Stdio JSON-RPC 2.0 entrypoint for the ios-device-hub MCP server.
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createLifecycleService } from './lifecycle.ts'
import { createBundledHtmlReader, createMcpServer, SERVER_VERSION } from './mcp.ts'
import { createNodeSimctlDeps } from './node.ts'
import { redactSecrets } from './redact.ts'
import { createStore } from './store.ts'
import { createToolDispatcher, HUB_MIME, HUB_URI, SPECS } from './tools.ts'

// Keep stdout strictly reserved for NDJSON JSON-RPC messages.
console.log = (...args: unknown[]) => console.error(...args)
console.info = (...args: unknown[]) => console.error(...args)

function parseDataDir(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? ''
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim()
      return value && !/^\$\{[A-Z0-9_]+\}$/.test(value) ? value : undefined
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      const value = (argv[i + 1] ?? '').trim()
      return value && !/^\$\{[A-Z0-9_]+\}$/.test(value) ? value : undefined
    }
  }
  return undefined
}

const FALLBACK_HUB_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>iOS Device Hub</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif; margin: 24px; color: #1f2328; background: #ffffff; }
    main { max-width: 560px; margin: 0 auto; padding: 20px; border: 1px solid #d0d7de; border-radius: 10px; }
    h1 { font-size: 1.15rem; margin: 0 0 8px; }
    p { margin: 0 0 10px; line-height: 1.5; color: #57606a; }
    code { background: #f6f8fa; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
  </style>
</head>
<body>
  <main>
    <h1>iOS Device Hub</h1>
    <p>The interactive UI bundle (<code>ui/dist/app.html</code>) has not been built yet.</p>
    <p>Use the MCP simulator tools (<code>ios_simulator_list</code>, <code>ios_simulator_start</code>, <code>ios_simulator_stop</code>, <code>ios_simulator_create</code>, <code>ios_simulator_delete</code>, <code>ios_simulator_manage</code>) or build the UI bundle to enable the visual panel.</p>
  </main>
</body>
</html>
`

const dataDir = parseDataDir(process.argv.slice(2))
const shutdownController = new AbortController()
const deps = createNodeSimctlDeps({ signal: shutdownController.signal })
const store = createStore(dataDir)
const lifecycle = createLifecycleService(deps, store)
const dispatcher = createToolDispatcher({ deps, lifecycle, store })

const defaultHtmlPath = fileURLToPath(new URL('../ui/dist/app.html', import.meta.url))
const readHubHtml = createBundledHtmlReader(
  defaultHtmlPath,
  () => process.env.IOS_DEVICE_HUB_APP_HTML,
  FALLBACK_HUB_HTML,
)

let stdoutBroken = false

const mcp = createMcpServer({
  name: 'ios-device-hub',
  version: SERVER_VERSION,
  tools: SPECS,
  resources: [
    {
      uri: HUB_URI,
      name: 'iOS Device Hub',
      description: 'Interactive iOS Simulator lifecycle manager and status hub.',
      mimeType: HUB_MIME,
      _meta: {
        ui: {
          prefersBorder: false,
          permissions: { clipboardWrite: {} },
        },
      },
      read: readHubHtml,
    },
  ],
  write: (line) => {
    if (stdoutBroken) return
    try {
      process.stdout.write(`${line}\n`)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPIPE') {
        stdoutBroken = true
      }
    }
  },
  log: (text) => {
    process.stderr.write(`${redactSecrets(text)}\n`)
  },
  call: (name, input, context) => dispatcher.call(name, input, context),
})

const inFlight = new Set<Promise<void>>()
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  const task = mcp
    .receive(line)
    .catch((err) => {
      const detail = err instanceof Error ? err.stack ?? err.message : String(err)
      process.stderr.write(`ios-device-hub: receive failed: ${redactSecrets(detail)}\n`)
    })
    .finally(() => {
      inFlight.delete(task)
    })
  inFlight.add(task)
})

let shuttingDown = false
async function shutdown(exitCode?: number): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  shutdownController.abort()
  try {
    rl.close()
  } catch {
    // Ignore close errors during shutdown
  }
  await Promise.allSettled(inFlight)
  if (exitCode !== undefined) {
    process.exit(exitCode)
  }
}

process.stdout.on('error', (err) => {
  if ((err as NodeJS.ErrnoException).code === 'EPIPE') {
    stdoutBroken = true
    void shutdown(0)
  }
})

rl.on('close', () => {
  void shutdown()
})

process.on('SIGINT', () => {
  void shutdown(0)
})

process.on('SIGTERM', () => {
  void shutdown(0)
})
