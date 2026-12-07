# session-lens

## Overview

Google Antigravity plugin that monitors token usage, generation speed (`tok/s`), TTFT, context breakdown, quota pace, Session Health, and per-step / historical Tool Telemetry. It works offline, from local Antigravity data. It has three surfaces:

- an MCP App dashboard: the full left sidebar `global` and the right side pane `aux_pane`;
- an inline Session Health card in chat;
- a CLI `statusLine` capsule for the `agy` CLI.

The plugin is a modified adaptation of `yuhuan-dev/antigravity-usage-monitor` and is licensed `GPL-3.0-only` (see `LICENSE`), unlike the rest of the repository.

- `plugin.json` is the Antigravity plugin manifest: `name: "session-lens"`, `displayName: "Session Lens"`, `version`, `license: "GPL-3.0-only"`, `logo`, and `suggestedPrompts`. Its `version` is read in three places:
  - at runtime by `mcp/server.mjs`, for the MCP `serverInfo.version`;
  - by the backend, through `backend/config.mjs:PLUGIN_MANIFEST_FILE`, for the cloud status card;
  - at build time by `mcp/build-mcp-app.mjs`, for `__PLUGIN_VERSION__`.

  Any shipped change raises the version and adds a `CHANGELOG.md` entry. `scripts/check-versions.mjs` checks it against the root `README.md` table.
- `mcp_config.json` declares one stdio MCP server, `session-lens`, launched as `node ${PLUGIN_ROOT}/mcp/main.mjs` with `SESSION_LENS_PLUGIN_DATA=${PLUGIN_DATA}`. `backend/config.mjs` supports `SESSION_LENS_*` env vars with fallback to legacy `USAGE_MONITOR_*` names, and uses `SESSION_LENS_PLUGIN_DATA` as a `DATA_DIR` candidate only when its value has no unexpanded `${`. It also checks it late, after `SESSION_LENS_DATA_DIR` / `USAGE_MONITOR_DATA_DIR`, `ANTIGRAVITY_EXECUTABLE_DATA_DIR`, existing `sidecar_data/session-lens/` folders, and the `antigravity` / `antigravity-cli` root folders. Whenever either root folder exists, `DATA_DIR` resolves to a `sidecar_data/session-lens/` folder (never `${PLUGIN_DATA}`), and on first run copies `settings.json` from any legacy `sidecar_data/usage-monitor/` folder without deleting the legacy directory. This keeps the CLI `statusLine` and MCP server pointing at the same `settings.json` and snapshot.
- `pricing-catalog.json` is the offline price catalog, sanitized and loaded at import time by `backend/pricing-catalog.mjs`:
  - `schemaVersion` 1, `catalogVersion` and `updatedAt`;
  - a `pricing` map of model keys to `{input, cache, output, short, family, phases?}`, in USD per 1M tokens;
  - a `placeholders` map of model-placeholder keys to `{modelId, label}`.
- `package.json` has no runtime dependencies. `@modelcontextprotocol/ext-apps` and `vite` are dev-only. Its scripts:
  - `test` runs `node --test 'tests/*.test.mjs'`.
  - `typecheck` runs `node scripts/check-syntax.mjs`.
  - `build`, `build:mcp` and `build:ui` all run `node mcp/build-mcp-app.mjs`, which writes `mcp/dist/dashboard.html` and `mcp/dist/health-card.html`.
- `tests/` holds the Node test suite and is not a contract directory. `assets/` holds the logo and screenshots. `mcp/dist/` holds build artifacts.

Data flow:
1. The MCP host starts `mcp/main.mjs`.
2. The MCP App HTML calls the app-only `session_lens_api` tool through `window.mcpBridge`.
3. `mcp/server.mjs` allows only the routes in `shared/api-protocol.mjs:BRIDGE_API_ROUTE_DEFS` and passes them to `backend/api-actions.mjs:dispatchBridgeApiRequest`.
4. The backend reads read-only SQLite databases, transcripts and the local Language Server. It writes its caches, settings and `cli-status-snapshot.json` under `DATA_DIR`.
5. The CLI `statusLine` command (`cli/statusline.mjs`) reads that snapshot plus local SQLite data and prints one line.

Verification: `pnpm --filter session-lens test`, `pnpm --filter session-lens typecheck`, `pnpm --filter session-lens build:ui` (when `ui/` or `mcp/` bundle inputs change), and `agy plugin validate --strict plugins/session-lens` when the `agy` CLI is installed.

## Subdirectories & Boundaries

- shared: [./shared/EGM.md](./shared/EGM.md) - Modules with no imports, used by the backend, CLI, MCP server and browser UI.
  - Bridge API route table (`BRIDGE_API_ROUTE_DEFS`).
  - Bounded-frame MCP transport codec: utf8 or gzip+base64, chunked transfers through `/api/_mcp/chunk`.
  - Settings schema v3 normalizers and one-time migrations (`v1 -> v2` `session_health`, `v2 -> v3` `tools` column).
  - Display tier thresholds and formatters.
- backend: [./backend/EGM.md](./backend/EGM.md) - Offline telemetry engine.
  - Resolves `DATA_DIR` and discovers the local Language Server, then calls its RPCs.
    - Discovered endpoints are always `127.0.0.1:<port>`, over plain HTTP or HTTPS. The `GetUserStatus` handshake tries `http` first, except for a daemon file's `httpsPort`.
    - An `ANTIGRAVITY_LS_ADDRESS` override is not checked to be loopback. Only `https:` loopback URLs go through `postLoopbackHttpsJson`; plain HTTP and non-loopback URLs go through global `fetch`.
  - Reads conversations from read-only `node:sqlite` databases, with RPC and transcript fallbacks.
  - Extracts per-step speed, TTFT, context, cost, and privacy-safe tool telemetry metrics (zero arguments or file paths stored in cache), and aggregates consumption, quotas, Session Health, and per-tool rankings.
  - Persists `trajectory_usage_cache.json`, `settings.json` and `cli-status-snapshot.json` atomically (temp file, then rename) under `DATA_DIR`.
  - Dispatches the bridge API routes.
  - Talks only to the local Language Server; SSH hosts are covered when the MCP server runs on the remote host.
- cli: [./cli/EGM.md](./cli/EGM.md) - `agy` CLI `statusLine` integration.
  - Installs or removes a managed `statusLine` command in the CLI `settings.json`, and never overwrites an unmanaged one.
  - Renders the ANSI capsule from stdin `StatusLineData`, local SQLite metrics and the backend snapshot.
- mcp: [./mcp/EGM.md](./mcp/EGM.md) - Stdio JSON-RPC MCP server (`main.mjs`, `server.mjs`).
  - Exposes the tools `session_lens_dashboard`, `session_lens_session_health` and the app-only `session_lens_api`.
  - Serves the resources `ui://session-lens/dashboard.html` and `ui://session-lens/health-card.html`.
  - Owns the browser bridge (`ui-bridge-entry.mjs`) and the Vite single-file build (`build-mcp-app.mjs`).
- scripts: [./scripts/EGM.md](./scripts/EGM.md) - `check-syntax.mjs`, the plugin `typecheck`. It runs a syntax-only `node --check` over every `.mjs` and `.js` file.
- ui: [./ui/EGM.md](./ui/EGM.md) - Browser source for the two MCP App surfaces, bundled by `mcp/build-mcp-app.mjs`.
  - `dashboard/` covers the Overview, Consumption, Steps and Settings views.
  - `health-card/` is the inline Session Health card.
