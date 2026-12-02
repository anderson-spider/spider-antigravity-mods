# Dashboard Settings Components

## Overview

Building blocks for the Settings view tabs (`../../views/settings/`):

- a collapsible section
- a drag-sortable slot list
- the accent colour picker
- a mock telemetry builder that powers the live structure previews

The components report changes only through prop callbacks. They do not call stores or the network.

## Interface

- `[CollapsibleSection.js:CollapsibleSection]` `defineComponent`.
  - Props: `collapsible`, `defaultExpanded`, `icon`, `title`, `badgeText`, `resetLabel`, `resetDisabled`, `children`.
  - Callbacks: `onToggle(expanded)`, `onReset()`.
  - Refs: `setExpanded`, `setTitle`, `setBadge`, `setResetLabel`, `setResetDisabled`, `showStatus`, `isExpanded`. DOM refs: `triggerBtn`, `bodyEl`, `resetBtn`, `badgeEl`, `statusTextEl`.
- `[EditableSlotList.js:EditableSlotList]` `defineComponent`.
  - Props: `minItems`, `maxItems`, `items`, `options[{ value, ... }]`, `emptyHintText`, `addBtnTextFn(count, max)`.
  - Callbacks: `onPreview(items)`, `onChange(items)`.
  - Refs: `setProps(next)`, `getItems()` (returns a copy), `getSelects()`. DOM refs: `listEl`, `addBtn`, `emptyEl`.
- `[ThemeColorPicker.js:ThemeColorPicker]` `defineComponent`.
  - Prop: `modelValue` (accent key).
  - Callback: `onUpdateModelValue(key)`.
  - Refs: `setValue`, `refreshLabels`, `getValue`. DOM refs: `hostBtn`, `swatchEntries`.
- `[structurePreviewMock.js:buildStructurePreviewTelemetry]` `buildStructurePreviewTelemetry(baseSettings = {}, draftOverrides = {}) -> { settings, account, quotas: { meta, activePool, pools, weekly }, runningConversations[], activeConversation }`. Builds mock telemetry for the settings previews.

## Invariants

- `[CollapsibleSection.js:isCollapsible]` A section is collapsible unless `collapsible === false`. A static section is always expanded. `[CollapsibleSection.js:setExpanded]` does nothing on static sections.
- `[CollapsibleSection.js:resetBtn]` The reset button exists only when `onReset` is a function. Its click calls `stopPropagation()` before `onReset()`.
- `[CollapsibleSection.js:showStatus]` `autoClearMs` defaults to 1500. Any pending clear timer is cancelled first.
- `[EditableSlotList.js:minItems]` `minItems = max(0, minItems ?? 1)` and `maxItems = max(minItems, maxItems ?? 5)`.
- `[EditableSlotList.js:addBtn]` Add appends the first unused option. It does nothing at `maxItems` or when no unused option is left. `[EditableSlotList.js:removeBtn]` does nothing at `minItems`.
- `[EditableSlotList.js:onUpdateModelValue]` A row's select ignores values that are empty, unchanged or already used by another row. `[EditableSlotList.js:syncRows]` marks options used by other rows as disabled.
- `[EditableSlotList.js:emitChange]` Every add, remove, move-button or select change goes through `emitChange`, which calls `onPreview` and then `onChange`.
- `[EditableSlotList.js:upBtn]` / `[EditableSlotList.js:downBtn]` The up/down buttons swap a row with its neighbour. They do nothing on the first or last row.
- `[EditableSlotList.js:startPointerDrag]` A drag never starts with 1 item or fewer, or with a non-primary mouse button.
- `[EditableSlotList.js:onPointerMove]` Drag reordering starts after 4 px of vertical movement and calls `onPreview` only when the target row index changes.
- `[EditableSlotList.js:onPointerUp]` Calls `onPreview` and then `onChange` only if the list actually changed (`areSlotListsEqual`).
- `[EditableSlotList.js:teardownActiveDrag]` On `pointercancel` or `Escape`, the original order is restored. `onPreview` is called only if the drag had moved and the order changed; `onChange` is never called.
- `[EditableSlotList.js:setProps]` `next.items` is ignored while a drag is active.
- `[ThemeColorPicker.js:normalizeClientThemeAccent]` Every incoming key is normalized through `../../core/appearance.js`. `[ThemeColorPicker.js:selectAccent]` calls `onUpdateModelValue` only on a real change. `setValue` updates the picker without calling it.
- `[ThemeColorPicker.js:swatchPresets]` The swatches are `THEME_ACCENT_PRESETS` without `host`. The `host` option is rendered as a separate button.
- `[structurePreviewMock.js:mergedSettings]` `draftOverrides` are spread last, so they override `baseSettings`.
- `[EditableSlotList.js:setProps]` None of these components returns `onPropsChange`, so the instance-level `setProps`/`setValue` from `defineComponent` only mutate `props`. Replaced callbacks (`onChange`, `onPreview`, `onToggle`, `onReset`, `onUpdateModelValue`) take effect because they are read at call time, but value props (`items`, `options`, `modelValue`, `title`, `badgeText`) are read once at setup. Update those through the refs setters (`refs.setProps`, `refs.setValue`, `refs.setTitle`, `refs.setBadge`).
- `[CollapsibleSection.js:resetBtn]` The reset button starts disabled unless `resetDisabled === false`. `[CollapsibleSection.js:onToggle]` fires only on trigger clicks, after the state flips; `setExpanded` never calls it.

## Side Effects

- `[CollapsibleSection.js:statusTimer]` Starts a `setTimeout` that clears the status text. It is cleared on cleanup.
- `[EditableSlotList.js:docTarget]` A drag adds `pointermove`, `pointerup`, `pointercancel` and `keydown` listeners on `document`. `[EditableSlotList.js:cleanupListeners]` removes them when the drag ends and on cleanup.
- `[EditableSlotList.js:onCleanup]` Destroys every pooled `CustomSelect` instance.
- `[structurePreviewMock.js:anchorMinMs]` Reads `Date.now()` and the active locale (through `t`), so the mock output depends on the clock and the language. There is no storage, network access or module-level state.
- `[ThemeColorPicker.js:ThemeColorPicker]` None beyond the `onUpdateModelValue` callback.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/cross-module-regressions.test.mjs tests/modern-ui.test.mjs`
