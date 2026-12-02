# Dashboard UI Primitives

## Overview

Reusable controls built on `../../core/component.js` and `../../core/domPatch.js`:

- dropdown select
- segmented control
- pill navigation
- number input
- date-time picker
- custom scrollbar
- context and token segment bars

Controls report value changes through `emit('update:modelValue', value)`. `defineComponent` routes that to the `onUpdateModelValue` and `onChange` props. None of these controls reads or writes stores, and none accesses the network or storage.

## Interface

- `[CustomSelect.js:CustomSelect]` Select control.
  - Props: `options[{ value, label, meta, disabled }]`, `modelValue`, `multiple`, `allValue`, `collapseAll`, `icon`, `className`, `placeholder`, `multiUnit`.
  - Emits `update:modelValue`.
  - Refs: `{ triggerBtn, triggerLabel, menuEl }`. Methods: `{ close }`.
- `[SegmentedControl.js:SegmentedControl]` Segmented control.
  - Props: `options[{ value, label }]`, `modelValue`, `ariaLabel`.
  - Emits `update:modelValue`.
  - Refs: `{ gliderEl, refreshGlider }`.
  - Known gap: setup also returns a top-level `getValue`, but `defineComponent` exposes only `name`, `el`, `refs`, `setProps`, `setValue`, `destroy` and `methods`, so `getValue` is not reachable on the instance.
- `[TopLongPillNav.js:TopLongPillNav]` Pill navigation.
  - Props: `items[{ value, label, icon, badge }]`, `modelValue`.
  - Emits `update:modelValue` without updating its own `modelValue`.
  - Refs: `{ glider, tabButtons }`.
  - Known gap: the same top-level `getValue` is returned by setup but dropped by `defineComponent`.
- `[CustomNumberInput.js:CustomNumberInput]` Number input.
  - Props: `min`, `max`, `precision`, `step`, `modelValue`, `ariaLabel`.
  - Emits `update:modelValue`. Methods: `{ commit }`. Refs: `{ decBtn, incBtn, textField }`.
- `[CustomDateTimePicker.js:CustomDateTimePicker]` Date-time picker.
  - Prop: `modelValue` (epoch ms; falls back to `Date.now()`).
  - Emits `update:modelValue` with epoch ms without updating its own `modelValue`, so the parent must send the value back.
  - Refs: `{ triggerBtn, triggerText, popoverEl, daysGrid, hourValSpan, minValSpan }`.
- `[CustomScrollbar.js:CustomScrollbar]` Scrollbar wrapper.
  - Props: `contentEl` (wrapped, or a new `div`), `className`.
  - Methods: `{ refresh }`. Refs: `{ contentEl, railEl, thumbEl }`.
- `[ContextSegmentMeter.js:ContextSegmentMeter]` Context usage meter.
  - Prop: `context` (10 `*Tokens` channels, `compactionLimitTokens`/`limitTokens`, `compactionUsedPct`/`usedPct`).
  - Draws an ordered usage bar. Refs: `{ segments }` (the 10 slot nodes).
- `[FourSegmentBar.js:createFourSegmentBar]` Plain factory (not `defineComponent`).
  - Returns `{ el, update({ inputTokens, cacheReadTokens, responseTokens, thinkingTokens, scaleRatio }) }`.

## Invariants

- `[CustomSelect.js:normalizeMultiSelection]` Multi-select values are deduplicated, non-empty strings limited to known options. An empty selection, or one that contains `allValue`, becomes `[allValue]`.
- `[CustomSelect.js:chooseOption]` Disabled options are ignored unless already selected. Single mode closes the menu and emits only when the value changed. Multi mode with `collapseAll` collapses a full selection to `[allValue]`.
- `[CustomSelect.js:handleKeydown]` `ArrowUp`/`ArrowDown` open the menu or wrap the focus. `Enter` chooses. In multi mode, `Space` also chooses while the menu is open. `Escape` closes.
- `[SegmentedControl.js:selectValue]` Emits only when the value changes. Arrow keys wrap around the options and move focus.
- `[TopLongPillNav.js:selectValue]` Emits only when the value differs. The active tab changes only after the parent sends back a new `modelValue`.
- `[TopLongPillNav.js:tabButtons]` `ArrowLeft`/`ArrowRight` wrap around the items. `Home`/`End` select the first/last item. Each key also moves focus to the new tab.
- `[TopLongPillNav.js:syncTabs]` Uses a roving tabindex. `--pill-count = max(1, items.length)`. A badge is shown only when it is not `undefined`, `null` or `''`.
- `[CustomNumberInput.js:clampValue]` Values are clamped to `[min, max]` and rounded to `precision` (an integer when `precision` is 0). Non-finite input falls back to the current value.
- `[CustomNumberInput.js:applyStep]` `step` defaults to 1. Shift multiplies it by 10. Emits only when the value changes.
- `[CustomDateTimePicker.js:buildCalendarDays]` The grid always has 42 cells, starting on Monday.
- `[CustomDateTimePicker.js:adjustTime]` The hour stepper moves by 1 and the minute stepper by 5.
- `[CustomDateTimePicker.js:handleDocClick]` Closes the popover only for clicks outside the root element.
- `[CustomScrollbar.js:syncThumb]` The rail is inactive when the overflow is `<= 1` px. The thumb is at least 24 px tall. The scroll ratio is clamped to `[0, 1]`.
- `[ContextSegmentMeter.js:syncMeter]` `limit = max(1, compactionLimitTokens || limitTokens || 256000)`. Each segment percentage is capped at 100. Segments are sorted by value, descending, and only non-zero segments are active.
- `[ContextSegmentMeter.js:slotEls]` The 10 slot nodes are never moved. Order changes rewrite each slot's class, width and title, which keeps CSS transitions working.
- `[FourSegmentBar.js:update]` `scaleRatio` is clamped to `[0, 1]` (non-finite becomes 1). When the sum or the ratio is `<= 0`, every width is zero.

## Side Effects

- `[CustomSelect.js:handleDocClick]` / `[CustomDateTimePicker.js:handleDocClick]` Add a capture-phase `click` listener on `document` during setup. It is removed on cleanup.
- `[CustomSelect.js:setRepositionListeners]` / `[CustomDateTimePicker.js:setRepositionListeners]` While open, add a window `resize` listener and a capture-phase `scroll` listener. They are removed on close and on cleanup. Popups stay inside the component root and are positioned with `positionAnchoredPopup`.
- `[CustomScrollbar.js:onDocMouseUp]` Thumb dragging adds `mousemove`/`mouseup` listeners on `document`. They are removed on mouseup and on cleanup.
- `[CustomScrollbar.js:onContentScroll]` A passive `scroll` listener on `contentEl` (which may be caller-supplied) and a `mouseenter` listener on the host (`syncThumb`). Both are removed on cleanup.
- `[CustomScrollbar.js:thumbEl]` / `[CustomScrollbar.js:railEl]` `mousedown` listeners on the thumb and the rail are never removed. They are released together with the element.
- `[CustomScrollbar.js:resizeObserver]` A `ResizeObserver` watches the host and content elements and is disconnected on cleanup. `[CustomScrollbar.js:scrollRafId]` is a `requestAnimationFrame` handle that is cancelled on cleanup. `[CustomScrollbar.js:pendingSync]` is a microtask that is not cancelled.
- `[CustomScrollbar.js:contentEl]` Adds the `custom-scroll-content` class to a caller-supplied element and never removes it.
- `[SegmentedControl.js:resizeObs]` A `ResizeObserver` on the root and the active button, disconnected on cleanup. `[SegmentedControl.js:readyRafId]` is a `requestAnimationFrame` handle that is cancelled on cleanup.
- `[SegmentedControl.js:selectValue]` / `[TopLongPillNav.js:tabButtons]` Keyboard navigation moves document focus with `.focus()`.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs tests/consumption-bars.test.mjs tests/step-anomalies.test.mjs`
