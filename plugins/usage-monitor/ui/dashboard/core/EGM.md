# Dashboard Core

## Overview

The dashboard's framework layer, used by every other dashboard module:

- a minimal component model (`component.js`)
- a reactive store with microtask-batched notifications (`reactive.js`)
- DOM patch helpers that skip unchanged values (`domPatch.js`)
- the sidecar API client (`httpClient.js`)
- host theme and appearance detection (`appearance.js`)
- display formatters (`formatters.js`)

External plugin-level dependencies: `shared/settings-normalization.mjs` (normalizers) and `shared/telemetry-display-rules.mjs` (tone tiers, compact token formatting). `formatters.js` also imports `../i18n/index.js` (`t`, `isPortugueseLocale`), so its text output follows the active locale. `../i18n/index.js` in turn imports `reactive.js`, so the two directories depend on each other, without a module-level cycle.

## Interface

- `[component.js:defineComponent]` `defineComponent({ name, setup }) -> createInstance(initialProps = {})`.
  - `setup({ props, getProps, setProps, emit, onCleanup })` runs once and must return `{ el, refs?, onPropsChange?, methods? }`.
  - The instance is `{ name, el, refs, setProps, setValue, destroy, ...methods }`.
- `[component.js:emit]` Only `'update:modelValue'` is handled. It calls `props.onUpdateModelValue(payload)`, then `props.onChange(payload)`.
- `[reactive.js:createReactiveStore]` `createReactiveStore(initialState) -> { getState, setState, subscribe }`.
  - `[reactive.js:setState]` `setState(patchOrUpdater, { sync = false })`.
  - `[reactive.js:subscribe]` `subscribe(selector, listener, { immediate = true, compare = isShallowEqual }) -> unsubscribe`.
- `[domPatch.js:h]` `h(tag, props, children) -> HTMLElement`. Element builder: `on*` function props become listeners. Also handles `className`/`class`, `dataset` and `text`.
- `[domPatch.js:patchText]`, `[domPatch.js:patchAttr]`, `[domPatch.js:patchClasses]`, `[domPatch.js:patchStyleVar]` Write only when the value differs, and return whether they wrote.
- `[domPatch.js:patchKeyedList]` `patchKeyedList(container, items, { keyFn = (item, index) => index, sigFn, createRow, updateRow, destroyRow })`. Keyed list reconciliation. `createRow(item, index)` returns `{ el, refs }`, `updateRow(refs, item, index, el)` patches a row, and `destroyRow(refs, el)` is optional. An empty container that receives more than one row is filled through one `DocumentFragment`.
- `[domPatch.js:positionAnchoredPopup]` `positionAnchoredPopup(rootEl, triggerEl, popupEl, { margin = 6, gap = 4, maxHeight = 220, minFlipSpace = 140 })`. `[domPatch.js:isEventInside]` tests whether an event falls inside an element, using `composedPath`.
- `[httpClient.js:callSidecarApi]` `callSidecarApi(path, { method = 'GET', body, abortKey = '' }) -> Promise<json>`. `[httpClient.js:abortSidecarApiKey]` `abortSidecarApiKey(abortKey)` aborts the request registered under that key.
- `[appearance.js:applyAppearanceToRoot]` `applyAppearanceToRoot(targetEl, settings, { includeFontScale = true })`.
- Other `appearance.js` exports:
  - `[appearance.js:detectHostColorScheme]` returns `'light' | 'dark'`.
  - `[appearance.js:parseCssColorLuminance]` returns a luminance in `[0,1]` or `null`.
  - `[appearance.js:isModernUiActiveForElement]` and `[appearance.js:resolveSettingsModernUi]`.
- `[appearance.js:THEME_ACCENT_PRESETS]` Accent keys: `host`, `blue`, `emerald`, `amber`, `violet`, `cyan`, `rose`. `[appearance.js:FONT_SCALE_FACTORS]` and `[appearance.js:PANEL_SCALE_FACTORS]` use the keys `sm`, `md`, `lg`, `xl`. The `normalizeClient*` exports are aliases of shared normalizers.
- `formatters.js` exports, by group:
  - Numbers and time: `[formatters.js:formatMetric]`, `formatSpeedMetric`, `formatCachePct`, `formatTokensPrecise`, `formatUsd`, `formatCnyApprox`, `formatCountdown`, `formatCompactDateTime`, `formatElapsedSec`, `formatDateSpanBadge`.
  - Tone classes: `[formatters.js:getSpeedToneClass]`, `getCacheToneClass`, `getStepCostToneClass`, `getTtftToneClass`.
  - Anomaly diagnostics: `[formatters.js:resolveModelAnomalySummary]`, `buildStepAnomalyDiagnostic`, `buildStepCompactionDiagnostic`, `buildModelAnomalyDiagnostic`, `speedReasonText`, `formatAnomalyKindLabel`, `formatAnomalyTagText`, `formatStepAnomalyInlineSummary`, `sampleSummary`.
  - Model naming: `[formatters.js:resolveModelDisplayInfo]`, `mergeModelsByDisplayName`, `stripVendorModelPrefix`.
  - Agent and session text: `[formatters.js:formatAgentLabel]`, `formatAgentBadgeText`, `getAgentBadgeClass`, `formatConversationMeta`, `formatLiveActivityLabel`, `formatLiveActivityDetail`.
  - Model colours: `[formatters.js:buildDeterministicModelColorMap]`, `resolveDeterministicModelColor`, `getCanonicalModelColorSeed`.
- `[formatters.js:formatTokens]` and `[formatters.js:normalizeOrchestratorIdDisplayMode]` are re-exports of the external `formatCompactTokens` and `normalizeOrchestratorIdMode`. `normalizeModelDisplayMode` is also re-exported.

## Invariants

- `[component.js:destroy]` Cleanups run once each, inside `try/catch`. After that, `el` is removed from its parent.
- `[component.js:setupResult]` `setProps` calls made during setup do not trigger `onPropsChange`. `setProps` mutates the shared `props` object in place.
- `[reactive.js:setState]` Keys are compared with `Object.is`. A patch that changes nothing does not replace the state and notifies no one. Keys can be added or overwritten, never deleted.
- `[reactive.js:scheduleAsyncJob]` Async notifications from all stores are batched into one `queueMicrotask` flush. A store is notified at most once per flush.
- `[reactive.js:subscribe]` With `immediate = true` (the default), the listener runs synchronously at subscribe time. Later, a listener fires only when `compare(prevSlice, nextSlice)` is false.
- `[domPatch.js:patchKeyedList]` Keys are turned into strings, and duplicate keys get `__dup_N` suffixes. `updateRow` runs once right after `createRow`, and afterwards only when the signature changes (`sigFn`, which defaults to `JSON.stringify(item)`). Stale rows are removed and passed to `destroyRow`.
- `[domPatch.js:shouldOpenAbove]` A popup flips above its trigger when the space below is under `min(desiredH, minFlipSpace)` and the space above is larger. Its maximum height is at least 88 px.
- `[httpClient.js:inFlightGets]` GET requests without an `abortKey` are de-duplicated by path. Concurrent callers share one promise.
- `[httpClient.js:activeControllers]` A new request with the same `abortKey` aborts the earlier one, so the latest request wins.
- `[httpClient.js:execOnce]` An aborted request rejects with an error whose `name` is `AbortError`, except when the abort lands during the 180 ms wait before a GET retry: the retry is skipped and the original transport error is rethrown. A non-OK response rejects with `httpStatus` and `retryable` set. A body that does not parse as JSON becomes `{}`.
- `[httpClient.js:runRequest]` Only GET transport failures (no HTTP status) are retried, once, after 180 ms.
- `[appearance.js:applyAppearanceToRoot]` Does nothing without `targetEl.style`. An unknown accent falls back to `host`, which clears the accent variables. Font and panel scale variables are set only when the factor is not 1.
- `[appearance.js:detectHostColorScheme]` Detection order:
  1. explicit theme attributes and classes on `body`, `documentElement`, `.monaco-workbench` or the target
  2. background luminance `> 0.52` means light
  3. foreground luminance `< 0.48` means light
  4. `prefers-color-scheme`
  5. default: `light`
- `[formatters.js:formatUsd]` A `null` or non-finite amount returns `t('fmt.pending')`. In precise mode, positive values under 0.001 show as `<$0.001`, other values under 1 use 3 decimals (so `0` shows `$0.000`), and values of 1 or more use 2 decimals. Without `precise`, every value uses 2 decimals.
- `[formatters.js:resolveModelDisplayInfo]` Display modes come from the external `normalizeModelDisplayMode`. Orchestrator-series models use `orchestratorIdMode` (default `compact`) and ignore `modelDisplayMode`.
- `[formatters.js:hashModelSeed32]` / `[formatters.js:buildDeterministicModelColorMap]` Model colours are deterministic: an FNV-1a hash picks a slot on a 20-slot ring. Collisions probe in steps of 7, then shift lightness.
- `[formatters.js:getAgentBadgeClass]` The main agent gets `badge-main`. Subagents cycle through `badge-sub-1..3`.

## Side Effects

- `[httpClient.js:execOnce]` Network calls go through `window.mcpBridge.fetch` or `window.sidecar.fetch` when present, else `window.fetch` or `globalThis.fetch`. Every call sends `Content-Type: application/json` and a JSON body when one is given.
- `[httpClient.js:inFlightGets]` / `[httpClient.js:activeControllers]` Module-level `Map`s shared by the whole bundle. `[httpClient.js:runRequest]` uses a 180 ms `setTimeout` before its retry.
- `[reactive.js:pendingJobs]` Module-level job `Set` and `isFlushPending` flag, shared by all stores.
- `[domPatch.js:keyedListState]` Module-level `WeakMap` from container to row state.
- `[appearance.js:applyAppearanceToRoot]` Writes the `data-accent` and `data-color-scheme` attributes, sets or removes `data-modern-ui`, and sets `data-font-scale` (removed when `includeFontScale` is false). Sets or clears the `--user-accent-primary`, `--user-accent-contrast`, `--ui-font-scale` and `--ui-panel-scale` CSS variables on the target.
- `[domPatch.js:positionAnchoredPopup]` Writes inline `left`, `right`, `top`, `bottom`, `minWidth`, `maxWidth` and `maxHeight` on `popupEl` and toggles its `is-above` class. Reads `getBoundingClientRect` and `getComputedStyle` on the popup and its ancestors. Does nothing when the popup has `hidden`, the trigger has no size, or no visible boundary is found.
- `[appearance.js:detectHostColorScheme]` Reads `document` attributes, `getComputedStyle` and `matchMedia('(prefers-color-scheme: dark)')`.
- `[component.js:destroy]` Logs cleanup failures with `console.error`.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs tests/model-identity.test.mjs tests/cross-module-regressions.test.mjs tests/consumption-bars.test.mjs`
