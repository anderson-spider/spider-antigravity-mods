# session-lens/shared

## Overview

Environment-neutral modules shared by the Node backend (`../backend`), the CLI
status line (`../cli`), the MCP stdio server (`../mcp`), the browser
dashboard (`../ui/dashboard`), and the Session Health card (`../ui/health-card`,
which imports `mcp-transport.mjs`). Both browser apps are bundled into
`../mcp/dist/*.html`. They define
the bridge API route table, the bounded-frame MCP transport codec, the
settings schema and its normalizers, and the display thresholds and formatters
the dashboard and the CLI both use. None of the four files has an import
statement. Each file uses only Web-standard globals, and checks for each one
before using it.

## Interface

### `api-protocol.mjs`
- `BRIDGE_API_ROUTE_DEFS`: frozen `{path, method, action}` records: `GET /api/telemetry -> telemetry`, `GET /api/session-health -> session_health`, `POST /api/settings -> settings`, `POST /api/settings/reset -> settings_reset`, `POST /api/cache/rebuild -> cache_rebuild`. [api-protocol.mjs:BRIDGE_API_ROUTE_DEFS]
- `BRIDGE_API_PATHS`: frozen array of the route paths, in the same order. [api-protocol.mjs:BRIDGE_API_PATHS]

### `mcp-transport.mjs`
- Constants: `MCP_CHUNK_PATH` (`'/api/_mcp/chunk'`), `DEFAULT_MAX_FRAME_BYTES` (524288), `MIN_MAX_FRAME_BYTES` (4096), `MAX_TRANSFER_CHUNKS` (4096), `ENCODING_GZIP_BASE64` (`'gzip+base64'`), `ENCODING_UTF8` (`'utf8'`). [mcp-transport.mjs:MCP_CHUNK_PATH] [mcp-transport.mjs:DEFAULT_MAX_FRAME_BYTES] [mcp-transport.mjs:MAX_TRANSFER_CHUNKS]
- `supportsGzipTransport()`: returns true when the runtime can decode `gzip+base64` payloads. [mcp-transport.mjs:supportsGzipTransport]
- `getClientTransportCaps()`: returns `{ encoding }` (`'gzip+base64'` when gzip decoding is supported, otherwise `'utf8'`). The client sends this to advertise what it can decode. [mcp-transport.mjs:getClientTransportCaps]
- `async decodeTransportPayload(encodedText, encoding)`: decodes a `utf8` or `gzip+base64` transport string to parsed JSON. [mcp-transport.mjs:decodeTransportPayload]
- `async resolveMcpApiToolResult(initialResult, fetchChunk, signal?)`: turns a `session_lens_api` tool result into `{ ok, status, data }`. It decodes `encoded` frames, and for `chunked` transfers it calls `fetchChunk({ transferId, chunkIndex })` once for each remaining chunk. [mcp-transport.mjs:resolveMcpApiToolResult]

### `settings-normalization.mjs`
- Allowlists and defaults: `SUPPORTED_LANGUAGES` (`auto`, `en-US`, `pt-BR`), `THEME_ACCENT_KEYS`, `FONT_SCALE_KEYS`, `TOPBAR_SLOT_KEYS` / `DEFAULT_TOPBAR_SLOTS` / `MIN_TOPBAR_SLOTS` (1) / `MAX_TOPBAR_SLOTS` (5), `OVERVIEW_MODULE_KEYS` / `DEFAULT_OVERVIEW_MODULES`, `OVERVIEW_METRIC_KEYS` / `DEFAULT_OVERVIEW_METRICS`, `STEP_TABLE_COLUMN_KEYS` / `DEFAULT_STEP_TABLE_COLUMNS`, `DEFAULT_STEP_TOKEN_COMBO_FORMAT` (`'context:in:cache'`), `STEP_TOKEN_SEGMENT_ALIASES`. [settings-normalization.mjs:TOPBAR_SLOT_KEYS] [settings-normalization.mjs:STEP_TOKEN_SEGMENT_ALIASES]
- `CURRENT_SETTINGS_SCHEMA_VERSION` (3) and `DEFAULT_SETTINGS_SCHEMA`: the canonical default for every settings key (including `'tools'` right after `'model'` in `DEFAULT_STEP_TABLE_COLUMNS`). [settings-normalization.mjs:CURRENT_SETTINGS_SCHEMA_VERSION] [settings-normalization.mjs:DEFAULT_SETTINGS_SCHEMA]
- Field normalizers: `normalizeLanguageSetting`, `normalizeThemeAccent`, `normalizeFontScale`, `normalizeModelDisplayMode(mode, legacyShowUpstream?)`, `normalizeOrchestratorIdMode`, `parseStepTokenComboSegments`, `normalizeStepTokenComboFormat`, `normalizeWeeklyLimitMode`, `normalizeTopbarCapsuleSlots`, `normalizeOverviewMetrics`, `normalizeOverviewModules`, `normalizeStepTableColumns`, `normalizeModernUi`. [settings-normalization.mjs:normalizeTopbarCapsuleSlots] [settings-normalization.mjs:normalizeModelDisplayMode]
- `normalizeExperimentalModernUi(val)`: standalone legacy normalizer that defaults to `false`. `normalizeFullSettings` does not call it. [settings-normalization.mjs:normalizeExperimentalModernUi]
- `createDefaultSettingsObject()`: returns a mutable copy of the defaults, with fresh array copies. [settings-normalization.mjs:createDefaultSettingsObject]
- `normalizeFullSettings(rawInput)`: converts any persisted or merged value into the canonical schema-v3 settings object. [settings-normalization.mjs:normalizeFullSettings]
- `mergeSettingsPatch(current, patch)`: applies a partial patch and returns the normalized full settings. [settings-normalization.mjs:mergeSettingsPatch]

### `telemetry-display-rules.mjs`
- `THIRD_PARTY_POOL_RE` / `isThirdPartyPoolText(text)`: decide whether text belongs to the third-party (Claude/GPT/OSS) quota pool. [telemetry-display-rules.mjs:THIRD_PARTY_POOL_RE] [telemetry-display-rules.mjs:isThirdPartyPoolText]
- Tier classifiers: `classifySpeedTier`, `classifyCacheTier(cacheHitPct, promptTokens?)`, `classifyStepCostTier`, `classifyTtftTier`. Each returns a tone key: `muted`, `good`, `info`, `warn`, `danger`, or `''`. [telemetry-display-rules.mjs:classifySpeedTier] [telemetry-display-rules.mjs:classifyTtftTier]
- Formatters: `formatCompactTokens`, `formatCompactCapsuleCost`, `formatCompactCapsuleTtft`. [telemetry-display-rules.mjs:formatCompactTokens] [telemetry-display-rules.mjs:formatCompactCapsuleCost]
- `isPresentNumber(value)`: true when `value` is neither `null` nor `undefined` and `Number(value)` is finite. [telemetry-display-rules.mjs:isPresentNumber]
- `resolveCapsuleQuotaSlotPct(quotas, slotKey)`: returns the remaining percentage (0-100 integer), or `null` when no value is found. A `null` or missing field is never read as 0%. It is meant for `quota_auto`, `gemini_5h`, `gemini_weekly`, `claude_5h`, and `claude_weekly`, but it does not validate `slotKey`: `quota_auto` takes the lowest of the active pool's values (falling back to `weekly`, then to all pools), a key starting with `claude_` reads the third-party pool, and any other key (for example `context`) reads the Gemini pools. A `_weekly` suffix selects the weekly value. [telemetry-display-rules.mjs:resolveCapsuleQuotaSlotPct]
- `scaleBucketsExact(buckets, keys, targetTotal)`: scales bucket values to integers that sum exactly to the target, using the largest-remainder method. [telemetry-display-rules.mjs:scaleBucketsExact]

## Invariants
- The modules have no imports and use no Node-only globals (`process`, `Buffer`) and no DOM globals. Gzip decoding uses `DecompressionStream`, `Blob`, `Response`, and `Uint8Array.fromBase64` or `atob`, and only after checking that they exist. [mcp-transport.mjs:supportsGzipTransport] [mcp-transport.mjs:base64ToBytes]
- Every exported array and object constant is `Object.freeze`d, and each route record is frozen individually. [api-protocol.mjs:BRIDGE_API_ROUTE_DEFS] [settings-normalization.mjs:DEFAULT_SETTINGS_SCHEMA]
- `BRIDGE_API_PATHS` is derived from `BRIDGE_API_ROUTE_DEFS`, so a new route needs only a new record. `MCP_CHUNK_PATH` is separate from the route table. [api-protocol.mjs:BRIDGE_API_PATHS] [mcp-transport.mjs:MCP_CHUNK_PATH]
- This module only declares `DEFAULT_MAX_FRAME_BYTES` and `MIN_MAX_FRAME_BYTES`. The server (`../mcp/server.mjs`) enforces them. [mcp-transport.mjs:DEFAULT_MAX_FRAME_BYTES]
- `decodeTransportPayload` accepts only `'utf8'` (a JSON string; text that fails to parse becomes `{ raw }`) and `'gzip+base64'`. Any other encoding throws `Unsupported MCP transport encoding: <encoding>`. Gzip input throws when the runtime cannot decode it. [mcp-transport.mjs:decodeTransportPayload]
- `resolveMcpApiToolResult` chooses the first that is present: `chunked`, then `encoded`, then inline `data` (default `{}`). The first chunked frame must have a non-empty `transferId`, `chunkIndex === 0`, an integer `totalChunks` from 1 to `MAX_TRANSFER_CHUNKS`, and a string `chunk`. If not, the function throws `Malformed chunked MCP API response`. [mcp-transport.mjs:resolveMcpApiToolResult]
- Chunks 1..n-1 are fetched one at a time, in order. Each reply must echo the same `transferId` and the expected `chunkIndex`. The joined text is decoded once, so senders split the already-encoded string. [mcp-transport.mjs:resolveMcpApiToolResult]
- A chunk reply that has `isError` or does not match throws its `data.error`, or `Failed to fetch MCP response chunk <k>/<n>` (1-based). [mcp-transport.mjs:resolveMcpApiToolResult]
- When `structuredContent` has no `status`, the result is `{ ok: !isError, status: isError ? 500 : 200, data }`, where `data` is `{ error: <joined text content> || 'MCP tool call failed' }` on error and `{}` otherwise. [mcp-transport.mjs:resolveMcpApiToolResult]
- An aborted `signal` throws an `Error` named `AbortError`. The signal is checked on entry, around each chunk fetch, and after decoding. [mcp-transport.mjs:createAbortError] [mcp-transport.mjs:resolveMcpApiToolResult]
- `normalizeFullSettings` treats input that is not a plain object as `{}`. It builds its output from an explicit key list, so unknown keys are dropped, and it always writes `settingsSchemaVersion: 3`. [settings-normalization.mjs:normalizeFullSettings]
- Schema migrations:
  - When the input version is below 2 and `overviewModules` lacks `session_health`, the module is inserted after `metrics`, or at index 0 if `metrics` is absent.
  - When the input version is below 3 and `stepTableColumns` lacks `tools`, the column is inserted after `model`, or after `step` if `model` is absent (else index 0).
  - `weeklyTokenLimit` is accepted as a legacy alias. Budgets must be finite and greater than 0; otherwise the defaults apply (150000000 tokens, 100 USD). [settings-normalization.mjs:normalizeFullSettings]
- `mergeSettingsPatch` applies `current` first and then `patch`, and forces schema version 3, so one-time legacy migrations never re-run on the merge path (respecting explicit user removal). [settings-normalization.mjs:mergeSettingsPatch]
- `mergeSettingsPatch` aliases: a patch `experimentalModernUi` sets `modernUi` when `modernUi` is absent, and a boolean `showUpstreamModel` sets `modelDisplayMode` (`upstream` or `short`) when `modelDisplayMode` is absent. An invalid budget in the patch falls back to the `current` value, not to the default. [settings-normalization.mjs:mergeSettingsPatch]
- `normalizeFullSettings` sets `experimentalModernUi` equal to `modernUi`, which defaults to `true`. [settings-normalization.mjs:normalizeFullSettings] [settings-normalization.mjs:normalizeModernUi]
- List normalizers return a copy of the defaults for input that is not an array. They keep only allowlisted, unique keys, cap the length (top bar 5, overview metrics 4, step columns 15), and enforce a minimum (top bar falls back to `['context']`, metrics to `['tps']`, modules to `['metrics']`, columns pad to 2). [settings-normalization.mjs:normalizeTopbarCapsuleSlots] [settings-normalization.mjs:normalizeOverviewMetrics] [settings-normalization.mjs:normalizeStepTableColumns]
- List aliases: top bar slots map `step_cost` to `cost` and drop `none`; overview metrics map `cost` to `step_cost`. [settings-normalization.mjs:normalizeTopbarCapsuleSlots] [settings-normalization.mjs:normalizeOverviewMetrics]
- `parseStepTokenComboSegments` resolves aliases with an own-property check (prototype keys are rejected), keeps at most 4 unique segments, and falls back to `['context','in','cache']`. [settings-normalization.mjs:parseStepTokenComboSegments]
- Tier thresholds:
  - Speed: >=60 `good`, >=35 `info`, >=20 `warn`, else `danger`.
  - Cache hit %: >=85, >=65, >=30.
  - Step cost USD: >=0.3 `danger`, >=0.15 `warn`.
  - TTFT seconds: >=30 `danger`, >=18 `warn`.

  [telemetry-display-rules.mjs:classifySpeedTier] [telemetry-display-rules.mjs:classifyCacheTier] [telemetry-display-rules.mjs:classifyStepCostTier] [telemetry-display-rules.mjs:classifyTtftTier]
- `THIRD_PARTY_POOL_RE` has no `g` flag, so `.test()` keeps no `lastIndex` state between calls. [telemetry-display-rules.mjs:THIRD_PARTY_POOL_RE]
- `scaleBucketsExact` clamps negative values and the target to non-negative integers, and returns all zeros when the target or the sum is 0. It distributes the remainder by descending fractional part. [telemetry-display-rules.mjs:scaleBucketsExact]

## Side Effects
- `resolveMcpApiToolResult` awaits the caller-supplied `fetchChunk` once per extra chunk. The module itself does no network, filesystem, timer, environment, or console I/O. [mcp-transport.mjs:resolveMcpApiToolResult]
- All other exports are pure functions or frozen constants. [settings-normalization.mjs:normalizeFullSettings] [telemetry-display-rules.mjs:scaleBucketsExact]

## Verification
- Run: `pnpm --filter session-lens test` (covered by `tests/mcp-server.test.mjs`, `tests/modern-ui.test.mjs`, `tests/session-health.test.mjs`, `tests/tool-telemetry.test.mjs`, `tests/cross-module-regressions.test.mjs`)
- Run: `pnpm --filter session-lens typecheck`
