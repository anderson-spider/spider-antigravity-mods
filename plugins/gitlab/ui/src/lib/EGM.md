# lib

## Overview

Pure helpers of the MR Dashboard UI. They do not touch the DOM, the network, or storage, and they take time as an explicit `nowMs` argument. That keeps the polling, filtering, markdown, diff, and agent-handoff logic unit-testable from `plugins/gitlab/tests` without a browser.

## Interface

- `sync.ts`: adaptive polling and cache reconciliation for `../components/App.tsx`.
  - Constants: `LIST_POLL_ACTIVE_FOCUSED_MS = 18_000`, `LIST_POLL_FOCUSED_MS = 30_000`, `LIST_POLL_BLURRED_MS = 60_000`, `DETAIL_POLL_ACTIVE_FOCUSED_MS = 10_000`, `DETAIL_POLL_ACTIVE_BLURRED_MS = 25_000`, `DETAIL_TTL_MS = 30_000`, `TAB_STALE_MS = 10_000`, `FOCUS_COOLDOWN_MS = 3_000`, `BACKOFF_STEPS_MS = [30_000, 60_000, 120_000, 300_000]`, `ACTIVE_PIPELINE_STATUSES`, `CHECKING_MERGE_STATUSES` [sync.ts:BACKOFF_STEPS_MS] [sync.ts:ACTIVE_PIPELINE_STATUSES].
  - `SyncMode = 'paused' | 'hidden' | 'backoff' | 'live' | 'idle'` [sync.ts:SyncMode].
  - Interval math: `computeNextIntervals`, `computeBackoffMs`, `computeRemainingMs`, `shouldRevalidateOnFocus`, `isDetailStale`, `isPipelineActive`, `isMrChecking` [sync.ts:computeNextIntervals].
  - Planners: `planBackgroundTick`, `planFocusResume`, `planPostListActions`, `planPostDetailActions` [sync.ts:planBackgroundTick].
  - Reconciliation: `reconcileTabsFromList`, `reconcileListFromDetail`, `didMrChangeBetweenListAndDetail`, `shouldRefreshTabOnSwitch`, `shouldInvalidateDiff`, `resolveDiffCompletion`, `resolveBootstrapRefreshTarget`, `reconcileSummaryPipelineState`, `shouldAutoLoadExpandedJob` [sync.ts:reconcileListFromDetail].
  - Error and cache state: `recordDetailFetchResult`, `clearDetailTabError`, `purgeTabCacheSnapshot` [sync.ts:recordDetailFetchResult].
  - Types: `SyncIntervalContext`, `SyncIntervals`, the planner inputs and results (`BackgroundTickSnapshot`/`Plan`, `FocusResumeSnapshot`/`Plan`, `PostListParams`/`Plan`, `PostDetailParams`/`Plan`, `SummaryTransitionInput`/`Result`, `DiffCompletionPlan`), `TabTarget`, `TabSyncErrorState`, `TabCacheSnapshot` [sync.ts:TabSyncErrorState] [sync.ts:TabCacheSnapshot].
- `query.ts`: search, filter, sort, and group the MR list.
  - `parseSearchQuery` understands `label:<v>`, `author:<v>`, `draft:yes|true|no|false`, and `checks:<v>`; other words are free text [query.ts:parseSearchQuery].
  - `filterAndSortMrs` sorts by `ready`, `updated`, `newest`, `oldest`, or `largest`. The `hostOrProject` filter accepts `all`, `mine`, `host:<host>`, `proj:<host>|<project>`, or `proj:<project>` [query.ts:filterAndSortMrs].
  - Also `readinessScore`, `groupMrs` (groups `reviewing`, `authored`, `others`, `flat`), and `formatRelativeTime` [query.ts:readinessScore] [query.ts:groupMrs] [query.ts:formatRelativeTime].
  - Types: `ParsedQuery`, `FilterOptions`, `MrGroup` [query.ts:ParsedQuery] [query.ts:FilterOptions] [query.ts:MrGroup].
- `markdown.ts`: `parseInlines`, `parseMarkdown`, `toggleMarkdownCheckbox`. Inline node kinds: `text`, `code`, `strong`, `link`. Block kinds: `heading`, `paragraph`, `code`, `blockquote`, `list` [markdown.ts:parseMarkdown] [markdown.ts:InlineNode] [markdown.ts:MarkdownBlock].
- `discussions.ts`: `DEFAULT_DISCUSSION_FILTER` (`{ showResolved: false, showBots: false }`), `discussionTimestamp`, and `filterAndSortDiscussions`, which returns `{ visible, hiddenCount, resolvedCount, botCount }`. Types: `DiscussionFilterState`, `DiscussionSortOrder` (`newest`, `oldest`) [discussions.ts:filterAndSortDiscussions] [discussions.ts:DiscussionFilterState] [discussions.ts:DiscussionSortOrder].
- `handoff.ts`: hand-off from the dashboard to the agent chat.
  - Types and modes: `HandoffMode = 'direct' | 'hybrid' | 'copy'`, `HandoffActionKind = 'review' | 'fix-ci' | 'threads' | 'conflicts' | 'explain'`, `resolveHandoffMode`, `getHandoffButtons`, `resolveHandoffOutcomeToast` [handoff.ts:HandoffMode] [handoff.ts:getHandoffButtons].
  - Other types: `HandoffKind` (`HandoffActionKind` plus `'attach'`), `ChatContextItem`, `HandoffCapabilities`, `HandoffButtonDescriptor`, `HandoffToastSpec`, `HandoffDetailInput` [handoff.ts:HandoffKind] [handoff.ts:ChatContextItem].
  - Prompt builders: `buildHandoffPrompt`, `buildFixDiscussionPrompt`, `buildFixJobPrompt`, `buildAttachContext`, `buildHandoffRef` [handoff.ts:buildHandoffPrompt].
  - Chat context items: `buildMrContextItem`, `buildDiscussionContextItem`, `buildJobContextItem`, `buildDiffLineContextItem`, `toggleChatContextItem`, `upsertChatContextItem`, `composeChatContextPayload` [handoff.ts:composeChatContextPayload].
  - Helpers: `UNTRUSTED_DATA_NOTE`, `isBotAuthor`, `isBotDiscussion`, `canFixDiscussion`, `formatDiscussionLocation`, `truncateBounded` [handoff.ts:UNTRUSTED_DATA_NOTE].
- `diff.ts`: `parseUnifiedDiff` returns `DiffHunk[]`, whose lines have type `ctx`, `add`, or `del`. Also `buildSplitPairs` for the side-by-side view and `tokenizeCode`, which produces `plain`, `kw`, `str`, `com`, and `num` tokens. Types: `DiffHunk`, `DiffLine`, `SplitPair`, `SyntaxToken` [diff.ts:parseUnifiedDiff] [diff.ts:buildSplitPairs] [diff.ts:tokenizeCode] [diff.ts:DiffLine].
- `actions.ts`: `RunAction`, the `(action, extra?) => Promise<boolean>` type of App's `runAction` and the `onRunAction` prop, and `submitDraft(write, clear)`, which awaits `write()` and returns its result [actions.ts:RunAction] [actions.ts:submitDraft].
- `fileTree.ts`: `buildDiffFileTree`, `filterDiffFiles`, `splitFilePath`. Types: `DiffTreeNode` (`DiffTreeDirNode` or `DiffTreeFileNode`), `SplitPath` [fileTree.ts:buildDiffFileTree] [fileTree.ts:DiffTreeNode] [fileTree.ts:SplitPath].

## Invariants

### Sync

- When `autoRefresh` is off the mode is `paused`, and when the page is hidden it is `hidden`. In both cases nothing is polled [sync.ts:computeNextIntervals].
- The list polls every 18 s while focused if anything is active, every 30 s while focused otherwise, and every 60 s while blurred. The detail has its own poll interval only while live (an active pipeline or a merge check in progress): every 10 s focused, 25 s blurred [sync.ts:computeNextIntervals].
- After every list fetch, `planPostListActions` also asks for an active-detail refresh when the detail is missing, differs from its list item, or is older than `DETAIL_TTL_MS` (30 s), unless the detail is in error backoff. App runs that refresh when no action is busy [sync.ts:planPostListActions] [sync.ts:didMrChangeBetweenListAndDetail] [sync.ts:isDetailStale].
- Backoff is `max(base, BACKOFF_STEPS_MS[min(errors-1, 3)])`. The mode is `backoff` exactly when list errors are above 0 [sync.ts:computeBackoffMs] [sync.ts:computeNextIntervals].
- A background tick never runs while an action is busy, while the page is hidden, or when a request of the same kind is still in flight [sync.ts:planBackgroundTick].
- Focus resync needs a visible page and `autoRefresh` on, and `planFocusResume` also blocks it while an action is busy. Within those limits it is skipped during the 3 s cooldown and always runs if the clock went backwards [sync.ts:shouldRevalidateOnFocus] [sync.ts:planFocusResume].
- When the detail has a head SHA, the cached diff is dropped if its stamped SHA differs or is missing. Without a detail SHA the cached diff is kept [sync.ts:shouldInvalidateDiff].

### Query

- Readiness score: a non-open MR scores 200. Otherwise these add up:

  | Condition | Points |
  | --- | --- |
  | Draft | +60 |
  | Conflicts | +50 |
  | Pipeline failed or canceled | +35 |
  | Pipeline running, pending, or created | +15 |
  | Approvals missing | +20 |
  | Not mergeable | +10 |

  Lower scores sort first [query.ts:readinessScore].
- `checks:` maps `passing` to `success`, `failing` to `failed`, and `running` to `running` or `pending`. Every `label:` token must match [query.ts:filterAndSortMrs].

### Markdown

- The AST has no HTML node. Only `` `code` ``, `**strong**`, and `[label](http(s)://...)` links are recognized [markdown.ts:INLINE_RE] [markdown.ts:parseInlines].
- `toggleMarkdownCheckbox` changes only `[ ]` or `[x]` on the given `-` or `*` list line, but when the index is in range it also normalizes every CRLF in the source to LF. It returns the source unchanged when the index is out of range [markdown.ts:toggleMarkdownCheckbox].

### Handoff

- `resolveHandoffMode`: `canMessage` gives `direct`, else `canUpdateContext` gives `hybrid`, else `copy` [handoff.ts:resolveHandoffMode].
- `UNTRUSTED_DATA_NOTE` comes first in `composeChatContextPayload` (which returns `''`, with no note, for an empty item list) and is included in `buildFixDiscussionPrompt` and `buildFixJobPrompt`. `buildHandoffPrompt` does not include it; its `review` and `conflicts` prompts add `UNTRUSTED_IDENTIFIERS_NOTE`, and `review` instructs the agent to review in `activeWorktree` when present or check for and check out the source branch locally before reviewing, and to write concise, natural draft notes in a casual peer voice matching the user's writing rules (using the `humanizer` skill in embedded mode when available) [handoff.ts:composeChatContextPayload] [handoff.ts:buildFixDiscussionPrompt] [handoff.ts:buildFixJobPrompt] [handoff.ts:buildHandoffPrompt] [handoff.ts:UNTRUSTED_IDENTIFIERS_NOTE].
- Quoted content is cut to 3,500 characters for thread bodies, 4,000 for job logs, and 3,000 for diff snippets. Cuts never split a surrogate pair [handoff.ts:MAX_THREAD_BODY_CHARS] [handoff.ts:MAX_JOB_LOG_CHARS] [handoff.ts:MAX_DIFF_SNIPPET_CHARS] [handoff.ts:truncateBounded].
- Context item ids include the `<host>:<project>:<iid>` MR key. Toggle and upsert dedupe by id and never mutate their input [handoff.ts:toggleChatContextItem] [handoff.ts:upsertChatContextItem].
- `getHandoffButtons` always emits `review`. It adds `conflicts` when the MR has conflicts, `fix-ci` when the pipeline status is `failed`, and `threads` when the unresolved count is above 0, always in that order [handoff.ts:getHandoffButtons].
- A discussion is a bot discussion when its root author is flagged as a bot or matches `BOT_USERNAME_RE`. Bot discussions and resolved discussions cannot be "fixed" [handoff.ts:BOT_USERNAME_RE] [handoff.ts:canFixDiscussion].

### Diff, tree, discussions

- `parseUnifiedDiff` starts a hunk at each `@@ -a,b +c,d @@` header. It skips `diff --git`, `index`, `---`, `+++`, and `\ No newline at end of file` lines, treats an empty line as a context line, and silently drops unknown lines [diff.ts:HUNK_RE] [diff.ts:parseUnifiedDiff].
- `buildSplitPairs` zips each run of deleted lines with the following run of added lines and pads the shorter side with `null` [diff.ts:buildSplitPairs].
- `buildDiffFileTree` merges single-child directories into one node and sorts directories before files, both by name [fileTree.ts:finalizeDir] [fileTree.ts:buildDiffFileTree].
- Resolved threads and bot threads are hidden by default. Their counts always cover the whole input [discussions.ts:DEFAULT_DISCUSSION_FILTER] [discussions.ts:filterAndSortDiscussions].
- These functions do not mutate their inputs; they sort copies and update with spread copies [query.ts:filterAndSortMrs] [sync.ts:purgeTabCacheSnapshot].

### Actions

- `submitDraft` calls `clear()` only when `write()` resolves `true`. On `false` it leaves the draft alone, and a rejection propagates without calling `clear()` [actions.ts:submitDraft].

## Side Effects

- No I/O, network, DOM, storage, or timers in any file [sync.ts:computeNextIntervals] [handoff.ts:composeChatContextPayload].
- `formatRelativeTime` reads `Date.now()` when the caller omits `nowMs` [query.ts:formatRelativeTime].
- `parseInlines` and `tokenizeCode` reset and advance `lastIndex` on module-level global regexes. This happens synchronously and stays inside the module [markdown.ts:INLINE_RE] [diff.ts:TOKEN_RE].

## Verification

- Run: `pnpm --filter gitlab test` (`tests/sync.test.ts` and `tests/ui-logic.test.ts` import these modules)
- Run: `pnpm --filter gitlab typecheck`
