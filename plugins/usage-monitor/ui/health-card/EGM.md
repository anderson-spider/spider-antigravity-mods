# Session Health Card (inline MCP App)

## Overview

A small, standalone inline MCP App that shows the session health diagnosis in chat. It does not share code with `../dashboard/`. The Vite build bundles it into `mcp/dist/health-card.html` from the entry `mcp/health-card-entry.mjs`, which imports `styles.css` and then `main.js`.

The card runs on the external `@modelcontextprotocol/ext-apps` `App` API. It fetches data through the external `shared/mcp-transport.mjs` helpers (`MCP_CHUNK_PATH`, `getClientTransportCaps`, `resolveMcpApiToolResult`).

## Interface

- `[main.js:mountHealthCard]` Runs on import (after `DOMContentLoaded` if the document is still loading).
  - Mounts into `#health-card-root`.
  - Creates `new App({ name: 'Usage Monitor Health Card', version: APP_VERSION }, {})`.
  - Registers the `ontoolinput`, `ontoolresult` and `onhostcontextchanged` handlers.
  - Then calls `app.connect()`.
- `[main.js:handleRefresh]` The Refresh button calls `app.callServerTool({ name: 'usage_monitor_api', arguments: { path: '/api/session-health', method: 'GET', query: { conversationId }, transport } })`. Chunked responses are resolved by fetching `MCP_CHUNK_PATH`.
- `[main.js:handleAttachContext]` The "Attach diagnosis" button calls `app.updateModelContext({ content: [{ type: 'text', text }] })`.
- `[main.js:resolveCardLocale]` `resolveCardLocale(rawLocale) -> 'pt-BR' | 'en-US'`.
- `[main.js:formatFindingForLocale]` `formatFindingForLocale(finding, locale = 'en-US') -> string`.
- `[main.js:formatHealthContextAttachment]` `formatHealthContextAttachment(payload, locale = 'en-US') -> string`. Plain text that starts with `[Usage Monitor Session Health]`.
- `[main.js:APP_VERSION]` The `__PLUGIN_VERSION__` Vite define, or `'0.0.0-dev'`.

## Invariants

- `[main.js:app.ontoolinput]` All lifecycle handlers are assigned before `app.connect()`.
- `[main.js:canUpdateContext]` Attaching context is available only when `app.getHostCapabilities()?.updateModelContext` is truthy after connect. `[main.js:handleAttachContext]` returns early otherwise. The file never calls `sendMessage`.
- `[main.js:handleRefresh]` Has a re-entry guard (`refreshing`). `conversationId` is sent only when it is non-empty.
- `[main.js:resolveCardLocale]` Values starting with `pt` map to `pt-BR`. Other non-empty values map to `en-US`. An empty value falls back to `navigator.language`, then `en-US`.
- `[main.js:render]` Display rules:
  - Status is normalized to `degraded`, `warn` or `healthy`.
  - At most 5 findings are shown.
  - Cache tone: 80% or more is good, 50% or more is warn.
  - Context tone: 88% or more is danger, 70% or more is warn.
- `[main.js:formatHealthContextAttachment]` Labels are always English. Only the findings are localized, and findings are not capped.
- `[main.js:COPY]` `en-US`/`pt-BR` copy, frozen at the top level only. `[main.js:formatFindingForLocale]` An unknown locale uses the `en-US` copy. A finding code missing from the selected copy returns the raw code, with no per-key fallback to `en-US`. A known `topReason` param is translated through the `reasons` map.

## Side Effects

- `[main.js:handleRefresh]` Makes MCP tool calls (`usage_monitor_api`, GET `/api/session-health`, plus chunk fetches).
- `[main.js:handleAttachContext]` Writes to the host model context through `app.updateModelContext`.
- `[main.js:mountHealthCard]` `app.ontoolinput` stores a non-empty `arguments.conversationId` for later refreshes and shows the loading state while no payload exists. `app.ontoolresult` renders `result.structuredContent` and adopts its `conversation.cascadeId` as the refresh `conversationId`; an `isError` result shows its text content as the error.
- `[main.js:applyHostContext]` Calls `applyDocumentTheme`, `applyHostStyleVariables` and `applyHostFonts`. Sets `data-theme` and `style.colorScheme` on `document.documentElement`.
- `[main.js:mountHealthCard]` Adds a `DOMContentLoaded` listener while the document is loading. A connect failure sets the error message shown on the card.
- `[main.js:render]` Clears and rebuilds the root element's DOM on every render. Per-mount state (`currentPayload`, `currentLocale`, `refreshing`, and so on) lives in the closure.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs`
- Bundle: `pnpm --filter usage-monitor build:ui` (writes `mcp/dist/health-card.html`)
