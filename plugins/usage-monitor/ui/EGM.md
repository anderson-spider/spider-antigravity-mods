# Usage Monitor UI

## Overview

Browser-side source for the plugin's two MCP App surfaces. This folder has no build config of its own: no `package.json`, `vite.config` or `index.html`. The plugin-level script `mcp/build-mcp-app.mjs` (run with `pnpm --filter usage-monitor build:ui`) builds each surface with Vite into a single self-contained HTML file in `mcp/dist/`. The build injects `__PLUGIN_VERSION__` from `plugin.json` and keeps each file under the 10 MiB host limit. The entries are `mcp/dashboard-entry.mjs` and `mcp/health-card-entry.mjs`.

`scripts/check-syntax.mjs`, run by `pnpm --filter usage-monitor typecheck`, syntax-checks every `.js` file here with `node --check`. Both surfaces import external plugin-level modules from `shared/`. The dashboard uses `settings-normalization.mjs`, `telemetry-display-rules.mjs` and `api-protocol.mjs`. The health card uses `mcp-transport.mjs`.

## Subdirectories & Boundaries

- dashboard: [./dashboard/EGM.md](./dashboard/EGM.md). Full dashboard (`#app-root`, `mcp/dist/dashboard.html`) with Overview, Consumption, Steps and Settings views. It reads the initial conversation id from `window.mcpBridge?.conversationId` or `window.sidecar?.conversationId`. It talks to the sidecar API only through a bridge (`window.mcpBridge`, then `window.sidecar`) or plain `fetch`, using `/api/telemetry`, `/api/settings`, `/api/settings/reset` and `/api/cache/rebuild`.
- health-card: [./health-card/EGM.md](./health-card/EGM.md). Inline session health card (`#health-card-root`, `mcp/dist/health-card.html`). It uses the external `@modelcontextprotocol/ext-apps` `App`. It calls the `usage_monitor_api` tool for `/api/session-health`, and may attach a diagnosis with `updateModelContext`.
