# Dashboard Registries

## Overview

Registries that turn settings keys into UI. They cover:

- capsule-bar and overview metric presentation (`metricRegistry.js`)
- step-table column definitions (`stepColumnRegistry.js`)
- overview widget construction and mounting (`widgetRegistry.js`)

The key lists come from the external `shared/settings-normalization.mjs`: `TOPBAR_SLOT_KEYS`, `OVERVIEW_METRIC_KEYS`, `STEP_TABLE_COLUMN_KEYS`, `DEFAULT_STEP_TABLE_COLUMNS` and `OVERVIEW_MODULE_KEYS`. Some formatting helpers come from `shared/telemetry-display-rules.mjs`.

## Interface

- `[metricRegistry.js:CAPSULE_METRIC_KEYS]` Alias of the shared `TOPBAR_SLOT_KEYS`. `[metricRegistry.js:OVERVIEW_METRIC_KEYS]` is re-exported from the shared module. `formatCompactCapsuleCost` and `formatCompactCapsuleTtft` are re-exported from `shared/telemetry-display-rules.mjs`.
- `[metricRegistry.js:getCapsuleMetricOptions]` / `[metricRegistry.js:getOverviewMetricOptions]` Return `[{ value, label }]` lists for the settings selects.
- `[metricRegistry.js:resolveCapsuleMetricPresentation]` `(metricKey, slotCtx, ringCircumference) -> { hidden, metric, segClass, textClass, showRing, dashOffset, text, toneClass, running, warn, danger }`.
  - Explicit keys: `none`, `context`, `tps`, `avg_tps`, `ttft`, `cost`, `session_cost`, `cache_hit`, `session_tokens`, `quota_auto`.
  - Any other key goes to `resolveSpecificQuotaSlotSummary`.
- `[metricRegistry.js:resolveOverviewMetricCell]` `(metricKey, { active, ctx, quotas, settings, hasSubagents }) -> { key, label, icon, iconSize, isPulsing, valueText, valueClass, subText, subClass }`.
  - Explicit keys: `tps`, `ttft`, `avg_tps`, `step_cost`, `session_cost`, `cache_hit`, `session_tokens`, `context_usage`.
  - Any other key falls back to `quota_tightest`.
- `[metricRegistry.js:resolveQuotaCapsuleSummary]` `(quotas) -> { roundedPct, shortText, subLabelText, detailText } | null`. Reports the tightest candidate quota.
- `[metricRegistry.js:resolveSpecificQuotaSlotSummary]` `(quotas, slotKey) -> { roundedPct, shortText } | null`. Reports the remaining percentage of the one requested pool and window (`gemini_5h`, `gemini_weekly`, `claude_5h`, `claude_weekly`), resolved by the external `resolveCapsuleQuotaSlotPct`.
- `[stepColumnRegistry.js:STEP_COLUMN_REGISTRY]` A frozen map of 15 columns: `step`, `time`, `model`, `tools`, `tps`, `ttft`, `duration`, `tokens_combo`, `tokens_io_cache`, `tokens_custom`, `input_tokens`, `cache_tokens`, `output_tokens`, `cache`, `cost`. Each entry is `{ key, thLabel(ctx), optLabel(ctx), sigPart(st, ctx), createCell() -> { td, refs }, updateCell(refs, st, ctx) }`.
- `[stepColumnRegistry.js:summarizeStepTools]` Pure helper that groups a step's `tools` array into compact cell text (e.g. `read_file ×3, edit_file +1` or `—`), error/canceled counts, and a detailed multi-line hover tooltip with individual durations and statuses.
- `[stepColumnRegistry.js:STEP_COLUMN_KEYS]` / `[stepColumnRegistry.js:DEFAULT_STEP_COLUMN_KEYS]` Aliases of the shared column key lists. `[stepColumnRegistry.js:getStepColumnOptions]` `getStepColumnOptions(stepTokenComboFormat = DEFAULT_STEP_TOKEN_COMBO_FORMAT) -> [{ value, label }]`; the format only changes the `tokens_custom` label.
- `[stepColumnRegistry.js:formatCustomTokenComboHeader]` Builds the header for a custom token-combo format. `[stepColumnRegistry.js:isCompactionStepItem]` tells whether a step is a compaction step.
- `[widgetRegistry.js:OVERVIEW_WIDGET_REGISTRY]` A frozen map with the keys `metrics`, `session_health`, `context`, `quotas`, `live_tasks`. Each entry is `{ key, labelKey, create(opts) }`. `[widgetRegistry.js:OVERVIEW_WIDGET_KEYS]` and `[widgetRegistry.js:getOverviewModuleOptions]` provide the key order and the option labels.
- `[widgetRegistry.js:createDynamicWidgetHost]` `({ containerEl, mode = 'overview', preview = false, isVisibleFn, initialModuleKeys = [] }) -> { update({ moduleKeys, data, minuteTick }), pauseTickers, resumeTickers, getInstance(key), getActiveKeys(), destroy }`.

## Invariants

- `[metricRegistry.js:resolveCapsuleMetricPresentation]` Tone thresholds:
  - Context usage: 88% or more is `tone-danger`, 70% or more is `tone-warn`.
  - Remaining quota: 15% or less is danger, 30% or less is warn.
  - Only `context` shows the ring.
  - Speed, TTFT, cache and step-cost tones come from the `core/formatters.js` tone helpers.
- `[metricRegistry.js:resolveQuotaCapsuleSummary]` Candidates are sorted ascending, so the tightest candidate is reported. Percentages are rounded and clamped to `[0, 100]`. A `null` or missing field is not a candidate (`isPresentNumber` from `shared/telemetry-display-rules.mjs`), so a pool without live data for a window is never read as 0%. Returns `null` when no field has a value.
- `[metricRegistry.js:resolveQuotaCapsuleSummary]` Candidate sources are tried in order, and a later source is used only when the earlier ones give no finite value: `activePool` (5h and weekly), then `quotas.weekly`, then every entry of `quotas.pools`. A tighter non-active pool is not reported while `activePool` has data.
- `[metricRegistry.js:resolveOverviewMetricCell]` Speed, TTFT, cache and step-cost tones apply only when the active conversation has steps. `context_usage` and the quota fallback cell apply their tones without that check.
- `[metricRegistry.js:resolveOverviewMetricCell]` When every call is unpriced, the session total shows the pending text instead of `$0`. The step cost has no such override, so a zero step cost shows `$0.000`.
- `[stepColumnRegistry.js:STEP_COLUMN_REGISTRY]` Only the outer map is frozen, and the file header comment still says 12 columns. `[stepColumnRegistry.js:getStepColumnOptions]` has no fallback for a key that is in the shared list but missing from the registry. Keep the two in sync.
- `[stepColumnRegistry.js:isCompactionStepItem]` True for `st.isCompactionStep`, or when the step's model short name, label or upstream id (`activeModel*` first, then `model*`) contains a compaction marker: `·压缩` or `·compact` followed by whitespace or the end of the text, or `[自动压缩]`.
- `[widgetRegistry.js:createDynamicWidgetHost]` Keys are trimmed and deduplicated, and keys unknown to the registry are dropped. Existing instances are reused. Removed instances are destroyed inside `try/catch`. Placement runs only when the key list changes or the container's child count differs from the key count.
- `[widgetRegistry.js:OVERVIEW_WIDGET_REGISTRY]` In `mode === 'hover'`, the context inspector and the live tasks are not interactive, and quotas use `compactHover`.
- `[widgetRegistry.js:createDynamicWidgetHost]` The `getCtxAgentId`/`setCtxAgentId` overrides exist only in preview mode. Setting the id there re-sends the latest payload to every widget.

## Side Effects

- `[metricRegistry.js:resolveCapsuleMetricPresentation]` None: pure functions.
- `[stepColumnRegistry.js:STEP_COLUMN_REGISTRY]` `createCell` and `updateCell` create and patch table-cell DOM. The `tps` `updateCell` lazily adds a reason node to the passed `refs`.
- `[widgetRegistry.js:createDynamicWidgetHost]` Mounts, reorders and removes widget elements in `containerEl`. Per-host state (`instances`, `currentKeys`, `latestUpdatePayload`) lives in the closure. Ticker control is delegated to widget refs. No timers, store writes or network.

## Verification

- Run: `pnpm --filter session-lens test`
- Targeted, from `plugins/session-lens`: `node --test tests/modern-ui.test.mjs tests/step-anomalies.test.mjs tests/tool-telemetry.test.mjs tests/cross-module-regressions.test.mjs`
