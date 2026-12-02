# Usage Monitor Dashboard (MCP App)

## Overview

The full dashboard is a browser ES module app with no framework. The plugin's Vite build (`mcp/build-mcp-app.mjs`, outside this package) bundles it into `mcp/dist/dashboard.html`.

The bundle entry is `mcp/dashboard-entry.mjs`. It imports `styles/index.css` and the MCP bridge (`mcp/ui-bridge-entry.mjs`), then imports `main.js`. `main.js` mounts `App.js` into `#app-root`, wires host locale, surface and theme signals, and starts the telemetry poll loop.

The `styles/` folder holds only CSS: design tokens, controls, and per-view sheets. It has no contract.

## Interface

- `[main.js:bootstrapApp]` Module-private and `async`. `bootstrapApp(mountTarget = document.getElementById('app-root')) -> Promise<{ appInstance, stopPolling } | null>`. Bootstrap steps, in order:
  1. Set the host locale hint.
  2. Subscribe to locale changes.
  3. Call `setSurface(getSurface())` and subscribe to surface changes.
  4. Mount `App()`.
  5. Sync the document appearance.
  6. Start the theme observers.
  7. Call `startAsyncTelemetryLoop(2000)`.
- `[main.js:init]` Runs on import. Waits for `DOMContentLoaded` if the document is still loading.
- `[App.js:App]` `defineComponent`. Renders `main.app-shell`, made of a top deck (`TopSessionHeader`, `TopLongPillNav`) and a viewport with the 4 view panes. Refs: `{ sessionHeader, topPillNav, overviewView, consumptionView, stepsView, settingsView }` (the child instances).
- `[App.js:viewMap]` Maps `overview`, `consumption`, `steps` and `settings` to `LiveOverviewView`, `ConsumptionView`, `StepsDetailView` and `SettingsView`.
- `[App.js:VALID_NAV_TABS]` `window.mcpBridge.onToolNavigation(nav)` accepts `nav.tab` (one of the 4 view keys) and an optional `nav.conversationId`.
- Host bridge expected on `window.mcpBridge`, with every method optional: `getHostContext`, `onHostLocaleChange`, `getSurface`, `onSurfaceChange`, `onToolNavigation`, `fetch`, `conversationId`. It is provided by `mcp/ui-bridge-entry.mjs`.
- Child packages:
  - components: [./components/EGM.md](./components/EGM.md). Charts, layout, settings controls, UI primitives and widgets.
  - core: [./core/EGM.md](./core/EGM.md). Component model, reactive store, DOM patching, sidecar HTTP client, appearance and formatters.
  - i18n: [./i18n/EGM.md](./i18n/EGM.md). `en-US`/`pt-BR` dictionaries, `t()` and `i18nStore`.
  - icons: [./icons/EGM.md](./icons/EGM.md). Inline SVG icon registry.
  - registries: [./registries/EGM.md](./registries/EGM.md). Metric, step-column and overview-widget registries.
  - store: [./store/EGM.md](./store/EGM.md). `telemetryStore` (all sidecar I/O) and `uiStore` (navigation and surface).
  - views: [./views/EGM.md](./views/EGM.md). The Overview, Consumption, Steps and Settings panes.

## Invariants

- `[main.js:bootstrapApp]` Resolves to `null` when `#app-root` is missing. The surface is set before `App()` is built, so the first tab list already matches the host surface. Each `window.mcpBridge` method is used only when it is a function.
- `[main.js:init]` There is no guard against a double bootstrap, and the returned `stopPolling` is discarded.
- `[App.js:onUpdateModelValue]` Selecting `consumption` is ignored on the `aux_pane` surface.
- `[App.js:VALID_NAV_TABS]` Tool navigation accepts only the 4 view keys and sends `consumption` to `overview` on `aux_pane`. A `conversationId` must be a non-blank string.
- `[App.js:unsubUi]` Exactly one view pane is visible: every pane except `activeView` gets the `hidden` attribute.
- `[App.js:syncStepsBadge]` The Steps tab badge shows the step count of the scoped conversation. It uses `selectedAgentScope` only while on `steps`, and `'all'` elsewhere.

## Side Effects

- `[main.js:syncDocAppearance]` On every settings change, calls `setI18nLanguage(settings.language)` and `applyAppearanceToRoot(document.documentElement, settings)`.
- `[main.js:hostThemeObserver]` A `MutationObserver` watches the `class`, `style`, `data-theme` and `data-vscode-theme-kind` attributes on `documentElement` and `body`, plus changes inside `document.head`. `[main.js:colorSchemeMql]` adds a `prefers-color-scheme` change listener.
- `[main.js:stopPolling]` Starts the 2 s telemetry loop, which makes network calls through `telemetryStore`. The returned `stopPolling` removes the host-locale and surface subscriptions, the `MutationObserver`, the media-query listener and the appearance subscription, then stops the loop. It never calls `appInstance.destroy()`, so the App's `uiStore`, `telemetryStore` and `i18nStore` subscriptions and its `onToolNavigation` handler stay active.
- `[App.js:unsubToolNav]` Tool navigation writes `uiStore.setState({ activeView })` and calls `selectConversation(conversationId)` without awaiting it. `[App.js:onUpdateModelValue]` writes `activeView`.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/surface-scope.test.mjs tests/modern-ui.test.mjs`
- Bundle: `pnpm --filter usage-monitor build:ui` (writes `mcp/dist/dashboard.html`)
