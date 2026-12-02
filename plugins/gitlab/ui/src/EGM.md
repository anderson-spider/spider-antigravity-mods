# src

## Overview

Source of the GitLab MR Dashboard, a React 19 MCP App that runs inside Google Antigravity (the side pane and the global sidebar). `main.tsx` mounts `<App />`. The app reaches the plugin's MCP server and the host only through `ServerBridge` in `bridge.ts`, which wraps the `@modelcontextprotocol/ext-apps` `App` host API. `types.ts` mirrors the `structuredContent` shapes returned by the server's dashboard tools (`../../server/dashboard.ts`), but not field for field. For example, `MrListResponse` leaves out the `meByHost` and `hosts` fields that `gitlab_ui_list` also returns.

## Interface

- `ServerBridge`, constructed with `new ServerBridge(app)` [bridge.ts:ServerBridge]:
  - `callTool<T>(name, args = {}): Promise<ToolCallResponse<T>>`. Runs any MCP server tool and never throws. Returns `{ ok, text, data? }`, where `data` is the tool's `structuredContent` [bridge.ts:ServerBridge.callTool] [bridge.ts:ToolCallResponse].
  - `sendMessage(text, { target?: 'new', allowUnadvertised? }): Promise<SendMessageResult>`. Sends a user-role chat message to the agent and returns `{ ok, conversationId? }` [bridge.ts:ServerBridge.sendMessage] [bridge.ts:SendMessageResult].
  - `updateContext(text): Promise<boolean>`. Replaces the model context, or clears it when `text` is empty [bridge.ts:ServerBridge.updateContext].
  - `openLink(url): Promise<void>` [bridge.ts:ServerBridge.openLink].
  - `capabilities` getter: `{ canMessage, canUpdateContext, canOpenLinks }` [bridge.ts:ServerBridge.capabilities].
- Wire types:
  - `BootstrapPayload`, returned by `gitlab_mr_dashboard` [types.ts:BootstrapPayload].
  - `MrListResponse` and `MrListItem` [types.ts:MrListResponse] [types.ts:MrListItem].
  - `MrDetailResponse`, `MrDetail`, `PipelineJob`, `DownstreamPipeline`, `DiscussionItem`, `DiscussionNote`, `DraftNoteItem`, `ApprovalRule`, `MrLabel`, `WorktreeInfo` [types.ts:MrDetail] [types.ts:DownstreamPipeline] [types.ts:DiscussionNote] [types.ts:MrLabel] [types.ts:WorktreeInfo].
  - `MrDiffResponse` and `DiffFile` [types.ts:MrDiffResponse] [types.ts:DiffFile].
  - `DashboardState`, `DashboardPreferences`, `SavedView`, `SavedViewFilters`, `ViewedRecord`, `RegisteredRepo` [types.ts:DashboardState] [types.ts:SavedView] [types.ts:ViewedRecord] [types.ts:RegisteredRepo].
  - `ActiveRepo` (a `RegisteredRepo` with `source: 'workspace' | 'registered'`) and `WorkspaceInfo` [types.ts:ActiveRepo] [types.ts:WorkspaceInfo].
- UI-only types: `OpenTab`, `ToastMessage`, `DetailTab` [types.ts:OpenTab] [types.ts:ToastMessage] [types.ts:DetailTab].
- Entry point: `createRoot(document.getElementById('root')!)` renders `<StrictMode><App /></StrictMode>` and imports `./styles.css` [main.tsx:createRoot].
- `__PLUGIN_VERSION__` is declared as an ambient global string. Its value is injected at build time by `../vite.config.ts` [env.d.ts:__PLUGIN_VERSION__].
- Subdirectories:
  - [components](./components/EGM.md): the root `App` and the view components. `App` is the only caller of the MCP tools `gitlab_mr_dashboard`, `gitlab_ui_list`, `gitlab_ui_detail`, `gitlab_ui_diff`, `gitlab_ui_job_log`, `gitlab_ui_state`, and `gitlab_ui_action`.
  - [lib](./lib/EGM.md): pure helpers for sync planning, query filtering, markdown, discussions, agent handoff, diff parsing, the file tree, and write actions (the `RunAction` type and `submitDraft`, which clears a composer draft only after a successful write).

## Invariants

- At most `MAX_IN_FLIGHT = 4` `callTool` requests run at once per bridge. Extra calls wait in a FIFO queue, and each slot is released in `finally` [bridge.ts:MAX_IN_FLIGHT] [bridge.ts:ServerBridge.callTool].
- `callTool` keeps only `text` content items. An `isError` result becomes `{ ok: false, text }`, using `` `Tool ${name} failed.` `` when the text is empty. A thrown error becomes `{ ok: false, text: message }`. `structuredContent` is cast to `T` without runtime validation [bridge.ts:ServerBridge.callTool].
- `capabilities` reads `app.getHostCapabilities()` on every access and maps the host's `message`, `updateModelContext`, and `openLinks` capabilities [bridge.ts:ServerBridge.capabilities].
- `openLink` ignores anything that is not `http://` or `https://`, and it swallows host errors [bridge.ts:ServerBridge.openLink].
- If the host does not advertise `message`, `sendMessage` returns `{ ok: false }` unless the caller passes `allowUnadvertised`. Probe sends use a 5,000 ms timeout. Once a probe is rejected, every later unadvertised send is refused at once. Once a probe succeeds (`messageProbe` is `'supported'`), later unadvertised sends use no timeout [bridge.ts:UNADVERTISED_MESSAGE_TIMEOUT_MS] [bridge.ts:ServerBridge.sendMessage].
- `target: 'new'` is sent as `_meta['com.google.antigravity/message'] = { target: 'new' }` [bridge.ts:ServerBridge.sendMessage].
- `updateContext` returns `false` without calling the host when `canUpdateContext` is false [bridge.ts:ServerBridge.updateContext].
- Enum literals:

  | Type | Values |
  | --- | --- |
  | `MrStateFilter` | `opened`, `merged`, `closed`, `all` |
  | `InvolvementFilter` | `all`, `waiting`, `reviewing`, `authored`, `others` |
  | `SortOrder` | `ready`, `updated`, `newest`, `oldest`, `largest` |
  | `DiffMode` | `unified`, `split` |
  | `DetailTab` | `summary`, `discussions`, `code` |
  | `DiffFile.status` | `A`, `M`, `D`, `R` |

  `MrListItem.involvement` uses the singular `other` [types.ts:MrStateFilter] [types.ts:InvolvementFilter] [types.ts:SortOrder] [types.ts:DiffMode] [types.ts:DetailTab] [types.ts:DiffFile] [types.ts:MrListItem].
- `types.ts` must stay in sync with the dashboard tool replies built in `../../server/dashboard.ts` and the store types in `../../server/store.ts`. No code checks this at runtime [types.ts:BootstrapPayload] [types.ts:DashboardState].

## Side Effects

- Host API calls: `app.callServerTool`, `app.sendMessage`, `app.updateModelContext`, `app.openLink`, and `app.getHostCapabilities` [bridge.ts:ServerBridge].
- The bridge keeps mutable per-instance state: the in-flight counter, the wait queue, and the `messageProbe` state [bridge.ts:ServerBridge].
- When the module loads, it mounts the React tree into `#root` and injects the global styles from `styles.css` [main.tsx:createRoot].

## Verification

- Run: `pnpm --filter gitlab test` (`tests/ui-logic.test.ts` covers `ServerBridge`)
- Run: `pnpm --filter gitlab typecheck`
