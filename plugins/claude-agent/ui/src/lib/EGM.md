# Claude Agent UI Helpers

## Overview

Helper modules for the Claude Agent MCP App. They have no framework state, except `markdown.tsx`, which renders React elements.

The modules cover:

- Line diffs for ACP tool-call edits.
- Safe Markdown rendering.
- Reply-to-chat retry and backoff tracking.
- Poll-event reducers and timeline grouping.
- Text, path, and usage formatters.

`../components` uses these modules, and `../bridge.ts` uses `pathToFileUri`. Tests: `tests/ui-logic.test.ts`. `detectInputTrigger`, `applyTriggerReplacement`, and `ReplyDeliveryTracker.getExhaustedFailure` have no caller outside that test file.

## Interface

- `[diff.ts:computeLineDiff]` `(oldText: string | undefined, newText: string) => DiffLine[]`, where `[diff.ts:DiffLine]` is `{type: 'ctx' | 'del' | 'add', oldLine?, newLine?, text}`. It builds a compact unified diff:
  - It trims the common prefix and suffix.
  - It runs a longest-common-subsequence (LCS) alignment on the middle.
  - It keeps up to 3 context lines on each side.
- `[markdown.tsx:MarkdownView]` `({text, onOpenLink?}) => JSX`. It renders a Markdown subset as React elements: fenced code (with a Copy button), headings, horizontal rules, blockquotes, tables, lists, paragraphs, and inline code, links, bold, strikethrough, and italic. Internal helpers: `renderInline`, `CodeBlock`.
- `[reply-delivery.ts:AUTO_REPLY_BACKOFF_MS]` is `[2_000, 5_000, 12_000, 25_000]`. `[reply-delivery.ts:MAX_AUTO_REPLY_ATTEMPTS]` is the length of that list plus 1, so 5.
- `[reply-delivery.ts:ReplyDeliveryTracker]` tracks delivery per reply. Methods: `canAttempt(replyId, now?)`, `isDelivered`, `markStart`, `markFinish`, `markDelivered`, `markFailed(replyId, error?, now?) => ReplyFailureOutcome`, `getExhaustedFailure`, `resetForRetry(replyId?)`. Types: `[reply-delivery.ts:ReplyFailureState]`, `[reply-delivery.ts:ReplyFailureOutcome]` (`{attempts, exhausted, retryInMs: number | null, lastError?}`).
- Timeline functions in `timeline.ts`:
  - `[timeline.ts:applyPollEvents]` `(prev, events, latestSeq) => SessionSnapshot`: the poll-event reducer.
  - `[timeline.ts:buildTimelineEntries]` `(items) => TimelineEntry[]`. `TimelineEntry` is `{kind: 'item'}` or `{kind: 'tool_group'}`.
  - `[timeline.ts:summarizeToolGroup]` `(items, cwd?) => ToolGroupSummary`.
  - `[timeline.ts:formatToolTitle]` `(item, cwd?) => {verb, detail}`.
  - `[timeline.ts:stripCwdPrefix]` `(text, cwd?)`.
  - `[timeline.ts:extractLatestTurnResponse]` `(items) => string`.
  - `[timeline.ts:shouldClearActiveAfterPollSessions]` and `[timeline.ts:shouldClearActiveAfterPollUpdate]` decide when the active pane must be cleared.
- Text and path functions in `triggers.ts`:
  - `[triggers.ts:detectInputTrigger]` and `[triggers.ts:applyTriggerReplacement]` work with `[triggers.ts:TriggerMatch]` (`kind: 'slash' | 'mention'`).
  - `[triggers.ts:isSafeHttpUrl]`
  - `[triggers.ts:pathToFileUri]`
  - `[triggers.ts:basenameOf]`
  - `[triggers.ts:formatUsage]`
  - `[triggers.ts:parseFenceOpening]` and `[triggers.ts:isFenceClosing]`
  - `[triggers.ts:formatPromptPreview]`
  - `[triggers.ts:formatRelativeTime]`

## Invariants

### Diffs

- `[diff.ts:MAX_LCS_CELLS]` is `40_000`. The LCS runs only when the product of the old and new middle line counts is at most this value. Above it, the middle is printed as all deletions followed by all additions.
- If `oldText` is `undefined`, every line is an addition (`[diff.ts:computeLineDiff]`).

### Markdown and links

- Links: `[triggers.ts:isSafeHttpUrl]` accepts only `http://` and `https://` URLs, matched case-insensitively. Other schemes, such as `javascript:`, `data:`, and `file:`, are rendered as their label only (the URL is dropped) by `[markdown.tsx:renderInline]`.
- Safe links get `target="_blank"` and `rel="noopener noreferrer"`. When `onOpenLink` is set, the click is routed to it with `preventDefault()`.
- No HTML injection: all content is emitted as React text nodes, and `dangerouslySetInnerHTML` is never used (`[markdown.tsx:MarkdownView]`).
- `[markdown.tsx:MarkdownView]` normalizes CRLF line endings to LF. An unterminated fence runs to the end of the input.
- Only backtick fences are recognized (`[triggers.ts:parseFenceOpening]`):
  - The fence must be 3 or more backticks at column 0.
  - The info string must not contain a backtick.
  - The language is the first word of the info string.
- A fence closes only when the closing run of backticks is at least as long as the opening run (`[triggers.ts:isFenceClosing]`).

### Reply retries (`reply-delivery.ts`)

- The waits after failures 1 through 4 are 2 s, 5 s, 12 s, and 25 s. The 5th failure exhausts the reply: `retryInMs` becomes `null` and `nextAttemptAt` becomes `Infinity`.
- `canAttempt` returns false when a delivery is already in flight for the reply, when the reply was already delivered, when it has reached 5 attempts, or until its backoff window has elapsed (`now >= nextAttemptAt`).
- `resetForRetry()` with no argument gives every non-delivered failure one immediate extra attempt: attempts are clamped to at most 4 and `nextAttemptAt` is set to 0.
- `resetForRetry(replyId)` deletes that reply's failure record, which restores all 5 attempts and clears the backoff.

### Poll-event reducer (`[timeline.ts:applyPollEvents]`)

- It never mutates `prev`. `latestSeq` never decreases.
- Events for other sessions are skipped. Events are applied in array order; individual `seq` values are not re-checked.
- `timeline_upsert` replaces an item with the same `id`, or appends a new one.
- `permission_request` deduplicates by `requestId`.
- `turn_finished` sets status to `'error'` if the event has an `error`, otherwise `'idle'`. It also clears `streaming` on all items.
- `session_meta` explicitly sets `archivedAt`, `modeId`, `modelId`, `usage`, `replyToChat`, and `pendingChatReplyId`.

### Timeline grouping (`[timeline.ts:buildTimelineEntries]`)

- 2 or more consecutive groupable tool calls become one `tool_group` with key `'group:' + firstId`.
- A tool call is groupable (`[timeline.ts:isGroupableToolCall]`) when it has `kind === 'tool_call'`, has no diffs, and does not have `status === 'failed'`.

### Input triggers (`[triggers.ts:detectInputTrigger]`)

- Only `/` (at the start of the input after optional leading whitespace, with no whitespace between it and the cursor) and `@` (at the start or after whitespace, with no whitespace or second `@` before the cursor) are triggers.
- A slash command takes precedence over a mention.

## Side Effects

- `[markdown.tsx:CodeBlock]` calls `navigator.clipboard?.writeText(code)` and runs a 1500 ms `setTimeout` to reset the "Copied" label. It keeps local React state.
- `[markdown.tsx:renderInline]` link clicks call `onOpenLink(url)` when it is provided.
- `[reply-delivery.ts:ReplyDeliveryTracker]` keeps mutable per-instance state: the `delivering` and `delivered` sets and the `failures` map. The `delivered` set is never pruned. The tracker starts no timers; callers schedule retries from `retryInMs`. `canAttempt`, `markFailed`, and `[triggers.ts:formatRelativeTime]` read `Date.now()` as a default argument.
- `[diff.ts:computeLineDiff]`, `[timeline.ts:applyPollEvents]`, and the other `timeline.ts` and `triggers.ts` exports are pure: none.

## Verification

- Run: `pnpm --filter claude-agent test` (see `tests/ui-logic.test.ts`)
- Run: `pnpm --filter claude-agent typecheck`
