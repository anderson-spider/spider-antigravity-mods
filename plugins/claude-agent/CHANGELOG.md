# Changelog

## [0.7.2] - 2026-12-07

### Changed

- Slimmed `skills/claude-agent/SKILL.md` frontmatter description and body to cut permanent per-turn context load while keeping tool routing (`claude_open` vs `claude_ask` vs `claude_session`), async reply handoff, and permission guardrails clear.

## [0.7.1] - 2026-12-02

### Fixed

- **Stalled streaming after switching sessions:** The view allows two event polls at a time, one per session (or the catalog). After a switch, the old session's long poll could still be waiting, and the new session's next poll was refused until that old poll ended (up to 25 seconds), so its messages arrived in bursts. A poll is now admitted as soon as the previous poll for the same session has returned (`ui/src/bridge.ts`).
- **State file replaced after a failed read:** When `claude-agent-state.json` existed but could not be read (for example a permission error), the store fell back to an empty state and the next save wrote that over the saved sessions and settings. A save now fails with `Could not read claude-agent-state.json (<code>); nothing was saved.` and leaves the file as it was; reads keep answering from the last state held in memory (`server/store.ts`).

### Changed

- Removed an unreachable branch in the diff builder (`ui/src/lib/diff.ts`) and corrected a comment in `server/fs-helpers.ts`. No behavior change.

## [0.7.0] - 2026-12-01

### Changed

- Removed the `global` left-sidebar entrypoint from `claude_open` so Claude Agent opens exclusively in the conversation-scoped `aux_pane` side pane where auto-reply delivery (`replyToChat`), **To Chat** / **Attach**, and **Touched Files** preview (`com.google.antigravity/toggle-aux-pane`) are supported.

## [0.6.1] - 2026-11-30

### Changed

- Read `SERVER_VERSION` dynamically from `plugin.json` (shared by `server/mcp.ts` and ACP `clientInfo` in `server/session-manager.ts`), and inject `__PLUGIN_VERSION__` from `plugin.json` via Vite into `ui/src/components/App.tsx` so `plugin.json` is the single source of truth across server and UI.
- Eagerly read and cache the bundled `ui/dist/app.html` at MCP server startup in `server/main.ts` (`createBundledHtmlReader`) to prevent UI/server version skew during in-place plugin updates, while keeping live reads when `CLAUDE_AGENT_APP_HTML` is set.

## [0.6.0] - 2026-11-30

### Changed

- Archiving or deleting the currently open session now always clears the main pane immediately (including guarding against in-flight selection races and external poll archive/delete events) instead of leaving archived session details open.
- Replaced the generic onboarding screen when the pane is cleared while other sessions exist with a contextual `No session selected` empty state displaying active/archived session counts and an **Open Sessions** button on narrow viewports.
- Added a subtle **Archive** button (for active sessions) and **Delete** button (for any open session) directly in the main pane header alongside the sidebar actions, keeping the narrow sidebar drawer open while archiving or deleting from the sidebar.

### Added

- Lightweight two-click inline delete confirmation (`Confirm?`, auto-resetting after 3.5s, on `Escape`, or on context change) across both the main pane header and sidebar items.
- Discreet archive and delete toasts, including an **Undo** action on archive that restores the session and reopens it if the pane is still empty.

### Fixed

- Cleared `focusSessionId` in `SessionManager.archiveSession` and gated `pollEvents` `focusValid` on `!focused.archivedAt` so archived sessions are never re-focused automatically on subsequent polls.

## [0.5.1] - 2026-11-28

### Fixed

- Scoped `replyToChat` auto-reply delivery to the owning `aux_pane` via per-turn `ownedReplyToken` and workspace root matching (with a short owner grace window fallback when a host reuses an already-open pane without re-sending `ontoolresult`) so concurrent conversations or `global` views (`canMessage: false`) can never steal or drop pending replies.
- Replaced one-shot auto-reply failure suppression (`failedReplyIdsRef`) with bounded exponential backoff retries (2s, 5s, 12s, 25s), automatic retry on window `focus` / `visibilitychange` recovery, `ack_reply` retries with local delivery deduplication, manual **To Chat** acknowledgement, surfaced `ui/message` failure reasons, and a persistent **Retry Send** alert banner if all automatic retries fail.
- Fixed `claude_ui_poll` sleeping up to 12s when unnotified pending replies were ready, woke poll waiters immediately on `release_reply`, batched turn completion (`pendingChatReply` + `emitMeta` + `bumpCatalog` + `turn_finished`) atomically, raised the claim lease to 30s, and enforced the 4-call total in-flight semaphore cap across interactive and polling calls in `ServerBridge`.

## [0.5.0] - 2026-11-28

### Changed

- Removed `plan`, `default`, and `acceptEdits` permission modes across the server, MCP tools, and UI so only `auto` and `bypassPermissions` remain available (filtering ACP-advertised mode lists and migrating legacy persisted defaults to `auto`).
- Default new sessions to `auto` mode, `opus` model, and `high` reasoning effort (when advertised via ACP `thought_level` / `effort` config options), and added optional `effort` overrides on `claude_open` and `claude_ask` plus `defaultEffort` persistence in **Save as default**.
- Switched `claude_ask` from `plan` mode to `auto` mode while preserving its turn lock and automatic permission-prompt declination so synchronous consultations never hang.
- Allowed explicit `mode: "bypassPermissions"` on `claude_open` while keeping `bypassPermissions` blocked from being saved as the global default.

## [0.4.0] - 2026-11-27

### Added

- Auto-collapse `ThoughtBlock` disclosures as soon as thinking completes (`streaming: true -> false`), finalizing active thoughts on the server immediately when Claude transitions to a tool call or message chunk while still letting users expand them manually.
- Cross-session pending permission alert bar (`.perm-alert-bar`) in the panel header whenever another session is waiting for approval (`pendingPermissionCount > 0`), backed by live `catalogVersion` bumps on permission request, resolution, and cancellation.
- **Load earlier messages** button at the top of long threads when bootstrap truncates history (`truncatedItems: true`), fetching the full session transcript via `claude_ui_session(action: "get")` while preserving scroll position.
- **Save as default** action in the Session Options popover to persist the current mode and model via `claude_ui_fs(action: "save_prefs")`, blocking `bypassPermissions` as a persisted default in both the UI and server.

## [0.3.2] - 2026-11-27

### Fixed

- Fixed header workspace chip (`.session-cwd-chip`) clipping and missing folder icon by keeping `flex-shrink: 0` on the icon, moving `.truncate` to an inner text span so ellipsis renders cleanly, and widening `max-width` (`240px` / `140px` on narrow panes).

## [0.3.1] - 2026-11-27

### Fixed

- Live session catalog synchronization in `claude_ui_poll`: allow polling with an optional `sessionId` (so empty/welcome panels stay live), push updated `sessions` lists via `catalogVersion`, and emit `focusSessionId` when `claude_open` dispatches or focuses a session so an already-open `aux_pane` or `global` panel switches immediately to the new conversation.

## [0.3.0] - 2026-11-27

### Added

- Automatic async reply delivery (`replyToChat`, default `true` when `claude_open` receives a `prompt`): the open `aux_pane` receives cross-session `pendingReplies` notifications, atomically claims the completed turn (`claim_reply` / `ack_reply` / `release_reply`), and posts Claude's full turn response back into the Antigravity chat via `@modelcontextprotocol/ext-apps` `app.sendMessage()` so the agent resumes automatically without timeouts.
- `claude_session` `action: "wait"` (5–60s window, default 25s, with MCP progress heartbeats) to wait on a running asynchronous turn without ever cancelling it, serving as a reliable fallback when the side pane is closed or in headless sessions.
- `Auto-reply` status chip in `SessionControlBar` while an auto-reply turn is running in the side pane.

### Changed

- Increased response capture limit to 24,000 characters and joined all assistant message blocks from the latest turn across auto-reply, manual **To Chat** / **Attach**, and `claude_session` (`get` / `wait`).
- Updated `claude_open`, `claude_ask`, `claude_session`, and `SKILL.md` guidance to prefer asynchronous `claude_open` (with `mode: "plan"` for read-only reviews) for multi-file or long-running tasks.

## [0.2.0] - 2026-11-27

### Changed

- Default new sessions to permission mode `auto` (when supported, falling back to `default`; `claude_ask` remains strictly read-only `plan`) and model `opus` (resolved against the ACP agent's advertised model catalog, falling back gracefully to the agent's default model when Opus is unavailable).
- Apply model selection before permission mode during session setup and `claude_open` so ACP agents that gate `auto` mode on model capabilities activate `auto` cleanly without falling back.
- Reapply preserved/default model and mode settings when `session/load` falls back to `session/new`, avoid false alias matches against `opusplan` or `default`, and render model config options in `SessionControlBar` even when advertised only via `configOptions`.

## [0.1.0] - 2026-11-27

### Added

- Initial release of the `claude-agent` Antigravity MCP App plugin backed by `@agentclientprotocol/claude-agent-acp`.
- Zero-dependency Node 22.18+ TypeScript MCP server with ACP stdio client, binary discovery cascade (`CLAUDE_AGENT_ACP_BIN` -> `PATH` -> `npx`), secret redaction, atomic `${PLUGIN_DATA}` session persistence with Antigravity-scoped session filtering and archiving (auto-archiving completed one-shot `claude_ask` and stale idle sessions), and view-isolated cursor-based long-polling with chunk coalescing.
- Model-facing tools (`claude_open`, `claude_ask`, `claude_session`) and app-only UI tools (`claude_ui_*`) plus bundled `claude-agent` skill.
- Single-file React 19 MCP App UI (`ui://claude-agent/app.html`) supporting `aux_pane` and `global` entrypoints as an agent-driven monitor and approval console with streaming Markdown, collapsible prompt/thinking/plan disclosures, grouped tool call timelines with inline diffs, interactive permission approvals, active vs. collapsible Archived sidebar sessions with manual archive/restore actions, Touched Files and Session Options popovers, usage/cost tracking, native `<dialog>` ACP diagnostics, and Antigravity file/context/chat bridge actions.
