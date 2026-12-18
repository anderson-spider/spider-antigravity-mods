# Changelog

## 3.1.0 - 2026-12-18

### Added

- **Gemini Helium Pricing & Identity (`pricing-catalog.json`, `backend/model-pricing.mjs`):**
  - Added `gemini-4-helium*` (`xhigh`, `high`, `medium`, `low`, `minimal`, `tiered`, base) and `gemini-helium*` entries (`$1.50` input / `$0.075` implicit cache / `$7.50` output per 1M tokens) and mapped `MODEL_PLACEHOLDER_M559` to `Gemini 4 Helium (XHigh)`.
  - Added `helium` to `inferFamilyFromProviderOrKey` and `formatGenericModelSlug`, plus `minimal` tier label support.
- **Full-Name Model Display Mode (`modelDisplayMode: 'label'`):**
  - Added `label` (`Full Name` / `Nome completo`) to **Settings > Other > Model Name Format** (keeping `short` as the default), updating `resolveModelDisplayInfo`, `mergeModelsByDisplayName`, `Steps`, `SettingsOtherTab`, `en-US`/`pt-BR` i18n, inline `health-card`, and the MCP `session_lens_session_health` summary.
  - Widened `.step-model-cell` to `236px` in `label` mode (`is-model-label-mode`) so full names stay readable without truncating thinking tiers.
  - Kept `showUpstreamModel` derived strictly as `modelDisplayMode === 'upstream' || modelDisplayMode === 'upstream_compact'`.

### Fixed

- **Missing Neon/Hydrogen Placeholders & Tier Precedence (`pricing-catalog.json`, `backend/model-pricing.mjs`):**
  - Backfilled `MODEL_PLACEHOLDER_M530`–`M533` and `gemini-4-hydrogen-tiered-{high,xhigh}` so steps arriving with empty `modelDisplayName` and `responseModel` resolve pricing and labels instead of returning `null`.
  - Resolved tiered display names before falling back to un-tiered `responseModel` slugs so future placeholders preserve thinking-level suffixes (e.g., `helium-4-high` instead of bare `helium-4`).

## 3.0.1 - 2026-12-07

### Changed

- **Redesigned Plugin Icon (`assets/logo.svg`):** Replaced the dark-slate gauge/ECG icon with a vibrant indigo-to-magenta squircle (`#4338CA` → `#7C3AED` → `#DB2777`) featuring a bold white optical lens and three telemetry bars for sharper readability at `16px–24px` sidebar scales.

## 3.0.0 - 2026-12-07

### Breaking Changes / Rebranding

- **Renamed Plugin to Session Lens (`plugins/session-lens`):**
  - Renamed plugin manifest (`name: "session-lens"`, `displayName: "Session Lens"`), MCP server (`session-lens`), MCP tools (`session_lens_dashboard`, `session_lens_session_health`, `session_lens_api`), MCP resources (`ui://session-lens/dashboard.html`, `ui://session-lens/health-card.html`), and Antigravity entrypoints (`Session Lens`), with an updated lens/telemetry SVG icon (`assets/logo.svg`).
  - Added `SESSION_LENS_*` environment variables (`SESSION_LENS_DATA_DIR`, `SESSION_LENS_APP_DATA_DIR`, `SESSION_LENS_PLUGIN_DATA`, `SESSION_LENS_RUNTIME_MODE`, `SESSION_LENS_ALLOW_TEST_CLI_SETTINGS`) with automatic fallback to `USAGE_MONITOR_*`.
  - Moved the default persistent `DATA_DIR` to `sidecar_data/session-lens/panel/data`, automatically copying `settings.json` from legacy `sidecar_data/usage-monitor/` on first run without deleting the old directory.
  - Preserved automatic migration of managed CLI `statusLine` entries in `~/.gemini/antigravity-cli/settings.json` to `plugins/session-lens/cli/statusline.mjs`.
  - Preserved `GPL-3.0-only` licensing and upstream credits to `yuhuan-dev/antigravity-usage-monitor` and `INK-Q/agy-fast` (MIT).

### Added

- **Per-Step & Historical Tool Telemetry (`backend/trajectory-metrics.mjs`, `backend/cli-sqlite-reader.mjs`, `backend/local-scanner.mjs`, `backend/usage-aggregator.mjs`, `backend/telemetry-builder.mjs`, `backend/api-actions.mjs`):**
  - Extracts normalized built-in and resolved MCP tool names (e.g., `mcp:gitlab/gitlab_mr`, deduplicating doubled host server namespaces like `gitlab_gitlab` -> `gitlab`), individual execution duration, and execution status (`ok` / `error` / `canceled`) per model step while storing zero arguments or file paths in the trajectory cache.
  - Bumped `CACHE_SCHEMA_VERSION` to `v11-tool-telemetry` so local trajectories re-extract tool records automatically.
- **Steps Table `tools` Column & Multi-Select Tool Filter (`shared/settings-normalization.mjs`, `ui/dashboard/registries/stepColumnRegistry.js`, `ui/dashboard/components/widgets/StepTableWidget.js`, `ui/dashboard/views/StepsDetailView.js`):**
  - Added a default-visible `tools` column immediately after `model` (with a one-time `settingsSchemaVersion: 3` migration for existing user configs), showing compact grouped summaries (`read_file ×3, edit_file +1`, `—` when none, and error/canceled badges) with detailed per-call hover tooltips (count, individual durations, and status).
  - Added a multi-select tool filter in the Steps header alongside agent and model filters.
- **Session & Historical Tool Rankings (`ui/dashboard/views/StepsDetailView.js`, `ui/dashboard/views/ConsumptionView.js`, `ui/dashboard/store/telemetryStore.js`, `ui/dashboard/i18n/*`):**
  - Added a **By Tool** / **Resumo por Tool** card in **Steps > Analytics** showing calls, share %, total/average duration, error/canceled counts, **Calls | Time** sorting, and click-to-filter integration with the Steps table.
  - Added a **Top Tools** / **Principais Tools** card in the **Usage** tab across all ranges (`cycle`, `today`, `24h`, `7d`, `14d`, `30d`, `all`, `custom`) with **Calls | Time** sorting.
  - Added full `en-US` and `pt-BR` localization for all new UI labels, tooltips, and rankings.

## 2.2.9 - 2026-12-04

### Changed

- **Split `prefix_or_replica_miss` into `prefix_invalidation` and `replica_miss` (`backend/session-health.mjs`, `mcp/server.mjs`, `ui/dashboard/*`, `ui/health-card/main.js`):**
  - Isolated 0%-cache fallback misses (normal ~1% backend replica routing / KV eviction) now classify as `replica_miss` and render with a neutral blue `is-info` badge (`Replica` / `Réplica`).
  - Partial mid-prompt cache breaks (`cacheReadTokens > 0` with `< 50%` hit and `< 75%` retained) and consecutive unattributed fallback misses (`2+` in a row, retroactively promoting the first miss in the streak) classify as `prefix_invalidation` and keep the red `is-danger` badge (`Prefix` / `Prefixo`).
  - `mergeAgentSessionHealths()` preserves backward compatibility by mapping legacy `prefixOrReplicaMiss` payloads into `replicaMiss`.

### Fixed

- **Silent `Warn` Status on Isolated Replica Misses (`backend/session-health.mjs`, `ui/dashboard/i18n/*`, `ui/health-card/main.js`):** Long sessions with two isolated 0%-cache replica misses are no longer downgraded to `warn` with an empty findings list. `warn` now triggers on `prefixInvalidation >= 2` (with a `prefix_invalidation` finding) or when isolated replica misses are genuinely elevated (`>= 3` and `>= 5%` across `>= 10` eligible transitions, with an `elevated_replica_misses` finding).

## 2.2.8 - 2026-12-02

### Fixed

- **Compare Legend Kept the Old Model Names (`ui/dashboard/components/charts/SessionStepCharts.js`):** In the Steps view fit chart, with two or more models selected, changing the model display mode (short name, upstream ID) updated the hover tooltip but left the legend with the previous names until the data, the metric, or the window width changed. The legend now follows the setting at once.

## 2.2.7 - 2026-12-02

### Fixed

- **Missing Quota Window Shown as "0% left" (`shared/telemetry-display-rules.mjs`, `ui/dashboard/registries/metricRegistry.js`):** When a pool had live data for only one window, the backend sent `null` for the other, and the automatic quota slot read that `null` as 0%. The capsule bar, the CLI `statusLine` `quota_auto` slot, and the Overview "tightest quota" cell then showed "0% left" in the danger tone. A missing window is now ignored, so the slot shows the window that has data, falls back to the weekly quota and then to the other pools, and stays empty when nothing has a value. A real 0% is still shown.
- **Unpriced Steps Plotted as $0 (`ui/dashboard/components/charts/SessionStepCharts.js`):** In the Steps view cost charts, a step whose model has no price (`costUsd: null`) was drawn as a `$0` point and counted as a fit sample, while the step table showed it as pending. Such steps are now excluded from the cost line and from the cost fit.

### Removed

- **Leftover Cloud-sync Label (`ui/dashboard/views/settings/SettingsGeneralTab.js`):** Dropped the unreachable `remote` pricing-source branch and its `settings.gen.srcRemote` string; the backend only reports `builtin` or `local`. Also removed an unused import and an unused variable, and corrected stale counts and algorithm names in code comments.

## 2.2.6 - 2026-12-02

### Fixed

- **Shared Data Directory on CLI-only Hosts (`backend/config.mjs`):** On a fresh host with `~/.gemini/antigravity-cli` but no `~/.gemini/antigravity`, the MCP server resolved `DATA_DIR` to `${PLUGIN_DATA}` while the CLI `statusLine`, which never receives `${PLUGIN_DATA}`, resolved it to `antigravity-cli/sidecar_data/usage-monitor/panel/data`. The statusLine then never saw the settings or status snapshot the MCP server wrote. The `antigravity-cli` root now takes precedence over `${PLUGIN_DATA}`, so both processes share the CLI panel folder; `${PLUGIN_DATA}` is used only when neither Antigravity root exists.
- **License Identifier (`plugin.json`):** The manifest declared the deprecated SPDX identifier `GPL-3.0`; it now declares `GPL-3.0-only`, matching `LICENSE`, the README, the Settings "About" text, and the catalog site.

### Removed

- **Unused Trajectory Store Members (`backend/trajectory-store.mjs`):** Dropped `dispose`, `cacheFilePath`, and `cacheState`, which only the removed remote endpoint registry used, and the stale "local and remote endpoints" file comment. Stores are still registered so a process exit flushes pending cache saves.

## 2.2.5 - 2026-12-02

### Fixed

- **No Stale Version Fallbacks (`backend/pricing-catalog.mjs`, `ui/dashboard/views/settings/SettingsGeneralTab.js`):** `readInstalledPluginVersion` fell back to a hardcoded `1.4.4` and the Settings "Installed version" cell to `1.2.1` when no version was available, so a broken install could report an old release as current. The backend now returns the `0.0.0` sentinel (as the MCP server already does), and the Settings cell shows `—` when the version is unknown.

### Removed

- **Unreachable `getValue` (`ui/dashboard/components/ui/SegmentedControl.js`, `ui/dashboard/components/ui/TopLongPillNav.js`):** Both components returned a top-level `getValue` from `setup`, but `defineComponent` only exposes `refs`, `methods` and its own helpers, so it could never be called. Nothing used it.

## 2.2.4 - 2026-12-02

### Removed

- **Unused LS Model Catalog (`backend/ls-rpc.mjs`):** Removed `getContextModelCatalog()` and its 30 s `GetAvailableModels` cache, which no module called.
- **Ignored `onRestart` Option (`mcp/main.mjs`):** `main.mjs` no longer passes an `{ onRestart }` argument to `dispatchBridgeApiRequest`, which never read it.
- **Endpoint Switch Reset (`ui/dashboard/store/telemetryStore.js`):** Removed the uncalled `resetTelemetryForEndpointSwitch()` and the `endpointSwitchEpoch` checks it fed, left over from the removed remote endpoint support. Request sequence numbers still discard stale responses.

## 2.2.3 - 2026-12-02

### Fixed

- **Atomic Settings & Snapshot Writes (`backend/atomic-file.mjs`, `backend/config.mjs`):** `saveJson` now writes `settings.json` and `cli-status-snapshot.json` to a unique `<file>.<uuid>.tmp` sibling and renames it over the target, matching the trajectory cache writer. The CLI `statusLine` reads both files while the MCP server rewrites them, and a crash or concurrent read of a half-written file previously made `loadJson` fall back to default settings.

### Removed

- **Unreachable Remote/SSH Endpoint Registry (`backend/endpoint-registry.mjs`, `backend/ls-rpc.mjs`, `backend/ls-discovery.mjs`):** Removed the `remote:` endpoint registry, its per-endpoint caches (`DATA_DIR/remote_caches/`), the Tier-1/Tier-2 remote Language Server transport, and `getLocalHubPorts`. Every caller (`registerRemoteEndpoint`, `setRemoteWindowRpcInvoker`) depended on a CDP `window-bridge.mjs` that was never part of this plugin, so any `remote:` `endpointId` could only return `503`. SSH hosts keep working through the local path, which discovers `ls_*.json` daemon files when the MCP server runs on the remote host.
- **Endpoint Plumbing:** Dropped the `endpoint` parameter from the scanner, telemetry builder, and usage aggregator, the `endpointId` request field from `/api/telemetry`, `/api/session-health`, and `/api/cache/rebuild`, the `endpoint` field from telemetry payloads, and the never-shown `SSH` badge from the dashboard header. `/api/cache/rebuild` now always clears every runtime memo.

### Documentation

- **Data Directory Resolution (`backend/config.mjs`, `README.md`):** Documented why the `sidecar_data` data directory still takes precedence over `${PLUGIN_DATA}`: the CLI `statusLine` is launched by `agy` outside `mcp_config.json`, never receives `${PLUGIN_DATA}`, and must find the same `settings.json` and status snapshot the MCP server writes. Corrected the README claim that fresh installations fall back to `${PLUGIN_DATA}`.

## 2.2.2 - 2026-12-01

### Fixed

- **Restore Conversation Selector in Side Pane (`TopSessionHeader.js`, `controls.css`):** Keep the `.custom-select` conversation switcher visible on the `aux_pane` surface instead of replacing it with a non-interactive title. Because the Antigravity host does not expose the open conversation ID to `aux_pane` MCP Apps, auto-following the latest modified session can jump between parallel conversations; keeping the selector lets users pin a specific conversation while keeping the side pane focused (no `Usage` tab or cross-session `Live Activity` widget).

## 2.2.1 - 2026-12-01

### Fixed

- **Wide-Viewport Grid Row Spacing & Alignment (`views-overview.css`, `views-consumption.css`, `views-settings.css`):** Added `align-content: start` to `.overview-modules-host` and `.cons-panels-layout` so stretching to full `CustomScrollbar` height no longer introduces tall vertical voids between grid rows, changed side-by-side rows (`Context Window` + `Available Quotas` and `Top Models` + `Client Sources`) to equal-height `align-items: stretch`, added a vertical column divider inside `Session Health` at wide widths, and removed fixed `max-inline-size` centering caps so cards align edge-to-edge with the header and tab bar.
- **Wide-Deck Navigation Tabs (`base.css`, `controls.css`, `TopLongPillNav.js`):** Left-clustered the wide-viewport tab strip (`148px` columns under `@container deck (min-width: 680px)`) to match `gitlab`, removed parentheses from the Steps count badge (`169`), and added inset focus-visible geometry.

### Changed

- **Refreshed Storefront Screenshots (`plugins/usage-monitor/assets/screenshots/`):** Captured updated 2x dark-theme PNG previews directly from the `2.2.1` MCP App bundles.

## 2.2.0 - 2026-12-01

### Changed

- **Suite-Aligned Visual & Layout Redesign (`ui/dashboard/`, `ui/health-card/`, `mcp/build-mcp-app.mjs`):** Evolved the dashboard and inline health card to match the native `spider-antigravity-mods` console identity used by `gitlab` and `claude-agent` while preserving GPL-3.0 upstream attribution, dual-surface scoping (`global` vs `aux_pane`), theme accents, and font scaling:
  - Added `<meta name="color-scheme" content="light dark">` to generated MCP App HTML shells and aligned HostContext surface/border/text/semantic fallback tokens (`#ffffff`/`#f6f7f9`/`#2563eb` light, `#111215`/`#181a1f`/`#60a5fa` dark).
  - Replaced the narrow centered frame and capsule pill bar with a full-bleed edge-to-edge workspace shell, a 40px `.session-header`, and a full-bleed 38px underline tab bar with `Home`/`End` keyboard navigation.
  - Added container-query responsive 2-column grids on wide viewports for **Overview** (`Context Window` + `Available Quotas` side by side, plus 2-column `Session Health` body), **Usage** (`Top Models` + `Client Sources` side by side), and keyboard-scrollable **Steps** tables alongside hairline-bordered card header bands and `prefers-reduced-motion` gating.
  - Aligned `ui/health-card/styles.css` with suite HostContext tokens, container-query KPI wrapping (`container-name: healthcard`), and thin scrollbar styling.
- **Upstream Credits & GPL-3.0 Attribution (`LICENSE`, `README.md`, `ui/dashboard/views/settings/SettingsOtherTab.js`):** Add explicit upstream attribution and modification notices for `yuhuan-dev/antigravity-usage-monitor` (`GPL-3.0-only`, per GPL-3.0 Section 5) alongside `INK-Q/agy-fast` across the plugin `LICENSE`, plugin/root `README.md`, the **Settings > Other** tab (**About & Credits**), and the GitHub Pages catalog site.

## 2.1.1 - 2026-12-01

### Fixed

- **Ignore 0-Byte `.db-wal` Timestamps (`backend/sqlite-client.mjs`, `backend/local-scanner.mjs`):** Opening idle WAL-mode SQLite conversation databases in read-only mode can create an empty `0`-byte `.db-wal` file with a fresh `mtime`; ignoring empty `.db-wal` timestamps prevents dormant conversations with no steps from jumping to the top of the recents list and hijacking `activeConversation`.
- **Auto-Follow Activity Guard (`backend/local-scanner.mjs`, `backend/telemetry-builder.mjs`):** When following the latest conversation automatically (such as in the `aux_pane` side pane), skip idle `0`-step stubs whenever a populated or running conversation exists, while still honoring explicit `conversationId` selections.
- **Malformed Payload Guard (`ui/dashboard/store/telemetryStore.js`):** Reject empty or malformed `/api/telemetry` payloads before updating store state so transient transport glitches cannot blank out active dashboard telemetry.

## 2.1.0 - 2026-12-01

### Changed

- **Current-Session-Scoped `aux_pane` (`mcp/ui-bridge-entry.mjs`, `ui/dashboard/`):** Scope the right side pane (`aux_pane`) exclusively to the current session while keeping the full multi-session dashboard in the left sidebar (`global`).
  - Propagate host surface updates reactively via `window.mcpBridge.onSurfaceChange` and `uiStore.setSurface()`.
  - Replace the multi-conversation dropdown in `.session-header` with a fixed `.session-current-title` label on `aux_pane`.
  - Hide the cross-session **Usage** (`consumption`) tab and **Live Activity** (`live_tasks`) overview widget on `aux_pane`, redirect any `consumption` tab navigation on `aux_pane` to `overview`, and skip `scope=consumption-presets` background prefetches on `aux_pane`.

## 2.0.3 - 2026-12-01

### Changed

- **Quota Polling Hygiene (`backend/ls-rpc.mjs`, `backend/config.mjs`):** Forward the caller's `forceRefresh` flag to `RetrieveUserQuotaSummary` (`{ forceRefresh: Boolean(forceRefresh) }`) instead of hardcoding `true` on every background poll, and increase `QUOTA_CACHE_TTL_MS` from `10s` to `60s` so only explicit user refreshes bypass Language Server quota caching.
- **Dead i18n Cleanup (`ui/dashboard/i18n/en-US.js`, `ui/dashboard/i18n/pt-BR.js`, `mcp/dist/`):** Remove 47 unused legacy `settings.account.*` and `settings.subTab.account` OAuth/account-switcher i18n strings and rebuild the self-contained MCP App HTML bundles.

## 2.0.2 - 2026-11-30

### Changed

- **Single-Source Plugin Version (`mcp/server.mjs`, `mcp/build-mcp-app.mjs`, `mcp/ui-bridge-entry.mjs`, `ui/health-card/main.js`):** Read the MCP server and MCP App client versions dynamically from `plugin.json` (`SERVER_VERSION` via `node:fs` and `__PLUGIN_VERSION__` injected by Vite with safe Node fallback) instead of duplicating hardcoded version strings, and add a `build:ui` script in `package.json`.

### Fixed

- **Startup HTML Bundle Cache (`mcp/main.mjs`):** Eagerly read and cache `mcp/dist/dashboard.html` and `mcp/dist/health-card.html` at MCP server startup (falling back to disk only if the initial startup read failed) so an active MCP process continues serving the UI bundle matching its backend version if `${PLUGIN_ROOT}` is overwritten during an in-place plugin update.

## 2.0.1 - 2026-11-29

### Fixed

- **Bounded Stdio MCP Transport (`mcp/server.mjs`, `shared/mcp-transport.mjs`, `mcp/ui-bridge-entry.mjs`):** Prevent oversized `/api/telemetry` responses (such as sessions with hundreds of subagents and 10k+ steps generating >10 MiB JSON) from exceeding Antigravity's stdio JSON-RPC maximum line length and crashing the `usage-monitor` MCP server connection.
- Keep normal payloads inline (`<= 512 KiB` per frame) with zero overhead, transparently compress oversized payloads with `gzip+base64` (built-in `node:zlib` + Web `DecompressionStream`), and automatically split any remaining multi-frame payloads over internal `GET /api/_mcp/chunk` transfers with bounded LRU/TTL cleanup, UTF-8 surrogate-pair-safe fallback chunking, and `AbortSignal` support.

## 2.0.0 - 2026-11-25

### Breaking Changes

- Migrated to a pure MCP App architecture serving three native surfaces (`global` left sidebar, `aux_pane` right side pane, and an inline chat Session Health card) alongside the Antigravity CLI `statusLine`.
- Removed the legacy Sidecar runtime (`sidecars/panel/sidecar.json`) and standalone local HTTP server.
- Removed vestigial CDP/overlay settings and UI (`Per-Model Context Windows` and `/api/context-window`, `Plugin Update Mode`, `hover` tab, and `windowMountMode`); legacy v1 settings keys are silently ignored on load.
- Reorganized plugin source into top-level `backend/`, `shared/`, `ui/`, `cli/`, `mcp/`, and `tests/` directories and replaced the custom `build-bundle.mjs` script with Vite (`mcp/build-mcp-app.mjs`) building self-contained, CSP-safe HTML bundles (`mcp/dist/dashboard.html` and `mcp/dist/health-card.html`).

### Added

- **Session Health Diagnostics (`backend/session-health.mjs`):** Added pure offline diagnostics covering Prompt Cache Miss Attribution (`plan_mode_switch`, `model_switch`, `error_retry`, `idle_or_wait_gap`, `active_slow_gap`, `async_wakeup_fast`, `prefix_or_replica_miss`, plus `compaction` and `context_dilution` tracking), sustained cache collapse detection (consecutive miss streaks ≥ 3), active LLM vs. tool execution timing with Effective TPS, active >60s inter-step gap tracking, and context hygiene (≥150k prompt pressure, high-context multimodal turns at ≥150k / ≥180k, and tool-batching ratio).
- **Dashboard & Inline Health Surfaces:** Added `SessionHealthWidget` in the Overview tab, per-step cache-miss cause badges and >60s active gap tooltips in **By Step**, the inline chat MCP App card (`usage_monitor_session_health` with live Refresh and capability-gated `updateModelContext` diagnosis attachment), and a minimal CLI `statusLine` collapse alert (`⚠ cache ×N` when active streak ≥ 3).
- **Settings Migration & MCP HostContext:** Added `settingsSchemaVersion: 2` one-time migration inserting `session_health` into existing `overviewModules` (preserving subsequent user removals), transparent startup auto-migration of legacy CLI `statusLine` paths to `cli/statusline.mjs`, and full `@modelcontextprotocol/ext-apps` `HostContext` support (theme, host style variables, fonts, locale sync, and agent-driven `{ conversationId?, tab? }` navigation).

### Attribution

- Prompt cache-miss attribution and active-time heuristics adapted from [`INK-Q/agy-fast`](https://github.com/INK-Q/agy-fast) (`src/benchmark-core.ts`, MIT License).

## 1.2.1 - 2026-11-25

- Discover persistent/SSH Language Server daemon files (`ls_*.json`) in addition to desktop `hub_*.json` files in `ls-discovery.mjs`, fixing unavailable 5-hour and weekly quota limits in the left-sidebar MCP App on remote SSH hosts.
- Route loopback HTTPS probes and local `callLsRpc` calls through `postLoopbackHttpsJson` (`rejectUnauthorized: false` restricted to strict loopback addresses) so HTTPS-only Language Servers connect reliably.
- Fix a Mandarin title leak (`每周限额 (Gemini)`) in `QuotaPoolsWidget` when official quotas are unavailable or in custom local weekly mode by using localized `quota.weeklyPool` / `quota.weeklyCustomLocal` labels.
- Fix `usage_monitor_dashboard` plain-text summary pool naming (`poolLabel`/`poolKey`) and include weekly quota percentages.

## 1.2.0 - 2026-11-25

- Add a full-page **Left Sidebar** view (`Plugins > Usage Monitor`) via a zero-runtime-dependency MCP App (`mcp_config.json`, `mcp/server.mjs`, `mcp/main.mjs`, and self-contained `ui://usage-monitor/dashboard.html`) declaring the `com.google.antigravity/ui` `global` entrypoint.
- Keep the existing Auxiliary Side Pane Sidecar (`sidecars/panel/sidecar.json`) intact for automatic active-conversation tracking (`window.sidecar.conversationId`) and CLI `statusLine` sync, sharing the same backend dispatcher and `settings.json` / trajectory cache directory with zero duplicate entries in the right-hand side pane.
- Bridge Antigravity MCP App host theme tokens (`--color-background-*`, `--color-text-*`, `--color-border-*`, live light/dark switching), add full-page centered layout rules for `data-mcp-app="true"`, and guard `window.location.reload()` inside isolated MCP App iframes.

## 1.1.1 - 2026-11-25

- Prune vestigial cloud-sync, auto-updater, and CDP host-injection seams (`context-windows.mjs`, `pricing-catalog.mjs`, `telemetryStore.js`, and settings/header UI).
- Consolidate settings defaults, normalization, and legacy-field patch merging into `shared/settings-normalization.mjs`, removing `backend/settings-schema.mjs`, 41 `config.mjs` re-exports, and 26 `CLIENT_*` aliases.
- Unify local and remote trajectory cache hydration, 30s throttled persistence, exit flush, and quota cache primitives into `backend/trajectory-store.mjs`.
- Replace scattered `'test.invalid'` checks with an explicit `backend/runtime-env.mjs` seam and extract the sidecar Worker supervisor into `backend/sidecar-host.mjs` with dedicated unit tests.
- Unify standalone CLI argument parsing (`backend/standalone-cli-args.mjs`), static panel asset serving (`backend/http-helpers.mjs`), and host runtime boot wiring.

## 1.1.0 - 2026-11-24

- Remove Mandarin (`zh-CN`) language support and replace it with Brazilian Portuguese (`pt-BR`) alongside English (`en-US`), with `auto` defaulting to `en-US` and detecting `pt*` host locales.
- Localize the CLI `statusLine`, `TrendAreaChart` tooltips, `CustomDateTimePicker`, `ConsumptionView` range badge, `metricRegistry`, `CustomSelect`, `SegmentedControl`, `TopLongPillNav`, `CustomNumberInput`, `index.html`, and standalone token login page across `en-US` / `pt-BR`.
- Remove CNY (`≈ ¥`) secondary cost conversion from `ConsumptionView`.

## 1.0.0 - 2026-11-24

- Initial integration of `usage-monitor` into `spider-antigravity-mods` (`plugins/usage-monitor/`).
- Replace plugin icon with an original dark-slate telemetry gauge and pace-marker SVG (`assets/logo.svg`).
- Add **Quota Pace & Expected Usage** tracking (`computeQuotaPace`, `formatQuotaPaceSummary`, expected-pace bar tick marker, directional status pills, burn-rate tooltips, and `showQuotaPace` setting under **Settings > Structure > Overview**).
- Operate strictly offline with zero external network sync, no auto-updater, no OAuth/account switcher, and no CDP window injection.
- Add monorepo workspace scripts (`build`, `test`, `typecheck`, `standalone`) and deterministic locale-independent unit/widget tests.
