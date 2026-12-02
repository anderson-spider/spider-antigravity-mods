# Dashboard Charts

## Overview

Factory-based SVG charts for the dashboard. Each factory returns `{ el, update, destroy }`. Callers push data in through `update(...)`; the charts never read stores directly. `SessionStepCharts.js` draws per-step session metrics: a line chart, plus a scatter chart with LOESS/OLS fit, a 95% confidence band, and multi-model compare. `TrendAreaChart.js` draws the consumption trend as an area chart, or as a daily heatmap for long ranges. Both files depend on sibling dashboard modules: `../../core/domPatch.js`, `../../core/formatters.js`, `../../icons/SvgIcon.js` (`SVG_NS`), and `../../i18n/index.js` (`t`, `getEffectiveLocale`).

## Interface

- `[SessionStepCharts.js:MODEL_COLOR_VARS]` Frozen list of 6 CSS custom properties (`--ctx-cached`, `--ctx-skills`, `--ctx-user-input`, `--ctx-checkpoint`, `--ctx-tool-results`, `--ctx-subagent-msg`) used as the multi-model palette.
- `[SessionStepCharts.js:getStepModelGroupKey]` `getStepModelGroupKey(step) -> string`. Returns the model group key from `baseModelLabel || modelLabel || label`, with a trailing `[自动压缩]` and a trailing effort tag (`(Max)`, `(XHigh)`, `(High)`, `(Medium)`, `(Low)`, `(Thinking)`, `(Extra Low)`, `(Tiered)`) removed, so effort variants share one group. Falls back to `baseModelShort || modelShort || shortName` without a trailing `·压缩`/`·Compact`, then to `t('fmt.unknownModel')`.
- `[SessionStepCharts.js:toChronologicalSteps]` `toChronologicalSteps(steps, isMergedAllAgents = false) -> Step[]`. Returns a sorted copy, oldest first.
- `[SessionStepCharts.js:computeLinearFit]` `computeLinearFit(ys, { minVal = 0, maxVal = Infinity, xs = null }) -> { values, slope, intercept, mean, r, r2 }` (ordinary least squares).
- `[SessionStepCharts.js:computePublicationFit]` `computePublicationFit(xs, ys, { minVal, maxVal, gridSize = 64, span = 0.5 }) -> { method: 'OLS'|'LOESS', mean, sd, slope, intercept, r, r2, sampleFits, sampleCiLow, sampleCiHigh, sampleCiHalf, grid: [{ x, fit, ciLow, ciHigh }] }`.
- `[SessionStepCharts.js:createSessionLineChart]` `createSessionLineChart() -> { el, update, destroy }`. `update({ steps = [], modelGroupKey = '__all__', modelGroupKeys = null, modelColorByGroup = null, metric = 'totalTokens', showAgentPrefix = false, displaySettings = {} }) -> { summaryBadge }`. Metrics: `totalTokens`, `context`, `tps`, `ttft`, `cost`.
- `[SessionStepCharts.js:createModelFitChart]` `createModelFitChart() -> { el, update, destroy }`. `update({ ..., metric = 'tps' }) -> { sampleCount, summaryBadge }`. Metrics: `tps`, `ttft`, `cache`, `cost`. Draws one series (all steps pooled under `'__all__'`, or the steps of the single selected model), or one series per model when two or more models are compared.
- `[TrendAreaChart.js:HEATMAP_DAYS_THRESHOLD]` `90`. A non-hourly series longer than this is drawn as a heatmap.
- `[TrendAreaChart.js:createTrendAreaChart]` `createTrendAreaChart() -> { el, update(series = []), destroy }`. Slot fields read: `startMs`, `endMs`, `granularity`, `label`, `fullLabel`, `tokens`, `calls`, `costUsd`, `inputTokens`, `cacheReadTokens`, `outputTokens`, `modelSegments[{ key, label, color, tokText, pctText, isOther }]`.

## Invariants

- `[SessionStepCharts.js:toChronologicalSteps]` Non-array or empty input returns `[]`, and the input is never mutated. Merged mode sorts by `createdAtMs`, then `agentIndex`, then `stepIndex`. Otherwise it sorts by `stepIndex`, then `createdAtMs`.
- `[SessionStepCharts.js:computeLinearFit]` `n = 0` returns all zeros. `n = 1` returns a clamped constant with slope 0. `xs` is used only when its length equals `n`. Slope is 0 when `sxx <= 1e-12`. Fitted values are clamped to `[minVal, maxVal]`.
- `[SessionStepCharts.js:computePublicationFit]` `n <= 5` uses OLS with a Student-t confidence interval (`tCritical95`). `n >= 6` uses LOESS with tricube weights and `max(5, min(n, ceil(span*n)))` neighbours. Slope, intercept and r always come from OLS. `r2` is the OLS `r*r` in OLS mode, but in LOESS mode it is `1 - SSE/SST` of the clamped LOESS fit (`r2Loess`, clamped to `[0, 1]`). `fit`, `ciLow`, `ciHigh` and `sampleFits` are clamped to `[minVal, maxVal]`; `sampleCiHalf` is the unclamped half-width. In LOESS mode `r2` is 1 when the samples have no variance.
- `[SessionStepCharts.js:precomputedGridEval]` When `n > 200` and `xs` is sorted ascending, LOESS is evaluated only at the `M` grid points, and per-sample fits and leverages are linearly interpolated from them.
- `[SessionStepCharts.js:evalLoessPoint]` If the weight sum is `<= 1e-12`, the point falls back to the OLS prediction.
- `[SessionStepCharts.js:isMultiCompare]` Multi-series compare happens only when the data is not pooled and there are at least 2 keys. Any `'__all__'` key pools all steps.
- `[SessionStepCharts.js:update]` Validity rules for a step:
  - `tps` needs a non-compaction step with finite `tokPerSec > 0`.
  - `ttft` needs a non-compaction step with `ttftSec >= 0`.
  - `cost` needs a present, finite `costUsd` (`isPresentNumber` from `shared/telemetry-display-rules.mjs`), so an unpriced step (`costUsd: null`) is invalid instead of counting as `$0`. The line chart clamps negative values to 0; the fit chart also requires `costUsd >= 0`.
  - `cache` (fit chart only) needs a non-compaction step with finite `cacheHitPct >= 0`.
  - Line chart: invalid steps are left out of the line and area paths but keep their x position and stay hoverable (the tooltip shows `t('chart.step.excluded')`). In single-series mode each one also gets an `is-skipped` dot at the baseline, only when there are `<= 64` points. Multi-compare draws nothing for them.
  - Fit chart: invalid steps are skipped.
- `[SessionStepCharts.js:lastSig]` The SVG, axes and legend are rebuilt only when the signature changes. The signature covers locale, view width, metric, keys, colours and per-point values, plus each series' display label in the fit chart's multi-compare mode. A resize clears it.
- `[SessionStepCharts.js:showOlsRef]` In the fit chart, a confidence band needs at least 3 samples in its series. The OLS reference line and its legend entry appear only in single-series mode with at least 6 samples; multi-compare never draws it.
- `[SessionStepCharts.js:globalX]` Fit-chart x is `stepIndex` (or the position + 1 when `showAgentPrefix` is set), forced strictly increasing; invalid steps still advance it. `[SessionStepCharts.js:reusePublicationFit]` Fits are cached per series key and reused while `xs` and `ys` are unchanged.
- `[SessionStepCharts.js:binCounts]` Above 200 samples, normal scatter dots are binned (at most 6 per bin). Anomaly dots are never deduplicated.
- `[SessionStepCharts.js:syncViewWidth]` A measured width is used only when it is `>= 160` px. `[TrendAreaChart.js:syncViewWidth]` applies the same floor.
- `[TrendAreaChart.js:useHeatmap]` Heatmap mode is used when the series is not hourly and has more than `HEATMAP_DAYS_THRESHOLD` slots. A series is hourly when `slots[0].granularity === 'hour'` or its label contains `:`.
- `[TrendAreaChart.js:update]` An empty or non-array series renders 4 zero-valued placeholder slots.
- `[TrendAreaChart.js:lastRenderSig]` Paths, ticks, dots and heatmap cells are rebuilt only when the render signature changes.
- `[TrendAreaChart.js:safeSlotTokens]` Token values that are non-finite or `<= 0` count as 0.
- `[TrendAreaChart.js:computeHeatmapThresholds]` Heatmap levels come from quartiles of the non-zero values. With fewer than 4 values, it uses 25/50/75% of the maximum. `[TrendAreaChart.js:resolveHeatmapLevel]` maps tokens to levels 0..4.
- `[TrendAreaChart.js:firstDow]` Heatmap rows start on Monday (`(getDay() + 6) % 7`).
- `[TrendAreaChart.js:dotsGroup]` Point dots are drawn only for series of `<= 36` points, and only for slots with tokens.

## Side Effects

- `[SessionStepCharts.js:sessionChartUid]` Module-level counter. `createSessionLineChart` increments it to build a document-unique SVG gradient id (`sstep-line-grad-N`).
- `[TrendAreaChart.js:chartUidCounter]` Module-level counter. Each `createTrendAreaChart` call increments it to build a unique gradient id (`[TrendAreaChart.js:gradId]`).
- `[SessionStepCharts.js:resizeObs]` / `[TrendAreaChart.js:resizeObs]` A `ResizeObserver` on the plot stage re-renders when the width changes (`TrendAreaChart` skips this in heatmap mode). When `ResizeObserver` is missing, a window `resize` listener (`onWinResize`) is used instead. `destroy()` disconnects the observer and removes the window listener.
- `[SessionStepCharts.js:showHoverAt]` Forces a reflow and schedules `window.requestAnimationFrame` to add the `is-tracking` class to the tooltip. `[TrendAreaChart.js:armTooltipTracking]` does the same and cancels its frame on `destroy()`.
- `[TrendAreaChart.js:update]` In heatmap mode, each rebuild (render signature change) schedules an uncancelled `requestAnimationFrame` that scrolls the heatmap to the newest column.
- `[TrendAreaChart.js:handleHeatmapWheel]` A wheel listener on the heatmap scroller turns mostly vertical wheel motion (`|deltaY| > |deltaX|`) into horizontal scroll. It acts only in heatmap mode with more than 2 px of horizontal overflow, and calls `preventDefault()` only when `scrollLeft` actually changes, so the event is not prevented at the scroll edges.
- `[TrendAreaChart.js:destroy]` `destroy()` leaves the pointer listeners in place: `mousemove`/`mouseleave` on the plot stage (`handlePointerMove`, `clearHover`), `mouseover`/`mousemove`/`click`/`mouseleave` on the heatmap grid (`handleHeatmapPointer`, `clearHover`), and the `wheel` listener. They are released together with the element.
- `[SessionStepCharts.js:destroy]` `destroy()` leaves the `mousemove`/`mouseleave` listeners on the chart's own elements in place. They are released together with the element.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs tests/consumption-bars.test.mjs tests/step-anomalies.test.mjs tests/cross-module-regressions.test.mjs`
- Syntax and bundle: `pnpm --filter usage-monitor typecheck` and `pnpm --filter usage-monitor build:ui`
