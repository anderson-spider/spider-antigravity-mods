# Settings View Tabs

## Overview

The three tabs that `../SettingsView.js` mounts:

- General: language, accent, font scale and Modern UI, plus the pricing cloud-sync status.
- Structure: top capsule bar slots, overview modules and metrics, step-table columns, with live previews.
- Other: model display modes, cache rebuild and reset of all settings, plus a static About & Credits panel (`settings.oth.aboutTitle`, `aboutUpstream`, `aboutLicense`).

Every change goes through `saveSettingsPatch` in `../../store/telemetryStore.js`. The tabs normalize values with `../../core/appearance.js`, `../../i18n/index.js` and the external `shared/settings-normalization.mjs` before saving.

## Interface

- `[SettingsGeneralTab.js:SettingsGeneralTab]` `defineComponent`.
  - Prop: `onLayoutChange()`.
  - Refs: `languageSwitch`, `themeColorPicker`, `fontScaleSwitch`, `modernUiSwitch`, `renderSettings(settings)`, `renderCloudStatus(cs)`, `refreshLabels()`.
  - Edits `language`, `themeAccent`, `fontScale` and `modernUi`.
- `[SettingsOtherTab.js:SettingsOtherTab]` `defineComponent`. Takes no props.
  - Refs: `stepModelSelect`, `orchestratorIdSelect`, `rebuildCacheBtn`, `resetAllBtn`, `renderSettings`, `refreshLabels`.
  - Edits `modelDisplayMode` (with the derived `showUpstreamModel`) and `orchestratorIdMode`.
- `[SettingsStructureTab.js:SettingsStructureTab]` `defineComponent`.
  - Prop: `onLayoutChange()`.
  - Subscribes to `uiStore` (`activeView`, `settingsSubTab`, `settingsStructureTab`).
  - Edits:
    - Capsule bar: `enableCliStatusLine`, `showTopbarMultiSession`, `topbarCapsuleSlots`.
    - Overview: `overviewModules`, `overviewMetrics`, `showQuotaPace`.
    - Step table: `showStepTurnRail`, `showStepAgentBadge`, `showStepSpeedColor`, `stepTokenComboFormat`, `stepTableColumns`.
  - Refs: `thirdNavBar`, `capsulePreviewWidget`, `overviewPreviewHost`, `stepTablePreview`, the toggles (`multiSessionToggle`, `cliCapsuleToggle`, `quotaPaceToggle`, `stepTurnRailToggle`, `stepAgentBadgeToggle`, `stepSpeedColorToggle`), the lists (`topbarSlotsList`, `overviewModulesList`, `overviewMetricsList`, `stepColumnsList`), the sections (`mountSection`, `overviewSection`, `stepsSection`), `renderSettings(settings)` and `refreshLabels()`. `../SettingsView.js` calls `renderSettings` and `refreshLabels`.
- `[SettingsStructureTab.js:thirdNavBar]` Returned in `refs` but not added to the tab's root. The parent must mount it (`SettingsView.js` does).
- `[SettingsStructureTab.js:STRUCTURE_THIRD_TABS]` Third-level tabs: `mount`, `overview`, `steps`.

## Invariants

- `[SettingsGeneralTab.js:appearanceSaveSeq]` Only the latest appearance save may show the saved or failed status.
- `[SettingsGeneralTab.js:renderSettings]` On save failure, the tab re-renders its controls from the last known settings. The tab itself does not revert the language or appearance it already applied to the document. When telemetry settings exist, the `saveSettingsPatch` rollback changes `telemetry.settings`, and `syncDocAppearance` in `../../main.js` then reapplies the previous language and appearance.
- `[SettingsGeneralTab.js:renderCloudStatus]` Fallbacks:
  - A missing `currentPluginVersion` shows `—` instead of a version.
  - `installMode` `'git'` shows `Git`; anything else shows `ZIP`.
- `[SettingsOtherTab.js:resetConfirmArmed]` Reset needs two clicks. The first arms it, and a 3000 ms timer disarms it again.
- `[SettingsOtherTab.js:isRebuilding]` / `[SettingsOtherTab.js:isResetting]` Re-entry guards keep the maintenance buttons disabled while the action runs.
- `[SettingsStructureTab.js:normalizeStructureTabKey]` Any tab key other than `overview` or `steps` becomes `mount`.
- `[SettingsStructureTab.js:EditableSlotList]` List limits:
  - capsule slots: 1 to 5
  - overview modules: 1 to `max(OVERVIEW_MODULE_KEYS.length, 5)`
  - metrics: 1 to 4
  - step columns: 2 to 14
- `[SettingsStructureTab.js:normalizeTopbarCapsuleSlots]` Lists are normalized before a draft or a save.
- `[SettingsStructureTab.js:commitStepTokenComboInput]` A non-empty custom token format puts a `tokens_custom` column in place, replacing the first combo column or appending one. Typing only updates the preview; the value is saved on `change`.
- `[SettingsStructureTab.js:isStructureVisible]` Previews refresh only while the Settings > Structure > matching pane is visible.
- `[SettingsStructureTab.js:isSameList]` Only decides whether the reset button is enabled. It never skips a save.

## Side Effects

- `[SettingsGeneralTab.js:saveSettingsPatch]` Passes one-key patches: `{ language }`, `{ themeAccent }`, `{ fontScale }` or `{ modernUi }`. The request is a network POST via `telemetryStore`, which mirrors `modernUi` into `experimentalModernUi`, so that body carries both keys.
- `[SettingsGeneralTab.js:setI18nLanguage]` Changes the locale before the save completes. `[SettingsGeneralTab.js:applyAppearanceToRoot]` applies the Modern UI change to `document.documentElement` before the save.
- `[SettingsGeneralTab.js:onLayoutChange]` Called after a successful `fontScale` or `modernUi` save.
- `[SettingsOtherTab.js:saveSettingsPatch]` Sends `{ modelDisplayMode, showUpstreamModel }` and `{ orchestratorIdMode }`.
- `[SettingsOtherTab.js:rebuildTrajectoryCache]` / `[SettingsOtherTab.js:resetAllSettings]` Call store actions that send network POSTs. After a reset, the tab calls `setI18nLanguage` with the returned language.
- `[SettingsStructureTab.js:persistStructurePatch]` Awaits `saveSettingsPatch`, shows the saved or failed status on the section (1500 or 2500 ms), and re-renders the last known settings on failure. Its callers invoke it with `void` and do not wait. Each section's reset saves all of its keys.
- `[SettingsStructureTab.js:uiStore]` Third-tab navigation writes `uiStore.setState({ settingsStructureTab })`.
- Timers: `[SettingsGeneralTab.js:appearanceTimer]`, `[SettingsOtherTab.js:resetConfirmTimer]` and the status-feedback timers `[SettingsOtherTab.js:modelTimer]` (1500 or 2500 ms) and `[SettingsOtherTab.js:maintTimer]` (2800 or 3000 ms) are `setTimeout`s. Every tab clears its timers and destroys its child controls and previews on cleanup.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs tests/cross-module-regressions.test.mjs`
