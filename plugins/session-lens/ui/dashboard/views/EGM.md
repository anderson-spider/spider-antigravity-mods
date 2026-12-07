# Dashboard Views

## Overview

The four top-level panes that `../App.js` switches between: Overview, Consumption, Steps and Settings. Each view subscribes to `telemetryStore`, `uiStore` and `i18nStore`. While the view is hidden it does not render: it marks itself dirty and redraws when it becomes visible again. Each view composes widgets, charts and controls from `../components/`. Changes to the store go only through `telemetryStore` actions and `uiStore.setState`. The Settings tabs live in a child package.

## Interface

- `[LiveOverviewView.js:LiveOverviewView]` `defineComponent` that returns `{ el, refs: { viewScrollbar, widgetHost } }`. It mounts the overview widgets with `createDynamicWidgetHost` in mode `'overview'`. The module list comes from `getVisibleOverviewModules(settings.overviewModules, surface)`.
- `[LiveOverviewView.js:CTX_CHANNEL_DEFS]` Re-exports from `ContextWindowWidget.js`. `[LiveOverviewView.js:syncPoolQuotaRow]` is one of several helpers re-exported from `QuotaPoolsWidget.js`. The others are `QUOTA_WINDOW_5H_MS`, `QUOTA_WINDOW_WEEKLY_MS`, `buildQuotaPoolItems`, `computeQuotaPace`, `createPoolQuotaRow`, `formatQuotaPaceSummary`, `formatQuotaSummaryFooter` and `quotaPoolRowSig`.
- `[ConsumptionView.js:ConsumptionView]` `defineComponent` that takes no props. Refs: `{ timeFilterSwitch, startPicker, endPicker, toolsSortSwitch, toolsListEl, viewScrollbar, breakdownPopoverEl }`.
  - `[ConsumptionView.js:getConsumptionTimeRangeOptions]` Range values: `cycle`, `today`, `24h`, `7d`, `14d`, `30d`, `all`, `custom`.
  - Renders:
    - `consumption.account` totals
    - `trendSeries` (passed to `createTrendAreaChart`)
    - `sourcesBreakdown`
    - `monthlySeries` (12 months)
    - the top-level `modelBreakdown`
    - the top-level `toolBreakdown` ("Top Tools" / "Principais Tools") sortable by Calls | Time
- `[StepsDetailView.js:StepsDetailView]` `defineComponent` that takes no props. It wraps `StepTableWidget`, `createSessionLineChart`, `createModelFitChart`, the model cards, and the "By Tool" / "Resumo por Tool" ranking card.
  - Refs: `{ stepsTableEl, stepsTheadRow, stepsTbody, turnTipEl, anomalyTipEl, anomalyFilterBarEl, modelsAnomalyStripEl, modelsListEl, toolsListEl, toolsSortSwitch, inlineScopeSelect, stepsModelSelect, stepsToolSelect, subTabSwitch, lineModelSelect, lineMetricSwitch, fitModelSelect, fitMetricSwitch, stepsScroll, modelsScroll, refreshStepTableViewport }`. `../App.js` calls `refreshStepTableViewport`, `stepsScroll` and `modelsScroll`.
  - Sub-tabs: `steps`, `models`.
  - Line metrics (`[StepsDetailView.js:getLineMetricSwitchOptions]`): `totalTokens`, `context`, `tps`, `ttft`, `cost`.
  - Fit metrics (`[StepsDetailView.js:getFitMetricSwitchOptions]`): `tps`, `ttft`, `cache`, `cost`.
- `[SettingsView.js:SettingsView]` `defineComponent`. Its sub-tabs (`[SettingsView.js:getSettingsSubTabOptions]`) are `general`, `structure` and `other`. It mounts the child tabs and the Structure tab's `thirdNavBar`. `[SettingsView.js:SHOW_ACCOUNT_TAB]` is exported as `false`.
  - Refs: `{ subNavSwitch, generalTab, structureTab, accountTab, otherTab, viewScrollbar }` (`accountTab` is always `null`), plus the aliases `multiSessionToggle` and `topbarSlotsList` from the Structure tab and `stepModelSelect` and `orchestratorIdSelect` from the Other tab. `../App.js` uses `viewScrollbar`.
- settings: [./settings/EGM.md](./settings/EGM.md). General, Structure and Other tabs, which save settings via `saveSettingsPatch`.

## Invariants

- `[LiveOverviewView.js:ensureCountdownTicker]` The 30 s countdown ticker runs only while the visible view is `overview`.
- `[LiveOverviewView.js:unsubTelemetry]` While hidden, the view defers rendering (`isDirty`). On a telemetry update while hidden, widget tickers pause unless a conversation is running. `[LiveOverviewView.js:unsubView]` Switching away from `overview` pauses the tickers whatever the running state.
- `[ConsumptionView.js:applyCustomBtn]` Custom bounds are put in order with `Math.min`/`Math.max`. The start is floored to the minute (`[ConsumptionView.js:floorToStartOfMinuteMs]`) and the end is ceiled (`[ConsumptionView.js:ceilToEndOfMinuteMs]`) before the store is updated. Picker edits stay in a local draft until the user clicks Apply.
- `[ConsumptionView.js:timeFilterSwitch]` Choosing `custom` before any custom range has been committed starts with the range from 24 h ago to now.
- `[ConsumptionView.js:renderConsumptionData]` Skips drawing when `consumption.selectedRange.key` differs from the selected range, because that data belongs to another range. `[ConsumptionView.js:isSameRenderTuple]` skips redraws when nothing relevant changed.
- `[ConsumptionView.js:prefetchedOnCurrentVisit]` Presets are prefetched at most once per visit, and only when `consumption.revision > 0`.
- `[ConsumptionView.js:partitionModelSegments]` The first model is always a main segment, whatever its share. Up to 4 more join it when their share is at least 1.5%. A single leftover tail model is promoted into the main list, so up to 6 named segments can appear, one of them under 1.5%. Two or more tail models merge into `__other__`.
- `[ConsumptionView.js:modelColorMap]` One deterministic colour map covers every panel, so a model has the same colour everywhere.
- `[StepsDetailView.js:effectiveScopes]` An empty selection, a selection containing `all`, or a selection covering every agent all become `['all']`. `[StepsDetailView.js:mergeSelectedAgentUnits]` merges steps, model breakdowns, and tool breakdowns across the selected agents. It sorts steps newest first and models by total tokens.
- `[StepsDetailView.js:applyAgentScopesSelection]` `uiStore.selectedAgentScope` is set to a single agent only when exactly one agent is selected. Otherwise it is `'all'`.
- `[StepsDetailView.js:fitLockedCascadeId]` A cascade change resets the fit lock and, after the first cascade, the scope, model, and tool filters too.
- `[StepsDetailView.js:showModels]` Charts, model cards, and the By Tool card render only on the `models` sub-tab. Clicking a tool card switches to `steps` and filters the table by that tool.
- `[StepsDetailView.js:shouldAnimateNewRows]` New rows fade in only with Modern UI on, on the `steps` sub-tab.
- `[SettingsView.js:applyActiveSubTab]` Unknown sub-tabs fall back to `general`. `[SettingsView.js:accountTab]` is hard-coded to `null`, so there is no account tab.
- `[SettingsView.js:syncActiveTab]` Tabs re-render only while `settings` is the visible view.

## Side Effects

- `[ConsumptionView.js:timeFilterSwitch]` / `[ConsumptionView.js:applyCustomBtn]` Call `selectConsumptionTimeRange` (a network GET via `telemetryStore`). `[ConsumptionView.js:prefetchConsumptionPresets]` is called without awaiting it.
- `[ConsumptionView.js:showBreakdownPopover]` Uses an uncancelled `requestAnimationFrame` to add `is-tracking`. Hover listeners stay on the view's own elements.
- `[ConsumptionView.js:hideBreakdownPopover]` A passive `scroll` listener on `viewScrollbar.el` hides the breakdown popover. Cleanup does not remove it explicitly.
- `[StepsDetailView.js:applyAgentScopesSelection]` Writes `uiStore.setState({ selectedAgentScope })`, plus `ctxInspectorAgentId: 'auto'` when the scope is `all`. `[StepsDetailView.js:subTabSwitch]` writes `stepsSubTab`, and the anomaly shortcuts write `stepsSubTab: 'steps'`.
- `[StepsDetailView.js:onModelsPaneScroll]` Adds a passive `scroll` listener that is removed on cleanup.
- `[LiveOverviewView.js:countdownTickTimer]` A `setInterval` of 30000 ms, cleared on cleanup.
- `[SettingsView.js:onUpdateModelValue]` Writes `uiStore.setState({ settingsSubTab }, { sync: true })`.
- On cleanup, every view removes its store subscriptions and destroys its child components and charts (`[StepsDetailView.js:onCleanup]`).

## Verification

- Run: `pnpm --filter session-lens test`
- Targeted, from `plugins/session-lens`: `node --test tests/consumption-bars.test.mjs tests/step-anomalies.test.mjs tests/tool-telemetry.test.mjs tests/modern-ui.test.mjs`
