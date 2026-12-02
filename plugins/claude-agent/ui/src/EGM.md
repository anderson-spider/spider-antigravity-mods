# Claude Agent UI Source

## Overview

Source root of the Claude Agent MCP App. Files here:

- `main.tsx` mounts the React tree.
- `bridge.ts` holds `ServerBridge`. It wraps the `@modelcontextprotocol/ext-apps` `App` with a host-enforced limit on in-flight tool calls and host-request helpers.
- `types.ts` mirrors the server's session, poll, and diagnostics wire types.
- `env.d.ts` and `jsx.d.ts` are ambient declarations.
- `styles.css` holds the styles.

Child packages:

- `./components`: the React views and the `App` root.
- `./lib`: helper modules (diff, Markdown, timeline reducer, reply retry).

## Interface

- `[bridge.ts:ServerBridge]` is constructed with `new ServerBridge(app: App)`. Members:
  - `id: string`, a per-instance client id.
  - `capabilities: {canMessage, canUpdateContext, canOpenLinks}`, derived from `app.getHostCapabilities()` keys `message`, `updateModelContext`, and `openLinks`.
  - `callTool<T>(name, args?) => Promise<ToolCallResponse<T>>`.
  - `pollTool<T>(args: {sessionId?, afterSeq?, afterCatalogVersion?, waitMs?, replyTokens?, workspaceRoots?})`. It calls `'claude_ui_poll'` and adds `clientId` and `canMessage`.
  - `openFile(absPath) => Promise<boolean>`. It sends the host request `'com.google.antigravity/toggle-aux-pane'` with `{tabType: 'fileView', uri}`.
  - `sendMessage(text, opts?: {target?: 'new'}) => Promise<SendMessageResult>`.
  - `updateContext(text) => Promise<boolean>`.
  - `openLink(url) => Promise<void>`.
- `[bridge.ts:ToolCallResponse]` is `{ok, text, data?}`. `[bridge.ts:SendMessageResult]` is `{ok, conversationId?, error?}`.
- Wire types in `types.ts`, which mirror `../../server/session-manager.ts` and `../../server/store.ts`:
  - `[types.ts:SessionSummary]`: `status` is `'idle' | 'running' | 'error'`.
  - `[types.ts:SessionSnapshot]`.
  - `[types.ts:TimelineItem]`: `kind` is `'user' | 'assistant' | 'thought' | 'tool_call' | 'status' | 'error'`.
  - `[types.ts:PermissionRequestState]`.
  - `[types.ts:DiagnosticsInfo]`: `status` is `'idle' | 'connecting' | 'ready' | 'auth_required' | 'error'`, and `binarySource` is `'env' | 'path' | 'npx'`.
  - `[types.ts:PollEvent]`, keyed on `type`: `timeline_upsert`, `plan_update`, `commands_update`, `session_meta`, `permission_request`, `permission_resolved`, `turn_finished`.
  - `[types.ts:PollResponse]`, `[types.ts:BootstrapPayload]`, `[types.ts:PendingChatReplyRef]` (`status: 'completed' | 'error'`), `[types.ts:UiPreferences]`, and `[types.ts:ToastMessage]`.
  - Also exported: `PersistedUsage`, `TimelineLocation`, `TimelineDiff`, `PermissionOption`, `ModeOption`, `ModelOption`, `ConfigOption`, `AvailableCommand`, `PlanEntry`, `AuthMethod`, `ToastAction`, and the unused `DirectorySuggestion` and `WorkspaceFileMatch`.
- `[main.tsx:createRoot]` renders `<StrictMode><App /></StrictMode>` into `#root`.
- `[env.d.ts:__PLUGIN_VERSION__]` declares the build-time version constant. `[jsx.d.ts:DialogHTMLAttributes]` adds `closedby?: 'any' | 'closerequest' | 'none'` to `<dialog>`.
- Child contracts:
  - [components](./components/EGM.md): the `App` root, `ChatThread`, `SessionSidebar`, `SessionControlBar`, `DiagnosticsPanel`, `Icons`.
  - [lib](./lib/EGM.md): `computeLineDiff`, `MarkdownView`, `ReplyDeliveryTracker`, `applyPollEvents`, `buildTimelineEntries`, and text and path helpers.

## Invariants

### Concurrency limits

- `[bridge.ts:MAX_TOTAL_IN_FLIGHT]` is `4`, the host's limit on in-flight tool calls per view.
- `[bridge.ts:RESERVED_POLL_SLOTS]` is `1`, so `[bridge.ts:MAX_INTERACTIVE_IN_FLIGHT]` is `3`.
- An interactive call gets a slot only when `interactiveActive < 3` and `interactiveActive + pollKeysInFlight.size < 4` (`[bridge.ts:ServerBridge.canAcquireInteractive]`). Otherwise it waits in a FIFO queue with no timeout.

### Polling (`[bridge.ts:ServerBridge.pollTool]`)

- A poll never queues. It returns `{ok: false, text: 'Poll already active'}` right away in either case:
  - A poll with the same key is in flight, or 2 polls (`[bridge.ts:MAX_POLLS_IN_FLIGHT]`) are already running. The key is `sessionId ?? '__catalog__'`, and a key leaves `pollKeysInFlight` when its own poll settles, whatever the other poll is doing.
  - The total number of in-flight calls has reached 4.
- The bridge sets no timeout of its own: `waitMs` is forwarded to the server unchanged.

### Errors and capabilities

- `[bridge.ts:ServerBridge.callTool]` and `pollTool` never throw:
  - When the tool result has `isError`, they return `{ok: false, text}`, with `Tool <name> failed.` or `Poll failed.` when the result has no text.
  - When a call throws, they return `{ok: false, text: err.message}`.
  - On success, they return `structuredContent` as `data` without schema validation.
- `[bridge.ts:ToggleAuxPaneResult]` is a zod schema that validates the response of the `toggle-aux-pane` request.
- Capability checks:
  - `sendMessage` returns an error without calling the host when `canMessage` is false.
  - `updateContext` returns `false` without calling the host when `canUpdateContext` is false.
  - `openLink` does nothing unless `canOpenLinks` is set and the URL matches `/^https?:\/\//i`.
- `[bridge.ts:ServerBridge.constructor]` sets `clientId` from `crypto.randomUUID()`, or `view-<time>-<random>` when that is not available. The id is fixed for the life of the bridge.
- `[main.tsx:createRoot]` requires an element with id `root`, which `../app.html` provides.

## Side Effects

- `[bridge.ts:ServerBridge.callTool]` and `[bridge.ts:ServerBridge.pollTool]` make MCP `tools/call` requests through `app.callServerTool`.
- `[bridge.ts:ServerBridge.openFile]` sends the host request `app.request({method: 'com.google.antigravity/toggle-aux-pane'})`, which opens a file view pane.
- `[bridge.ts:ServerBridge.sendMessage]` calls `app.sendMessage` to post a user-role message in the host chat. With `target: 'new'`, it adds `_meta['com.google.antigravity/message'].target` so the message goes to a new conversation.
- `[bridge.ts:ServerBridge.updateContext]` calls `app.updateModelContext`. `[bridge.ts:ServerBridge.openLink]` calls `app.openLink`.
- `[main.tsx:createRoot]` mounts the app into the DOM and imports `./styles.css` for its side effects.

## Verification

- Run: `pnpm --filter claude-agent typecheck && pnpm --filter claude-agent build:ui`
- Run: `pnpm --filter claude-agent test`
