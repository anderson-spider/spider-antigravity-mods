# usage-monitor/mcp

## Overview

The stdio MCP server and MCP App packaging for usage-monitor.

- `main.mjs` is the process entry point from `../mcp_config.json`
  (`node ${PLUGIN_ROOT}/mcp/main.mjs`). It connects stdin and stdout to a
  newline-delimited JSON-RPC 2.0 server built by `server.mjs`, and sends tool
  calls to the backend through `../backend/api-actions.mjs`.
- The server exposes three tools and two `ui://` HTML resources (the dashboard
  and the Session Health card).
- `ui-bridge-entry.mjs` is the browser-side bridge bundled into the dashboard.
  It implements `window.mcpBridge.fetch` on top of the `usage_monitor_api` tool.
- `build-mcp-app.mjs` uses Vite to bundle the `../ui` sources and this bridge
  into single-file HTML build artifacts in `dist/` (`dist/dashboard.html`,
  `dist/health-card.html`). These are generated outputs: rebuild them with
  `pnpm --filter usage-monitor build:ui`. Do not edit them by hand.

## Interface

### MCP protocol (`server.mjs`)
- `createMcpServer(deps)` returns `{ receive(line) }`. `deps` is `{write, dispatchApi(pathname, method, data), readDashboardHtml, readHealthCardHtml?, log?, maxFrameBytes?, transferTtlMs?}`. [server.mjs:createMcpServer]
- JSON-RPC methods: `initialize` (returns `protocolVersion`, `capabilities {tools, resources}`, and `serverInfo {name:'usage-monitor', version}`), `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`. Notifications (no `id`) get no reply. [server.mjs:createMcpServer] [server.mjs:handleReadResource]
- Exported constants:
  - `PROTOCOL` (`'2025-06-18'`)
  - `SERVER_VERSION` (from `../plugin.json`)
  - `DASHBOARD_URI` (`ui://usage-monitor/dashboard.html`)
  - `HEALTH_CARD_URI` (`ui://usage-monitor/health-card.html`)
  - `DASHBOARD_MIME` (`text/html;profile=mcp-app`)
  - `TOOL_SPECS`

  [server.mjs:PROTOCOL] [server.mjs:DASHBOARD_URI] [server.mjs:HEALTH_CARD_URI] [server.mjs:DASHBOARD_MIME] [server.mjs:TOOL_SPECS]
- Tool `usage_monitor_dashboard({conversationId?, tab?})`. `tab` is one of `overview`, `consumption`, `steps`, `settings`. The tool links to `DASHBOARD_URI` with `aux_pane` and `global` entrypoints, and returns a text summary plus `{conversationId, tab}`. It builds the summary by dispatching `GET /api/telemetry` with `{range:'today', stepDetails:'display', conversationId?}`; on a failure or a status of 400 or more, the text is `Usage & Speed Monitor dashboard opened.` [server.mjs:TOOL_SPECS] [server.mjs:handleToolCall]
- Tool `usage_monitor_session_health({conversationId?})`: links to `HEALTH_CARD_URI`, calls `GET /api/session-health`, and returns `formatSessionHealthSummary` text with the payload. [server.mjs:TOOL_SPECS] [server.mjs:formatSessionHealthSummary]
- Tool `usage_monitor_api({path, method, query?, body?, transport?})`: visible only to the app (`_meta.ui.visibility ['app']`).
  - `path` is one of `BRIDGE_API_PATHS` or `/api/_mcp/chunk`. `method` is `GET` or `POST`.
  - It returns `structuredContent {status, ok}` plus one of `data`, `encoded {encoding, data}`, or `chunked {transferId, encoding, chunkIndex, totalChunks, chunk}`.

  [server.mjs:TOOL_SPECS] [server.mjs:writeBoundedApiResponse] [../shared/mcp-transport.mjs:MCP_CHUNK_PATH]
- Both resources carry `_meta.ui.prefersBorder` in `resources/list` and `resources/read`: `false` for the dashboard and `true` for the health card. [server.mjs:createMcpServer] [server.mjs:handleReadResource]
- `formatDashboardSummary(payload)` and `formatSessionHealthSummary(payload)` build plain-text summaries for tool results. `createCachedHtmlReader(startupHtmlPromise, fallbackReadHtml)` returns an HTML reader that serves the startup copy. [server.mjs:formatDashboardSummary] [server.mjs:createCachedHtmlReader]

### Browser bridge (`ui-bridge-entry.mjs`)
- `window.mcpBridge` provides `{fetch, conversationId, getHostCapabilities(), getHostContext(), getSurface(), onSurfaceChange(cb), onToolNavigation(cb), onHostLocaleChange(cb)}`. Each `on*` returns an unsubscribe function, and `fetch` resolves to `{ok, status, json()}`. [ui-bridge-entry.mjs:mcpAppFetch] [ui-bridge-entry.mjs:onToolNavigation]
- `window.sidecar` is a compatibility alias exposing `{fetch, conversationId}`. [ui-bridge-entry.mjs:mcpAppFetch]

### Build (`build-mcp-app.mjs`, `dashboard-entry.mjs`, `health-card-entry.mjs`)
- `buildMcpAppHtml()` returns `{outPath, byteLength, dashboard, healthCard}`. The package scripts `build`, `build:mcp`, and `build:ui` all run `node mcp/build-mcp-app.mjs`. [build-mcp-app.mjs:buildMcpAppHtml] [../package.json:scripts.build]
- `dashboard-entry.mjs` imports the dashboard CSS, then `./ui-bridge-entry.mjs`, then `../ui/dashboard/main.js`. `health-card-entry.mjs` imports only the health-card CSS and `main.js`, without the bridge. [dashboard-entry.mjs] [health-card-entry.mjs]

## Invariants
- stdout carries only JSON-RPC frames. `console.log` and `console.info` are redirected to `console.error` before any dynamic import, and only `safeWriteStdout` writes to `process.stdout`. Each frame is one JSON object followed by `\n`. [main.mjs:safeWriteStdout] [server.mjs:createMcpServer]
- `initialize` echoes the client's string `protocolVersion`, and otherwise returns `PROTOCOL`. [server.mjs:createMcpServer] [server.mjs:PROTOCOL]
- JSON-RPC errors:
  - Unparseable JSON returns `-32700`.
  - A message that is not an object (including batches) returns `-32600`.
  - An unknown method returns `-32601`.
  - An unknown tool or resource URI returns `-32602`.
  - A failing resource reader returns `-32603`.
  - Exceptions inside a tool are returned as `isError: true` results, not as JSON-RPC errors.

  [server.mjs:createMcpServer] [server.mjs:handleToolCall] [server.mjs:handleReadResource]
- `usage_monitor_api` accepts only the `METHOD:path` pairs in `BRIDGE_API_ROUTE_DEFS`, and handles `GET /api/_mcp/chunk` itself. Any other pair returns `{status:404, ok:false}`. `query` is forwarded only for GET and `body` only for POST, and only when the value is a plain object. [server.mjs:ALLOWED_ROUTES] [server.mjs:handleToolCall] [../shared/api-protocol.mjs:BRIDGE_API_ROUTE_DEFS]
- Frame limit:
  - The default is `DEFAULT_MAX_FRAME_BYTES` (512 KiB). `deps.maxFrameBytes` may override it if the value is at least 4096.
  - A client's `transport.maxFrameBytes` can only lower the limit, never raise it.
  - Gzip is used only when the client asks for `gzip+base64`.

  [server.mjs:normalizeMaxFrameBytes] [server.mjs:writeBoundedApiResponse]
- Chunking:
  - UTF-8 chunks never split a surrogate pair.
  - A response that needs more than `MAX_TRANSFER_CHUNKS` (4096) chunks returns 413.
  - Pending transfers live for 60 s (`TRANSFER_TTL_MS`), with at most 16 kept (`MAX_ACTIVE_TRANSFERS`). They are pruned lazily, and the oldest is evicted first.
  - A missing or expired chunk returns 410.

  [server.mjs:splitPayloadIntoFrameChunks] [server.mjs:TRANSFER_TTL_MS] [server.mjs:MAX_ACTIVE_TRANSFERS]
- The tab allowlist `overview`, `consumption`, `steps`, `settings` is enforced on both the server and the bridge. Any other value becomes `null`. [server.mjs:VALID_TABS] [ui-bridge-entry.mjs:VALID_TABS]
- The UI HTML is read once at startup and served from memory for the life of the process. It is re-read from disk only if the startup read failed. [main.mjs:dashboardHtmlPromise] [server.mjs:createCachedHtmlReader]
- Startup work runs in `setImmediate` and never blocks or breaks `initialize`. This covers CLI status line setup, LS discovery, and the snapshot refresh timer. The refresh is single-flight, and runs only when the `enableCliStatusLine` setting is not false and an LS address is known. [main.mjs:snapshotRefreshInFlight] [main.mjs:CLI_SNAPSHOT_REFRESH_MS]
- `main.mjs` passes `{ onRestart: () => {} }` to `dispatchBridgeApiRequest`. The current backend does not read `onRestart`. [main.mjs:mcp] [../backend/api-actions.mjs:dispatchBridgeApiRequest]
- Shutdown is idempotent:
  - When stdin closes, the server waits for in-flight requests and then exits, with a forced exit after 2000 ms.
  - `SIGINT`, `SIGTERM`, and stdout `EPIPE` exit immediately with code 0.

  [main.mjs:shutdown]
- Bridge surface: `data-surface="global"` is set when the bridge loads, before the handshake. After `app.connect()`, the surface becomes `aux_pane` when the host capabilities include `message` or `updateModelContext`, and stays `global` otherwise. [ui-bridge-entry.mjs:readyPromise] [ui-bridge-entry.mjs:currentSurface]
- Bridge navigation: an `ontoolresult` navigation that repeats the preceding `ontoolinput` one is suppressed. A navigation emitted while there are no subscribers is buffered (only the latest one), and replayed once to the first subscriber. [ui-bridge-entry.mjs:emitToolNavigation] [ui-bridge-entry.mjs:onToolNavigation]
- The bridge allows at most 4 concurrent `callServerTool` fetches (`MAX_IN_FLIGHT`). Extra calls queue in FIFO order. Every fetch waits for `app.connect()` and respects `AbortSignal`. [ui-bridge-entry.mjs:MAX_IN_FLIGHT] [ui-bridge-entry.mjs:acquireSlot] [ui-bridge-entry.mjs:readyPromise]
- Build constraints:
  - Each HTML file must be smaller than 10 MiB (`MAX_RESOURCE_BYTES`) and contain a JS entry and non-empty CSS.
  - `</script` and `</style` are escaped when inlined.
  - `__PLUGIN_VERSION__` is set from `../plugin.json`. The bridge falls back to `0.0.0-dev` when it is missing.

  [build-mcp-app.mjs:MAX_RESOURCE_BYTES] [build-mcp-app.mjs:escapeInlineScript] [ui-bridge-entry.mjs:MCP_APP_VERSION]

## Side Effects
- Reads stdin line by line, writes JSON-RPC frames to stdout, and writes diagnostics to stderr. [main.mjs:rl] [main.mjs:safeWriteStdout]
- Reads `dist/dashboard.html` and `dist/health-card.html` at startup. `server.mjs` reads `../plugin.json` when it loads. [main.mjs:DASHBOARD_HTML_PATH] [server.mjs:readPluginVersion]
- At startup, calls `ensureCliStatusLineConfigured({enabled:true})` when the `enableCliStatusLine` setting is not false. This may rewrite the Antigravity CLI `settings.json`. It also calls `ensureLsEndpointDiscovered({force:false})` without waiting for the result. [main.mjs:ensureCliStatusLineConfigured] [main.mjs:ensureLsEndpointDiscovered]
- Starts an unref'd 60 s `setInterval` that calls `GET /api/telemetry` (`range:'today'`, `stepDetails:'display'`). The backend then writes `<DATA_DIR>/cli-status-snapshot.json`. [main.mjs:snapshotRefreshTimer] [../backend/telemetry-builder.mjs:buildTelemetryPayloadInternal]
- Tool calls reach the backend routes, including the routes that change state: `POST /api/settings`, `POST /api/settings/reset`, and `POST /api/cache/rebuild`. [server.mjs:handleToolCall] [../shared/api-protocol.mjs:BRIDGE_API_ROUTE_DEFS]
- Keeps an in-memory `pendingTransfers` Map with no timers. Calls `process.exit` on shutdown. Handles `SIGINT`, `SIGTERM`, and `EPIPE`. [server.mjs:pendingTransfers] [main.mjs:shutdown]
- The `mcp/*.mjs` files contain no direct environment reads or child-process calls, but the server process does both through the backend. The dynamic imports in `main.mjs` load `../backend/config.mjs`, which reads environment variables at load time. The startup `ensureLsEndpointDiscovered` call can run `ps`, `ss`, `lsof`, or `powershell.exe` through `execFile`. [main.mjs] [main.mjs:ensureLsEndpointDiscovered] [../backend/ls-discovery.mjs:execLsDiscoveryCmd]
- Bridge (browser):
  - Sets `data-mcp-app`, `data-surface`, and `data-theme` on `document.documentElement`, and applies the host theme, fonts, and CSS variables.
  - Installs `window.mcpBridge` and `window.sidecar`.
  - Talks to the host only through the `@modelcontextprotocol/ext-apps` `App` instance.

  [ui-bridge-entry.mjs:applyHostContext] [ui-bridge-entry.mjs:app]
- Build: runs an in-memory Vite build, creates the `dist/` directory, writes `dist/dashboard.html` and `dist/health-card.html`, and logs the output sizes. [build-mcp-app.mjs:buildSingleHtmlApp] [build-mcp-app.mjs:DIST_DIR]

## Verification
- Run: `pnpm --filter usage-monitor test` (covered by `tests/mcp-server.test.mjs`, `tests/modern-ui.test.mjs`, `tests/cross-module-regressions.test.mjs`)
- Rebuild artifacts: `pnpm --filter usage-monitor build:ui`
- Run: `pnpm --filter usage-monitor typecheck`
