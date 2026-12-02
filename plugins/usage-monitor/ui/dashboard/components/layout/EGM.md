# Dashboard Layout

## Overview

`TopSessionHeader.js` is the dashboard's top session bar. It holds:

- the conversation selector (`../ui/CustomSelect.js`)
- the sync status tag
- the forced-refresh button
- the remote (SSH) endpoint badge

It is the only component in `components/` that subscribes to stores directly. It is not the only one that calls telemetry actions: `../widgets/LiveActivityWidget.js` also writes `uiStore` and calls `selectConversation` from its title-click fallback.

## Interface

- `[TopSessionHeader.js:TopSessionHeader]` `defineComponent` named `'TopSessionHeader'` that takes no props. It returns `{ el: header.top-session-stack, refs: { convSelect, statusTag, refreshBtn } }`.
- `[TopSessionHeader.js:unsubTelemetry]` Subscribes to the `telemetryStore` slice `{ selectedConversationId, hostRouteConversationId, syncState, telemetry }`.
- `[TopSessionHeader.js:unsubI18n]` Subscribes to the `i18nStore` locale. `[TopSessionHeader.js:unsubVisibility]` subscribes to the `uiStore` `monitorVisible` flag.
- `[TopSessionHeader.js:renderHeaderState]` Reads `telemetry.endpoint { isRemote, label }`, `activeConversation`, `conversations[]` and `quotas.meta`.
- Dependencies: `../../store/telemetryStore.js` (`fetchTelemetry`, `selectConversation`, `resolveHostRouteMatch`, `telemetryStore`, formatter re-exports), `../../store/uiStore.js`, `../../i18n/index.js` (`i18nStore`, `t`), `../../core/component.js` (`defineComponent`), `../../core/domPatch.js`, `../ui/CustomSelect.js` and `../../icons/SvgIcon.js`.

## Invariants

- `[TopSessionHeader.js:renderHeaderState]` Does nothing while `uiStore` `monitorVisible` is falsy.
- `[TopSessionHeader.js:isSyncing]` Status precedence is syncing > synced > error > running > quotaStale > live. The refresh button is disabled and spins only while `syncState === 'syncing'`.
- `[TopSessionHeader.js:isRemoteEndpoint]` The SSH badge appears only when `endpoint.isRemote` is set.
- `[TopSessionHeader.js:lockedId]` If the selected conversation is missing from `conversations`, it is inserted at index 1 so the selector can still show it.
- `[TopSessionHeader.js:defaultOptLabel]` The label of the empty-value option depends on what is available: the current host window, then the latest named conversation, then "follow latest".
- `[TopSessionHeader.js:syncSessionScopeOnCascadeChange]` A host child route sets the agent scope once per route (deduplicated through `lastAppliedHostChildRouteId`). Leaving a child route or changing the cascade resets the scope to `'all'`/`'auto'`. `uiStore` is written only when a value actually differs.
- `[TopSessionHeader.js:runSuffix]` The running-agent suffix appears only when `hasSubagents` is true and some agent is running.

## Side Effects

- `[TopSessionHeader.js:onUpdateModelValue]` Choosing a conversation writes `uiStore.setState({ selectedAgentScope: 'all', ctxInspectorAgentId: 'auto' })`, then calls `selectConversation(nextConvId)` without awaiting it. That call is a network request through `telemetryStore`.
- `[TopSessionHeader.js:refreshBtn]` Clicking calls `fetchTelemetry({ force: true })`.
- `[TopSessionHeader.js:syncSessionScopeOnCascadeChange]` Writes `selectedAgentScope` and `ctxInspectorAgentId` to `uiStore`.
- `[TopSessionHeader.js:onCleanup]` Removes all three store subscriptions and destroys `convSelect`.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/swarm-mode.test.mjs tests/cross-module-regressions.test.mjs`
