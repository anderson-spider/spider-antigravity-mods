# Dashboard Widgets

## Overview

Data-driven panels for the Overview view, the step table for the Steps view, and a non-interactive preview of the host capsule bar for the Settings structure tab. Widgets do not subscribe to stores. Parents push telemetry into each widget through `refs.update({ data, ... })`, except `StepTableWidget`, which has no `update` and is driven through `refs.renderStepTable(...)`. `../../registries/widgetRegistry.js` mounts the overview widgets. The widgets resolve the agent scope with `resolveScopedConversation` from `../../store/telemetryStore.js`.

Widgets read `uiStore` only as a fallback, when no `getCtxAgentId`/`setCtxAgentId` prop is given. Some files import external plugin-level helpers from `shared/settings-normalization.mjs`: `normalizeTopbarCapsuleSlots`, `normalizeOverviewMetrics`, `normalizeStepTokenComboFormat` and `parseStepTokenComboSegments`.

## Interface

- `[CapsuleBarWidget.js:CapsuleBarWidget]` Non-interactive preview of the host capsule bar. Its buttons are `aria-hidden` with `tabindex -1`, inside a `preview-capsule-bar` host with a mock "Antigravity" window title. Its only consumer is `../../views/settings/SettingsStructureTab.js`. Takes no props. Refs: `{ update({ data }), multiBtn, capsuleBtn, capsuleSlots, capsuleSeps, hostBarEl }`. Reads `settings.showTopbarMultiSession`, `settings.topbarCapsuleSlots`, `quotas` and `activeConversation`.
- `[CapsuleBarWidget.js:RING_RADIUS]` / `[CapsuleBarWidget.js:RING_CIRCUMFERENCE]` Geometry of the context ring: `5.2` and `+(2*PI*r).toFixed(2)` (32.67).
- `[CapsuleBarWidget.js:tokenizeCapsuleOdometerText]` / `[CapsuleBarWidget.js:patchCapsuleOdometerText]` Split text into per-digit odometer reels and patch them. Under Modern UI the digits roll; otherwise the text is patched plainly.
- `[CapsuleBarWidget.js:buildCapsuleSlotContext]` Returns `{ hasTelemetry, usedPct, dashOffset, isRunning, tps, avgTps, ttft, stepCost, sessionCost, cacheHitPct, latestPromptTokens, sessionTokens, quotas }`. When `data` is falsy it returns only `{ hasTelemetry: false }`.
- `[CapsuleBarWidget.js:resolveMultiSessionCapsuleState]` Returns `{ rawRunningList, runningCount, runningSubCount, runningSwarmCount, hasWaiting, multiBtnText }`.
- `[CapsuleBarWidget.js:createCapsuleSlotNode]` / `[CapsuleBarWidget.js:syncCapsuleSlotNodes]` Create capsule slots and patch them in place through `resolveCapsuleMetricPresentation`.
- `[ContextWindowWidget.js:CTX_CHANNEL_DEFS]` The 10 context channels in a fixed order. Each entry has `{ key, labelKey, titleKey, label, title, segClass, getValue(c) }`.
- `[ContextWindowWidget.js:ContextWindowWidget]` Context-window panel.
  - Props: `interactiveInspector`, `getCtxAgentId()`, `setCtxAgentId(id)`, `isVisibleFn()`.
  - Refs: `{ update, ctxSegmentBar }`.
- `[LiveActivityWidget.js:buildFallbackRunningConversations]` `(data, { agents, aggregated, latestTokPerSec, contextUsedPct }) -> RunningConversation[]`. Returns `data.runningConversations` when it is non-empty. Otherwise builds one entry for the current session.
- `[LiveActivityWidget.js:LiveActivityWidget]` Live running-session list.
  - Props: `interactive`, `preview`, `defaultExpandRunningSubs`, `showSessionExtras`, `onSelectSession(cascadeId)`, `onLayoutChange()`, `getCtxAgentId()`, `isVisibleFn()`.
  - Refs: `{ update({ data, items, hostRouteConversationId }), pauseTicker, resumeTicker, stopLiveTicker }`.
- `[MetricMatrixWidget.js:MetricMatrixWidget]` Overview metric grid. Prop: `getCtxAgentId()`. Exposes `refs.update({ data })`. Cells come from `resolveOverviewMetricCell`.
- `[QuotaPoolsWidget.js:QuotaPoolsWidget]` Quota pools panel. Prop: `compactHover`. Refs: `{ update({ data, minuteTick }), poolsListEl }`.
- `[QuotaPoolsWidget.js:computeQuotaPace]` `({ usedPct, resetTime, windowMs, nowMs }) -> { expectedPct, usedPct, deltaPct, paceRatio, status } | null`.
- Other QuotaPoolsWidget exports:
  - `[QuotaPoolsWidget.js:QUOTA_WINDOW_5H_MS]` and `[QuotaPoolsWidget.js:QUOTA_WINDOW_WEEKLY_MS]`: window lengths.
  - `[QuotaPoolsWidget.js:buildQuotaPoolItems]`, `[QuotaPoolsWidget.js:createPoolQuotaRow]`, `[QuotaPoolsWidget.js:syncPoolQuotaRow]` and `[QuotaPoolsWidget.js:quotaPoolRowSig]`: build, create and patch pool rows.
  - `[QuotaPoolsWidget.js:formatQuotaPaceSummary]` and `[QuotaPoolsWidget.js:formatQuotaSummaryFooter]`: text helpers.
- `[SessionHealthWidget.js:SessionHealthWidget]` Session health panel. Prop: `getCtxAgentId()`. Refs: `{ update({ data }), statusPillEl, collapseBannerEl, reasonChipsEl, hygieneChipsEl, findingsListEl }`. `[SessionHealthWidget.js:formatFindingText]` translates a finding `{ code, params }`.
- `[StepTableWidget.js:StepTableWidget]` Step table.
  - Props: `standalone`, `interactiveBadges`, `onSelectAgentScopes(scopes)`, `onVirtualHeightChange()`, `getBoundsEl()`.
  - Refs: `renderStepTable(tableSteps, cascadeId, colKeys, locale, opts)`, `syncTableHeaderColumns`, `refreshViewport`, `showAnomalyTip`, `hideAnomalyTip`, `hideTurnTip`, `setBoundsElGetter`.
  - DOM refs (used by `../../views/StepsDetailView.js`): `stepsTablePane`, `stepsTableEl`, `stepsTheadRow`, `stepsTbody`, `turnTipEl`, `anomalyTipEl`.
- `[StepTableWidget.js:formatTurnPromptText]` `(rawPrompt, { hasMedia, mediaOnly }) -> string`.

## Invariants

- `[CapsuleBarWidget.js:capsuleSlots]` Exactly 5 slots and 4 separators are pre-allocated and patched in place. Slot keys always go through `normalizeTopbarCapsuleSlots`.
- `[CapsuleBarWidget.js:CapsuleBarWidget]` The scope is always resolved with the agent id `'auto'`, whatever the inspector selection is.
- `[CapsuleBarWidget.js:buildCapsuleSlotContext]` `limitTokens = compactionLimitTokens || limitTokens || 256000`. `usedPct` is capped at 100.
- `[CapsuleBarWidget.js:patchCapsuleOdometerText]` Returns `false` (no-op) when the text and `resetKey` are unchanged. A `resetKey` change forces a full rebuild.
- `[ContextWindowWidget.js:ctxToneCls]` `usedPct >= 88` gives `tone-danger`. `usedPct >= 70` gives `tone-warn`.
- `[ContextWindowWidget.js:needsCollapse]` Agent pills collapse only when the estimated width overflows and there are more than 2 pills. The first pill is always the `auto` (follow-active) pill.
- `[ContextWindowWidget.js:ro]` The `ResizeObserver` is created only when `interactiveInspector` is true. Its callback is skipped while `isVisibleFn()` is false. It reacts only to widths above 160 px that changed by at least 6 px, and calls `update` only when `latestData.activeConversation.hasSubagents` is set.
- `[LiveActivityWidget.js:buildFallbackRunningConversations]` Returns `[]` when there is no data, or when neither the active conversation nor the aggregate is running.
- `[LiveActivityWidget.js:ensureLiveTicker]` At most one 1 s interval runs. It runs only while `isVisibleFn()` is true and timers exist.
- `[LiveActivityWidget.js:update]` When the widget is not visible, the ticker pauses and no render happens. A title click is bound only when the widget is interactive and not a preview.
- `[LiveActivityWidget.js:getSubSortRank]` Subagent rows are sorted running first, then waiting, then others, then by index.
- `[MetricMatrixWidget.js:colCount]` Column count is `clamp(metricKeys.length, 1, 4)`.
- `[QuotaPoolsWidget.js:computeQuotaPace]` Returns `null` for an invalid usage value, a non-finite or `<= 0` `windowMs`, an invalid or past reset time, or a remaining time longer than `windowMs * 1.05`. Pace status:
  - `deltaPct > 15`: `high`
  - `deltaPct > 5`: `ahead`
  - `deltaPct < -5`: `under`
  - otherwise: `on_pace`
- `[QuotaPoolsWidget.js:PACE_STYLE_MAP]` A frozen map from pace status to CSS class and i18n key.
- `[QuotaPoolsWidget.js:buildQuotaPoolItems]` Missing pools fall back to the placeholder pools `Gemini` and `Claude & GPT`. When the weekly quota is custom-local and no pool matches the active pool, the first pool is marked active.
- `[QuotaPoolsWidget.js:update]` Without a finite `minuteTick`, the tick is `Math.floor(Date.now() / 30000)` (a 30 s bucket). It also reads `settings.showQuotaPace` and `account.tierName`/`planName` for the tier badge.
- `[QuotaPoolsWidget.js:syncPoolQuotaRow]` Usage tone: `tone-warn` at 70% or more, `tone-danger` at 85% or more. The fill is capped at 100%.
- `[QuotaPoolsWidget.js:quotaPoolRowSig]` The row signature includes `minuteTick` and the locale, so countdowns re-render each tick.
- `[SessionHealthWidget.js:resolveHealthToneClass]` Status is limited to `degraded`, `warn` and `healthy`. Unknown values count as healthy.
- `[SessionHealthWidget.js:findings]` At most 5 findings are shown. They are keyed by `code:severity`.
- `[SessionHealthWidget.js:showCollapse]` The cache-collapse banner shows when `activeStreak >= 3` or `runs >= 1`.
- `[StepTableWidget.js:VIRTUAL_ROW_THRESHOLD]` The table is virtualized only when it is not standalone and has more than 80 steps. It renders `VIRTUAL_OVERSCAN_ROWS` (16) extra rows on each side.
- `[StepTableWidget.js:MAX_ROW_POOL_SIZE]` Up to 96 destroyed rows are recycled.
- `[StepTableWidget.js:getStepRowIdentity]` The row key is `${agentCascadeId || cascadeId || 'conv'}-${stepIndex}`.
- `[StepTableWidget.js:allowNewRowFade]` A row fades in only when the option is on, the table is not standalone, the key has not been seen, and the step is newer than the agent's previous maximum.
- `[StepTableWidget.js:lastRenderOptions]` `renderStepTable` returns early when the options and rows are unchanged.
- `[StepTableWidget.js:isSoleTarget]` Agent badges are clickable only with `interactiveBadges` and `onSelectAgentScopes`. A Ctrl/Meta/Shift click toggles the agent in the current scope list (when it is not `['all']`; an empty result becomes `['all']`). A plain click selects only that agent, or goes back to `['all']` if it is already the only one selected.

## Side Effects

- `[CapsuleBarWidget.js:capsuleOdometerState]` Module-level `WeakMap`, keyed by text element, that holds odometer state.
- `[ContextWindowWidget.js:setCtxAgentId]` Without the prop, clicking a pill writes `uiStore.setState({ ctxInspectorAgentId })`.
- `[LiveActivityWidget.js:uiStore]` Without `onSelectSession`, a title click on an entry whose `cascadeId` is set and is not `'current'` writes `uiStore.setState({ selectedAgentScope: 'all', ctxInspectorAgentId: 'auto' })` and calls `selectConversation(cascadeId)` without awaiting it. That call is a network request through `telemetryStore`.
- `[LiveActivityWidget.js:ensureLiveTicker]` A `setInterval` (1000 ms) updates elapsed times. It is cleared by `pauseTicker`, by `stopLiveTicker` and on cleanup.
- `[ContextWindowWidget.js:ctxCollapseTimer]` / `[LiveActivityWidget.js:clearSubExpandAnim]` `setTimeout` fallbacks (260 ms when expanding, 240 ms when collapsing) for height animations. They are cleared on cleanup.
- `[ContextWindowWidget.js:ro]` / `[StepTableWidget.js:paneResizeObs]` `ResizeObserver`s that are disconnected on cleanup.
- `[StepTableWidget.js:scrollRafId]` / `[StepTableWidget.js:calibrateRafId]` `requestAnimationFrame` throttling for scroll renders and row-height calibration. Both are cancelled on cleanup.
- `[StepTableWidget.js:activeEnterTimers]` Each entering row gets a 960 ms `setTimeout`. These timers are cleared on cleanup.
- `[StepTableWidget.js:calibrateRowHeights]` Writes `scrollTop` on its own pane to keep the scroll position anchored.
- `[StepTableWidget.js:onPaneScroll]` / `[StepTableWidget.js:onTbodyLeave]` A passive `scroll` listener on `stepsTablePane` and a `mouseleave` listener on `stepsTbody` (hides both tips). Both are removed on cleanup.
- `[QuotaPoolsWidget.js:QuotaPoolsWidget]` / `[MetricMatrixWidget.js:MetricMatrixWidget]` / `[SessionHealthWidget.js:SessionHealthWidget]` These widgets use no timers, listeners, store writes, network or storage.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs tests/quota-pools.test.mjs tests/step-anomalies.test.mjs tests/swarm-mode.test.mjs tests/cross-module-regressions.test.mjs`
