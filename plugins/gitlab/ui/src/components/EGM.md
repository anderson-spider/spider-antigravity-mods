# components

## Overview

React 19 view layer of the GitLab MR Dashboard MCP App. `App.tsx` is the only component with state that reaches outside the UI:

- it owns the `ServerBridge`
- it bootstraps the dashboard
- it runs background sync and keeps the tab caches
- it hands work off to the agent chat
- it shows toasts and writes to the clipboard

Every other component receives data and callbacks (`onRunAction`, `onOpenLink`, `onCopyText`, and the handoff callbacks). None of them calls the server, the host, or the clipboard itself [App.tsx:App].

## Interface

- `App` is the root component. It registers with the host as `gitlab-mr-dashboard`, version `__PLUGIN_VERSION__`, and applies host styles through `useHostStyles(app, app?.getHostContext())`. It bootstraps from the initial tool result's `structuredContent`, or calls `gitlab_mr_dashboard` itself after 350 ms. Every later `ontoolresult` (counted by `bootstrapSeq`) re-bootstraps: it revalidates the list (coalesced) and reloads the target detail, if any [App.tsx:App].
- MCP tool calls, all made by App through `ServerBridge.callTool`:

| Tool | Arguments | Caller |
| --- | --- | --- |
| `gitlab_mr_dashboard` | `{}` (fallback bootstrap) | [App.tsx:App] |
| `gitlab_ui_list` | `{ state, host?, project?, scope?: 'mine' \| 'projects' }` | [App.tsx:fetchList] |
| `gitlab_ui_detail` | `{ host, project, iid }` | [App.tsx:loadDetail] |
| `gitlab_ui_diff` | `{ host, project, iid }` | [App.tsx:loadDiff] |
| `gitlab_ui_job_log` | `{ host, project, jobId, mode: 'errors' \| 'tail' \| 'full' }` | [App.tsx:loadJobLog] |
| `gitlab_ui_state` | `save_preferences`, `set_file_viewed`, `add_repo`, `remove_repo`, `save_view`, `delete_view` | [App.tsx:persistPrefs] [App.tsx:handleSetFileViewed] [App.tsx:handleAddRepo] [App.tsx:handleRemoveRepo] [App.tsx:App] |
| `gitlab_ui_action` | `{ host, project, iid, action, ...extra }` | [App.tsx:runAction] [App.tsx:handleCheckoutWorktree] [App.tsx:handleRemoveWorktree] |

- `gitlab_ui_action` action strings, grouped by the component that sends them (children send theirs through the `onRunAction` prop, typed `RunAction`, which resolves `true` when the write succeeded and `false` otherwise) [../lib/actions.ts:RunAction]:
  - App: `approve`, `unapprove`, `toggle_draft`, `rebase`, `close`, `reopen`, `merge` (with `sha` pinned to the loaded head SHA) through `runAction`, plus `checkout_worktree` and `remove_worktree`, which call `callTool` directly [App.tsx:runAction] [App.tsx:handleCheckoutWorktree] [App.tsx:handleRemoveWorktree].
  - SummaryTab: `update_description`, `retry_pipeline`, `cancel_pipeline`, `run_pipeline`, `retry_job`, `play_job`, `cancel_job` [SummaryTab.tsx:SummaryTab].
  - DiscussionsTab: `comment`, `reply`, `edit_note`, `resolve`, `unresolve`, `publish_draft`, `publish_all_drafts` [DiscussionsTab.tsx:submitComment] [DiscussionsTab.tsx:submitReply] [DiscussionsTab.tsx:submitEdit] [DiscussionsTab.tsx:renderDiscussionActionButtons].
  - CodeDiffTab: `line_comment` (`{ path, line?, oldLine?, body, draft }`), `reply`, `edit_note`, `resolve`, `unresolve`, `publish_draft` [CodeDiffTab.tsx:submitLineComment] [CodeDiffTab.tsx:submitReply] [CodeDiffTab.tsx:submitEdit] [CodeDiffTab.tsx:renderInlineRows].
- `MrListColumn` is the list pane. It has the search box (`label:`, `author:`, `checks:`, `draft:`), the state, involvement, sort, and host/project selects, saved views, the local repo registry, the workspace-scope toggle, and the sync status with the auto-refresh countdown control. It reports user input through `onChange*`, `onSaveView`, `onDeleteView`, `onApplyView`, `onAddRepo`, `onRemoveRepo`, `onToggleWorkspaceScope`, `onToggleAutoRefresh`, `onRefresh`, and `onSelectMr` [MrListColumn.tsx:MrListColumn].
- `SummaryTab` shows readiness and blockers, approvals, reviewers, labels, the description with task checkboxes, and the pipeline and its jobs. Its inline job log viewer loads logs through `onLoadJobLog(jobId, mode)` [SummaryTab.tsx:SummaryTab] [SummaryTab.tsx:fetchLog].
- `DiscussionsTab` shows threads, draft notes, and the new-comment form. It can hide bot and resolved threads and sort newest or oldest first [DiscussionsTab.tsx:DiscussionsTab].
- `CodeDiffTab` shows the file tree and the unified or split diff. It also handles viewed-file marks, inline threads and drafts, the line-comment composer, and "add line to chat" [CodeDiffTab.tsx:CodeDiffTab].
- `MergeModal` confirms a merge. It calls `onConfirm({ squash, removeSourceBranch, whenPipelineSucceeds, confirmProtectedTarget, confirmOthers })` [MergeModal.tsx:MergeModal].
- `ModalDialog` wraps the native `<dialog>`. Props: `open`, `title`, `maxWidth`, `onClose`, `footer?` [ModalDialog.tsx:ModalDialog].
- `MarkdownView` and `InlineMarkdown` render the `../lib/markdown.ts` AST [MarkdownView.tsx:MarkdownView] [MarkdownView.tsx:InlineMarkdown].
- `Icons.tsx` holds inline SVG icon components plus `MrStateGlyph`, `PipelineGlyph`, `Avatar`, and `LabelBadge` [Icons.tsx:MrStateGlyph] [Icons.tsx:PipelineGlyph] [Icons.tsx:Avatar] [Icons.tsx:LabelBadge].

## Invariants

- Only `App.tsx` calls `callTool`, `navigator.clipboard`, or `document.execCommand`. Child components delegate this work through callbacks [App.tsx:copyText] [App.tsx:runAction].
- Below 760 px the layout is narrow: the list and detail panes are exclusive and the split handle is hidden [App.tsx:NARROW_BREAKPOINT].
- List, detail, and diff fetches drop stale responses by request id, so a newer request supersedes an older one [App.tsx:fetchList] [App.tsx:loadDetail] [App.tsx:loadDiff]. Duplicates are skipped only in these cases:
  - `fetchList` skips while a list request is in flight only with `coalesce` (background ticks, focus resume, re-bootstrap, and refreshes after actions). The fetch on connect and on filter changes, add/remove repo, and the list refresh button start a new request.
  - `loadDetail` and `loadDiff` skip a non-forced call when the data is cached or in flight, and a forced `silent` call while a request is in flight (for the diff, one for the same SHA). A forced, non-silent call always starts a new request.
- The 1 s background sync interval runs only when `autoRefresh` is on, the app is connected, at least one host is configured, and the page is visible. Each run of the sync effect also calls `syncTick()` once right away, before that guard. Every tick follows the `../lib/sync.ts` planners [App.tsx:syncTick] [App.tsx:triggerResume].
- Merging happens only through `MergeModal`. Its confirm button stays disabled when any of these holds:
  - an action is busy
  - a hard blocker remains (every blocker except `ci_still_running`)
  - the head SHA is missing
  - the MR belongs to someone else or targets a protected branch, and the explicit confirmation box is unchecked

  [MergeModal.tsx:MergeModal] [App.tsx:mergeModalOpen]
- Closing an MR takes two clicks [App.tsx:confirmClosePending].
- Removing a worktree sends `force: true` only when the server answered `needsForce` and the user clicks again for the same tab and path [App.tsx:handleRemoveWorktree] [App.tsx:pendingForceRemove].
- Handoff to the agent:
  - Handoff and chat-context operations run one at a time [App.tsx:handoffBusyRef].
  - The mode comes from `resolveHandoffMode(caps)`. In `copy` mode the prompt is only copied. Otherwise `sendMessage` is tried first, and if it fails, `updateContext` and a clipboard copy run as the fallback [App.tsx:dispatchPrompt].
  - Chat-context items are attached only when `updateContext` succeeds [App.tsx:applyChatContextItem].
- Toasts: at most 4 are shown, and each closes after 3,500 ms [App.tsx:pushToast].
- Dragging clamps the list width to 22-60%, and the width is saved only on mouseup. The stored `listWidthPct` is applied at bootstrap as is; the server clamps it to 22-70 [App.tsx:startResize] [App.tsx:App].
- A viewed-file mark counts only if its stored SHA equals the current head SHA [App.tsx:activeViewedPaths].
- Comment, reply, and edit forms need a non-empty trimmed body and `!busy`. `runAction` resolves `false` after a failure toast (or with no bridge or active tab) and `true` only after a successful write and detail reload. The comment, reply, edit, and line-comment forms submit through `submitDraft` and clear only on `true`, so a failed write keeps the typed text for a retry [DiscussionsTab.tsx:submitComment] [DiscussionsTab.tsx:submitEdit] [CodeDiffTab.tsx:submitLineComment] [CodeDiffTab.tsx:submitReply] [App.tsx:runAction] [../lib/actions.ts:submitDraft].
- A published note can be edited only by its author, compared with `currentUser` case-insensitively [DiscussionsTab.tsx:canEditAuthor] [CodeDiffTab.tsx:canEditAuthor].
- No raw HTML is rendered: there is no `dangerouslySetInnerHTML`. Link clicks call `preventDefault` and go to `onOpenLink` [MarkdownView.tsx:MarkdownView].
- Task checkboxes are disabled when no `onToggleCheckbox` is given. SummaryTab sends `update_description` on every toggle and does not check busy or state first [MarkdownView.tsx:MarkdownView] [SummaryTab.tsx:SummaryTab].
- `LabelBadge` uses a color only if it is hex (`/^#[0-9a-fA-F]{3,8}$/`); otherwise it uses gray [Icons.tsx:LabelBadge].
- Removing a repo or deleting a saved view takes effect at once, with no confirmation step [MrListColumn.tsx:MrListColumn].

## Side Effects

- MCP tool calls through `ServerBridge`, App only: see the table above [App.tsx:App].
- Host calls: `bridge.sendMessage` (optionally `target: 'new'`), `bridge.updateContext` (send or clear chat context), and `bridge.openLink` [App.tsx:dispatchPrompt] [App.tsx:applyChatContextItem] [App.tsx:handleClearChatContext].
- Clipboard: `navigator.clipboard.writeText`, falling back to a hidden textarea and `document.execCommand('copy')` [App.tsx:copyText].
- Timers:
  - App: a 350 ms fallback bootstrap, a 1,000 ms sync interval, 3,500 ms toast timers, and 1,500 ms copy-flash timers [App.tsx:App] [App.tsx:pushToast].
  - CodeDiffTab: a 1,600 ms file highlight [CodeDiffTab.tsx:jumpToFile].
- Listeners:
  - App: a `ResizeObserver`; document `visibilitychange`; window `focus`, `blur`, `pageshow`, and `online`; app `hostcontextchanged`; resize drag `mousemove` and `mouseup`; popover `pointerdown` and `keydown` [App.tsx:App] [App.tsx:startResize].
  - MrListColumn: the global `/` search shortcut, and document `pointerdown` and `keydown` that dismiss the saved-views and repos popovers [MrListColumn.tsx:MrListColumn].
  - DiscussionsTab: document `pointerdown` and `keydown` that dismiss the filter menu [DiscussionsTab.tsx:DiscussionsTab].
  - ModalDialog: dialog `close`, plus dialog `pointerdown` and `pointerup` only when the browser lacks `closedBy` support [ModalDialog.tsx:ModalDialog].
- DOM: `requestAnimationFrame` plus `scrollIntoView` for jump-to-file (CodeDiffTab) and the `summary-pipeline` anchor (App), and `showModal` / `close` on `<dialog>` [CodeDiffTab.tsx:jumpToFile] [App.tsx:App] [ModalDialog.tsx:ModalDialog].

## Verification

- Run: `pnpm --filter gitlab typecheck` (includes `tsc -p ui/tsconfig.json`)
- Run: `pnpm --filter gitlab build:ui` (rebuilds `ui/dist/app.html`)
- Run: `pnpm --filter gitlab test` (covers the bridge and `../lib` helpers that these components use)
