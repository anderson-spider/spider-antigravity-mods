# Dashboard Stores

## Overview

Two module-singleton reactive stores (`../core/reactive.js`):

- `telemetryStore` (`telemetryStore.js`) owns all sidecar I/O: telemetry polling, conversation switching, consumption range slices and settings writes. It also keeps caches and request sequencing so that stale responses never overwrite newer state.
- `uiStore` (`uiStore.js`) holds navigation and view selection state, and the host surface (`global` or `aux_pane`).

External plugin-level dependencies: `shared/settings-normalization.mjs` (normalizers, defaults, key lists) and `shared/api-protocol.mjs` (`LOCAL_ENDPOINT_ID`). All HTTP calls go through `../core/httpClient.js` (`callSidecarApi`).

## Interface

- `[telemetryStore.js:telemetryStore]` Store state:
  - `selectedConversationId`
  - `hostRouteConversationId`
  - `selectedTimeRange` (initially `'today'`)
  - `customStartMs` and `customEndMs`
  - `syncState`: `'idle'`, `'syncing'`, `'synced'` or `'error'`
  - `minuteTick`
  - `telemetry` (initially `null`)
- `[telemetryStore.js:fetchTelemetry]` `fetchTelemetry({ force = false }) -> Promise<payload | null>`. Sends GET `/api/telemetry?...`.
- `[telemetryStore.js:selectConversation]` `selectConversation(nextConvId, { hostRouteConversationId }) -> Promise`. Sends GET `/api/telemetry?...&scope=conversation`.
- `[telemetryStore.js:selectConsumptionTimeRange]` `selectConsumptionTimeRange(nextRange, { customStartMs, customEndMs }) -> Promise`. Sends GET `/api/telemetry?...&scope=consumption`.
- `[telemetryStore.js:prefetchConsumptionPresets]` `prefetchConsumptionPresets() -> Promise<boolean>`. Sends GET `/api/telemetry?...&scope=consumption-presets`.
- `[telemetryStore.js:saveSettingsPatch]` `saveSettingsPatch(patch) -> Promise<void>`. Sends POST `/api/settings`.
- `[telemetryStore.js:resetAllSettings]` `resetAllSettings() -> Promise<res>`. Sends POST `/api/settings/reset`, clears both caches and drops the in-flight poll, then starts a non-forced fetch without awaiting it.
- `[telemetryStore.js:rebuildTrajectoryCache]` `rebuildTrajectoryCache() -> Promise<res>`. Sends POST `/api/cache/rebuild`, then makes a forced fetch.
- `[telemetryStore.js:startAsyncTelemetryLoop]` `startAsyncTelemetryLoop(intervalMs = 2000) -> stop`. `[telemetryStore.js:stopAsyncTelemetryLoop]` stops the loop.
- `[telemetryStore.js:resolveScopedConversation]` `(telemetry, selectedAgentScope = 'all', ctxInspectorAgentId = 'auto', includeSteps = false) -> { hasSubagents, effectiveScope, effectiveCtxScope, agents, subagents, mainAgent, aggregated, scopedConv, ctxAgent }`.
- `[telemetryStore.js:resolveHostRouteMatch]` `(telemetry, rawRouteId) -> { rootConv, childAgent, isChildRoute } | null`. `[telemetryStore.js:isMacHostPlatform]` returns a boolean.
- `[telemetryStore.js:isEquivalentTelemetry]`, `[telemetryStore.js:resetTelemetryForEndpointSwitch]`, `[telemetryStore.js:clearConsumptionRangeCache]`, `[telemetryStore.js:clearConversationViewCache]` Equivalence check and cache control. `[telemetryStore.js:extractHostRouteCascadeId]` is a stub that always returns `''`.
- `[telemetryStore.js:formatAgentBadgeText]` Re-exports from `../core/formatters.js`: `formatAgentBadgeText`, `formatAgentLabel`, `formatConversationMeta`, `formatLiveActivityDetail`, `formatLiveActivityLabel`, `getAgentBadgeClass`.
- `[uiStore.js:uiStore]` Store state and initial values:
  - `surface`
  - `activeView`: `'overview'`
  - `monitorVisible`: `true`
  - `stepsSubTab`: `'steps'`
  - `settingsSubTab`: `'general'`
  - `settingsStructureTab`: `'mount'`
  - `selectedAgentScope`: `'all'`
  - `ctxInspectorAgentId`: `'auto'`
- `[uiStore.js:getViewTabs]` Returns the `overview`, `consumption`, `steps` and `settings` tabs.
- Other `uiStore.js` exports: `[uiStore.js:setSurface]`, `[uiStore.js:normalizeSurface]`, `[uiStore.js:isAuxPaneSurface]`, `[uiStore.js:getVisibleOverviewModules]` and `[uiStore.js:getVisibleMonitorView]`.

## Invariants

- `[telemetryStore.js:latestRequestSeq]` Every telemetry request takes a sequence number. A response is applied only if its number is still the latest. Conversation switches (`latestConversationSwitchSeq`) and consumption requests (`latestConsumptionReqSeq`) use their own sequences, and an endpoint switch invalidates everything in flight (`endpointSwitchEpoch`).
- `[telemetryStore.js:inFlightTelemetryPoll]` A non-forced poll reuses the in-flight promise for the same query. `[telemetryStore.js:activeForceCount]` While a forced fetch is active, polls return the current state without a request.
- `[telemetryStore.js:requestTelemetry]` Rejects payloads that have neither `activeConversation` nor a `conversations` array.
  - When the server reports unchanged steps (`stepRevision`), the cached steps are reused.
  - A forced fetch takes at least 220 ms.
  - On a poll, an equivalent payload keeps the previous `telemetry` reference.
- `[telemetryStore.js:consecutivePollFailures]` `syncState` becomes `'error'` only for a forced fetch, after 2 or more consecutive failures, or when there is no telemetry yet. There is no backoff delay.
- `[telemetryStore.js:enqueueSettingsWrite]` Settings writes are serialized. A write runs after the previous one, whether that one succeeded or failed.
- `[telemetryStore.js:pendingSettingsMutations]` `saveSettingsPatch` applies its changes optimistically, recording a revision per key. On failure, it rolls back only the keys it still owns, then rethrows.
- `[telemetryStore.js:reconcileIncomingTelemetrySettings]` Incoming telemetry settings are overlaid with values committed after the request started, and with pending mutations, so a save is never undone by an older poll.
- `[telemetryStore.js:TELEMETRY_RECOMPUTE_SETTING_KEYS]` A patch that touches `weeklyLimitMode`, `weeklyTokenBudget` or `weeklyCostBudget` clears both caches and triggers a refetch.
- `[telemetryStore.js:MAX_CONSUMPTION_RANGE_CACHE]` / `[telemetryStore.js:MAX_CONVERSATION_VIEW_CACHE]` LRU caches holding 12 entries each. `[telemetryStore.js:syncConsumptionCacheScope]` clears both caches when the endpoint, account or catalog scope changes.
- `[telemetryStore.js:CONSUMPTION_PRESET_KEYS]` Preset ranges: `cycle`, `today`, `24h`, `7d`, `14d`, `30d`, `all`.
- `[telemetryStore.js:selectConsumptionTimeRange]` Does not check that the custom start is before the end. Callers order the bounds.
- `[telemetryStore.js:selectConsumptionTimeRange]` On a `consumptionRangeCache` hit, the cached slice is applied at once. No request is sent when the cached revision equals the current `consumption.revision`; with a stale revision, the slice is fetched after the cache is applied.
- `[telemetryStore.js:selectConversation]` Takes a new `latestRequestSeq` and aborts the `telemetry-poll` key, so an in-flight poll cannot overwrite the switch.
- `[telemetryStore.js:selectConversation]` On a `conversationViewCache` hit, the cached conversation is swapped in optimistically before the request.
- `[telemetryStore.js:selectConversation]` Falls back to `fetchTelemetry({ force: false })` when the server reports unchanged steps but no cached steps match the revision, or when there is no base telemetry to merge into.
- `[telemetryStore.js:requestTelemetry]` When a non-forced poll returns after the user picked another range, the poll result keeps the selected range: the cached slice is applied, or else the current consumption slice is kept. If the cached slice's revision is older than the payload's, a silent `fetchConsumptionRangeSlice` follows.
- `[telemetryStore.js:saveSettingsPatch]` The patch is normalized before the optimistic update and the POST, so the body can hold keys the caller did not pass: `modernUi` is mirrored into `experimentalModernUi`, `modelDisplayMode` and `showUpstreamModel` are always written together, boolean flags are coerced, and lists and format strings go through the shared normalizers.
- `[telemetryStore.js:prefetchConsumptionPresets]` Resolves `false` on the `aux_pane` surface.
- `[telemetryStore.js:startAsyncTelemetryLoop]` Ticks never overlap: the next tick is scheduled after the previous fetch settles. The interval is at least 8000 ms while `document.hidden` is true.
- `[telemetryStore.js:resolveScopedConversation]` `hasSubagents` requires both the payload flag `activeConversation.hasSubagents` and more than one agent.
  - An unknown scope falls back to `'all'`.
  - With the `'auto'` context target, the agent is chosen in this order: the aggregate's active agent, then a running non-side-question agent, then the main agent.
- `[telemetryStore.js:isEquivalentTelemetry]` Compares only the fields the UI renders. `stepRevision`, `consumption.revision` and `consumption.presets` are ignored.
- `[uiStore.js:normalizeSurface]` Only `'aux_pane'` is kept as is. Any other value becomes `'global'`.
- `[uiStore.js:getViewTabs]` On `aux_pane`, the `consumption` tab is removed. `[uiStore.js:setSurface]` also moves `activeView` from `consumption` to `overview`.
- `[uiStore.js:getVisibleOverviewModules]` On `aux_pane`, `live_tasks` is dropped, with a fallback to `['metrics']`.
- `[uiStore.js:getVisibleMonitorView]` Returns `null` while `monitorVisible` is falsy.

## Side Effects

- Network calls, all through `callSidecarApi`:
  - `[telemetryStore.js:requestTelemetry]` GET `/api/telemetry`
  - `[telemetryStore.js:fetchConsumptionRangeSlice]` GET `/api/telemetry` with `scope=consumption`
  - `[telemetryStore.js:selectConversation]` GET `/api/telemetry` with `scope=conversation`, and possibly a second GET through `fetchTelemetry`
  - `[telemetryStore.js:prefetchConsumptionPresets]` GET `/api/telemetry` with `scope=consumption-presets`
  - `[telemetryStore.js:saveSettingsPatch]` POST `/api/settings`
  - `[telemetryStore.js:resetAllSettings]` POST `/api/settings/reset`, then GET `/api/telemetry` through `fetchTelemetry`
  - `[telemetryStore.js:rebuildTrajectoryCache]` POST `/api/cache/rebuild`
- `[telemetryStore.js:resetTelemetryForEndpointSwitch]` Aborts the `telemetry-poll`, `telemetry-force`, `consumption-range`, `consumption-presets` and `conversation-switch` keys, clears the caches, and resets the store selection.
- Timers:
  - `[telemetryStore.js:pollTimer]` poll loop `setTimeout`
  - `feedbackTimer`: sets the sync state back to idle after 1100 ms
  - `deferredConvSyncTimer`: background refresh 35 ms after a conversation switch, armed only when the response sets `needsBackgroundSync` and the poll loop is active
  - `[telemetryStore.js:stopAsyncTelemetryLoop]` clears all three
- `[telemetryStore.js:consumptionRangeCache]` Module-level `Map`s: `consumptionRangeCache`, `conversationViewCache`, `pendingSettingsMutations`, `recentCommittedSettings`. `[telemetryStore.js:scopedStepProjectionMemo]` is a module-level `WeakMap`.
- Global reads:
  - `[telemetryStore.js:initialConversationId]` reads `window.mcpBridge.conversationId` or `window.sidecar.conversationId` when the module loads.
  - `prefetchConsumptionPresets` reads `window.mcpBridge.getSurface()`.
  - The loop reads `document.hidden`.
  - `isMacHostPlatform` reads `navigator.platform` or `navigator.userAgent`.
- `[uiStore.js:detectInitialSurface]` Reads `window.mcpBridge.getSurface()` once, when the module loads. `[uiStore.js:setSurface]` writes `surface` (and possibly `activeView`).

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/backend.test.mjs tests/surface-scope.test.mjs tests/swarm-mode.test.mjs tests/sqlite-hybrid-and-side-question.test.mjs tests/model-identity.test.mjs`
