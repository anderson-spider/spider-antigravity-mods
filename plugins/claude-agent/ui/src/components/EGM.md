# Claude Agent UI Components

## Overview

React 19 components for the Claude Agent MCP App, which runs in the Google Antigravity side pane (`aux_pane`).

`App` is the stateful root. It does the following:

- Gets its first `BootstrapPayload` from the host tool result.
- Long-polls the server through `ServerBridge`.
- Runs the reply-to-chat delivery protocol: claim, then `sendMessage`, then ack, with release on failure.
- Renders the presentational children: `SessionSidebar`, `ChatThread`, `SessionControlBar`, `DiagnosticsPanel`, and the `Icons` set.

The UI watches sessions and controls them, but it does not compose prompts. Prompts start from the model-visible `claude_open` tool. `App` sends `claude_ui_prompt` only with `action: 'cancel'`.

## Interface

- `[App.tsx:App]`: the root component, with no props. It calls `useApp` with `appInfo {name: 'claude-agent-ui', version: __PLUGIN_VERSION__}` (falling back to `'0.0.0-dev'`) and applies host theming with `useHostStyles(app, app.getHostContext())`. On a host connection error or a bootstrap error it renders only a `fatal-state` message. Otherwise it renders all of these:
  - The sidebar, or a drawer in narrow layouts.
  - A header with the cwd chip, a touched-files popover, and archive, restore, and delete actions.
  - Alert bars.
  - `ChatThread` and `SessionControlBar` when a session is active.
  - `DiagnosticsPanel` and a toast stack.
  - A welcome or empty state when no session is active.
- `[App.tsx:App/onAppCreated]`: initial data comes from `app.ontoolresult`. `structuredContent` becomes the `BootstrapPayload`. An `isError` result becomes `bootstrapError`.
- `[App.tsx:NARROW_BREAKPOINT]`: `720` px. `[App.tsx:TOUCHED_FILES_POPOVER_ID]`: `'touched-files-popover'`.
- `[ChatThread.tsx:ChatThread]`: renders one session's timeline. Props (`[ChatThread.tsx:ChatThreadProps]`):
  - `session: SessionSnapshot`
  - `hasEarlierItems?`
  - `loadingEarlier?`
  - `onLoadEarlier?: () => void`
  - `onOpenFile: (absPath) => void`
  - `onOpenLink: (url) => void`
  - `onResolvePermission: (requestId, outcome: 'selected' | 'cancelled', optionId?) => void`
  - `permissionBusyId: string | null`

  Internal subcomponents: `PlanBanner`, `DiffBlock`, `PromptDispatch`, `ThoughtBlock`, `ToolRowDetails`, `ToolActivityGroup`, `ToolCallCard`, `PermissionCard`.
- `[DiagnosticsPanel.tsx:DiagnosticsPanel]`: a modal `<dialog>` that shows ACP diagnostics: status, binary source, command, agent info, `lastError`, auth methods, and the stderr tail. Props (`[DiagnosticsPanel.tsx:DiagnosticsPanelProps]`): `open`, `diagnostics: DiagnosticsInfo`, `busy`, `onReconnect()`, `onAuthenticate(methodId)`, `onClose()`.
- `[SessionControlBar.tsx:SessionControlBar]`: a footer with these parts:
  - A status chip and an Auto-reply chip.
  - An options popover with mode, model, and config selects, plus "Save as default".
  - A context-usage meter.
  - Attach, To Chat, and Stop buttons.

  Props (`[SessionControlBar.tsx:SessionControlBarProps]`):
  - `session`
  - `preferences?`
  - `busy`
  - `canMessage`
  - `canUpdateContext`
  - `onCancel()`
  - `onSetMode(modeId)`
  - `onSetModel(modelId)`
  - `onSetConfig(configId, value)`
  - `onSaveDefaults(modeId, modelId?, effort?)`
  - `onAttachContext()`
  - `onSendToHostChat()`
- `[SessionSidebar.tsx:SessionSidebar]`: a session list with a filter input and a collapsible Archived section. Each item has select, archive or unarchive, and delete actions. Props (`[SessionSidebar.tsx:SessionSidebarProps]`):
  - `sessions`
  - `activeSessionId`
  - `confirmDeleteSessionId`
  - `searchQuery`
  - `onSearchChange`
  - `onSelectSession`
  - `onArchiveSession(id, archived)`
  - `onDeleteSession`
  - `onOpenSettings`
  - `diagStatus`
- `[Icons.tsx:ClaudeMark]` and the other exported icons: `StopIcon`, `FolderIcon`, `FileIcon`, `ChevronDownIcon`, `RefreshIcon`, `SidebarIcon`, `CloseIcon`, `TrashIcon`, `ArchiveIcon`, `UnarchiveIcon`, `ShieldIcon`, `ArrowUpRightIcon`, `ArrowDownIcon`, `SlidersIcon`, `SettingsIcon`. They are stateless inline SVGs. They take `IconProps {size?, className?}` and use `currentColor`. Only `ClaudeMark` applies `className`; the other icons ignore it. They are decorative: `[Icons.tsx:svgDecorative]` sets `aria-hidden` and turns off `focusable`.

## Invariants

### Polling (`[App.tsx:App (long-poll effect)]`)

- Exactly one poll loop runs per `(isConnected, bridge, activeId)`. Each call goes through `bridge.pollTool`, which sends `claude_ui_poll` with `waitMs: 12_000`, `sessionId` and `afterSeq` (only when a session is active), `afterCatalogVersion`, and, when known, `replyTokens` and `workspaceRoots`. The bridge adds `clientId` and `canMessage`.
- When the loop's effect is cleaned up, results that arrive later are dropped.
- If a poll fails with `/Unknown session/i`, the active session is cleared. Any other failure is retried after a fixed 800 ms.
- If a poll returns in under 300 ms, has no `sessions` array, and applied no events or resync snapshot, the loop waits 250 ms before the next poll.
- Stale responses are ignored:
  - Events are applied only when `data.sessionId === activeId`.
  - `catalogVersionRef` only moves forward (`Math.max`).
  - `data.resync && data.snapshot` replaces local state and resets `activeSeqRef`.

### Catalog and focus

- If `shouldClearActiveAfterPollSessions` returns true, the active pane is cleared and that event batch is skipped.
- If `data.focusSessionId` differs from the active session, the app calls `claude_ui_session {action: 'get'}` and switches to that session.

### Auto-connect (`[App.tsx:didAutoConnectRef]`)

- Auto-connect runs at most once per mount, and only when bootstrap diagnostics are `'idle'`. It calls `claude_ui_session {action: 'connect'}`.
- `diagGenRef` discards a response if a newer diagnostics request has started since. `[App.tsx:handleReconnect]` uses the same guard.

### Reply-to-chat delivery (`[App.tsx:deliverPendingReplies]`)

- `ontoolresult` and `[App.tsx:applyBootstrap]` record `ownedReplyToken` (also per session, when the payload has an active session) and non-empty `workspaceRoots`. Every poll forwards them as `replyTokens` and `workspaceRoots`.
- Delivery runs only when `bridge.capabilities.canMessage` is true.
- For each reply ref:
  1. `ReplyDeliveryTracker.canAttempt` must return true.
  2. Claim with `claude_ui_session {action: 'claim_reply', clientId: bridge.id, replyToken?}`. `replyToken` is the token recorded for that session.
  3. Continue only if the result has `claimed: true` and non-empty text. Then call `bridge.sendMessage(text)`.
  4. On success, ack.
  5. On failure, send `release_reply` and schedule a retry after the tracker's `retryInMs`. When retries are exhausted, show a failure banner.
- `[App.tsx:ackReplyWithRetry]` makes up to 3 `ack_reply` attempts, 400 ms apart.
- "To Chat" (`[App.tsx:handleSendToHostChat]`) also completes the protocol when the session has a `pendingChatReplyId`. After a successful send, it marks the reply delivered in the tracker and calls `ackReplyWithRetry`, without a claim.
- When connected and `canMessage` is true, a window `focus` event or a `visibilitychange` to visible collects the undelivered refs plus the active session's `pendingChatReplyId`, then calls `replyTrackerRef.resetForRetry()` and redelivers them. Nothing is redelivered while the document is hidden.
- The failure banner's "Retry Send" (`[App.tsx:handleRetryFailedAutoReply]`) calls `resetForRetry(replyId)` and runs the claim/send/ack protocol again for that reply.

### Session actions and layout

- Selecting a session is guarded against stale results (`[App.tsx:handleSelectSession]`). `selectGenRef` drops superseded results. `claude_ui_session {action: 'load'}` is called only when the session is not `loadedInProcess` and diagnostics are `'ready'`.
- Delete needs two clicks on the same session and surface (`[App.tsx:requestDeleteSession]`). The first click arms the delete; it expires after 3500 ms or on Escape.
- The header archive button is disabled while the session status is `'running'`.
- Narrow layout (`[App.tsx:NARROW_BREAKPOINT]`): when the shell width is under 720 px, the sidebar becomes a drawer overlay. Escape, an overlay click, or selecting a session closes it.
- Toasts (`[App.tsx:pushToast]`): at most 4 are kept. A toast closes itself after 5000 ms if it has an action, otherwise after 3500 ms.
- Preferences are saved only on the server, with `claude_ui_fs {action: 'save_prefs'}` (`[App.tsx:handleSaveDefaults]`). There is no client-side storage.

### Control bar (`[SessionControlBar.tsx]`)

- `[SessionControlBar.tsx:ALLOWED_MODE_IDS]`: only `'auto'` and `'bypassPermissions'` are shown. If none of the session's modes is allowed, `[SessionControlBar.tsx:FALLBACK_MODES]` is used.
- "Save as default" is disabled when `busy`, when the mode is `bypassPermissions`, or when the current values are already the defaults (`[SessionControlBar.tsx:SessionControlBar]`).
- The mode select is disabled while the session is running or `busy`. The model and config selects are disabled only while `busy`.
- An option counts as the effort setting when its `category` is `'thought_level'` or its `id` is `'effort'` or `'thought_level'` (`[SessionControlBar.tsx:SessionControlBar]`).

### Chat thread (`[ChatThread.tsx]`)

- `[ChatThread.tsx:ChatThread]` keeps the view pinned to the bottom while the distance from the bottom is under 80 px. It shows the jump button when not pinned and `scrollHeight > clientHeight + 120`. "Load earlier" keeps the current scroll position.
- `[ChatThread.tsx:PermissionCard]` renders one button per option. Each calls `onResolve(requestId, 'selected', optionId)`; a separate Cancel button sends `'cancelled'`. All buttons are disabled while `permissionBusyId === requestId`.
- `[ChatThread.tsx:ToolCallCard]` starts expanded when the call has diffs or `status === 'failed'`. `[ChatThread.tsx:ToolActivityGroup]` starts collapsed.

### Sidebar and diagnostics

- `[SessionSidebar.tsx:SessionSidebar]` filters by a case-insensitive match on title or cwd. Archive is disabled for a running session. The delete confirmation state belongs to the parent `App`.
- `[DiagnosticsPanel.tsx:DiagnosticsPanel]` renders `<dialog closedby="any">`, so supporting browsers close it on an outside click natively. When `'closedBy'` is missing from `HTMLDialogElement.prototype`, a `pointerdown`/`pointerup` fallback closes it when both events land outside the dialog's bounding box.

## Side Effects

- MCP tool calls from `[App.tsx:App]` through `ServerBridge`:
  - `claude_ui_poll`, via `pollTool`.
  - `claude_ui_bootstrap`, as a fallback self-bootstrap.
  - `claude_ui_session` with these actions: `connect`, `reconnect`, `authenticate`, `get`, `load`, `archive`, `unarchive`, `delete`, `set_mode`, `set_model`, `set_config`, `claim_reply`, `ack_reply`, `release_reply`.
  - `claude_ui_prompt {action: 'cancel'}`.
  - `claude_ui_permission`.
  - `claude_ui_fs {action: 'save_prefs'}`.
- Host interactions:
  - `bridge.sendMessage` posts the claimed auto-reply or the manual "To Chat" summary (`[App.tsx:deliverPendingReplies]`, `[App.tsx:handleSendToHostChat]`).
  - `bridge.updateContext` attaches context (`[App.tsx:handleAttachContext]`).
  - `bridge.openLink` opens links.
  - `bridge.openFile` opens a file view pane (`[App.tsx:handleOpenFile]`).
- Timers in `[App.tsx:App]`: toast dismissal, delete-confirm expiry, ack retry, reply retry, poll error delay, and empty-poll throttle. The toast, delete-confirm, and reply-retry timers are cleared on unmount. The ack-retry (400 ms), poll-error (800 ms), and empty-poll (250 ms) sleeps are untracked and not cleared.
- DOM listeners in `[App.tsx:App]`, all removed on cleanup:
  - Window `keydown` for Escape.
  - Window `focus`.
  - Document `visibilitychange`.
  - A `ResizeObserver` on the shell.
- `[DiagnosticsPanel.tsx:DiagnosticsPanel]` calls `dialog.showModal()` and `dialog.close()`. When `closedBy` is unsupported, it also installs `pointerdown` and `pointerup` listeners for closing on an outside click.
- `[ChatThread.tsx:ChatThread]` writes `scrollTop` and calls `scrollTo`.
- `[SessionControlBar.tsx:SessionControlBar]` uses the native Popover API (`popover="auto"`). Otherwise it only invokes callbacks.
- `[App.tsx:TOUCHED_FILES_POPOVER_ID]` `App` renders the touched-files list as a native `popover="auto"` and calls `hidePopover()` when the active session is cleared or a file is opened.
- `[SessionSidebar.tsx:SessionSidebar]` only invokes callbacks.
- `[Icons.tsx]`: none.

## Verification

- Run: `pnpm --filter claude-agent typecheck && pnpm --filter claude-agent build:ui`
- Run: `pnpm --filter claude-agent test`
