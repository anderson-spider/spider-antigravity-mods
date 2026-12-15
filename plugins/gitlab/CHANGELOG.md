# Changelog

## 0.9.1 - 2026-12-15

- Align review consent rules across `skills/gitlab/SKILL.md` and `skills/gitlab-code-review/SKILL.md`: requesting an MR code review (even in manual chat without writing "as drafts") authorizes `allowOthers: true` for private `draft: true` notes only, while honoring explicit chat-only review requests.
- Harden large-MR diff handling in `skills/gitlab-code-review/SKILL.md`: prefer local `git diff --stat` and `git diff "$BASE"..."$MR_HEAD"` (skipping lockfiles and minified/generated bundles) when a local checkout is available, and paginate `gitlab_mr diff` (`page`/`files`) while explicitly reporting any files omitted by GitLab as `too_large` or `collapsed` when reviewing without a local checkout.
- Tighten `gitlab-code-review` skill contract assertions in `tests/ui-logic.test.ts` and rebuild `ui/dist/app.html` with `__PLUGIN_VERSION__ = "0.9.1"`.

## 0.9.0 - 2026-12-15

- Add bundled **`gitlab-code-review`** skill (`skills/gitlab-code-review/SKILL.md` + `references/smells.md`) for critical multi-axis GitLab MR code reviews without bloating routine `gitlab` skill context:
  - Runs read-only preflight checks (invalid ref / empty diff refusal, existing `unresolved` threads and `drafts`, local worktree/checkout `HEAD` vs MR head `sha`, untrusted-data guard) and read-only **Base Drift & Merge Safety** checks against the updated target branch (`git rev-list --count`, `git merge-tree --write-tree`, and overlapping target commits since `merge-base` for semantic/silent conflicts on non-rebase merges, with fallback when no local checkout exists).
  - Separates review into three independent read-only axes (parallel subagents with explicit anti-recursion guard, or isolated sequential passes): **Correctness, Security & Base Drift**, **Standards & Smells** (repo docs always override; Fowler's 12 code smells as labelled heuristics skipping linter/CI style), and **Spec & Scope** (citing MR description/issues/spec files, or reporting `No spec available`).
  - Re-verifies every candidate finding directly against actual files, live diff, and `target` in the main agent, re-checks head `sha` before saving drafts, enforces a strict private draft-note gate (keeping subjective smells report-only and creating zero drafts if nothing qualifies), and outputs a three-section chat report with the worst issue per axis.
- Route the MR Dashboard **Review MR** handoff prompt (`buildHandoffPrompt('review', ...)` in `ui/src/lib/handoff.ts`) through `gitlab-code-review` while keeping core guardrails inline for `Copy review` portability, add a cross-pointer in `skills/gitlab/SKILL.md`, and rebuild `ui/dist/app.html`.

## 0.8.7 - 2026-12-10

- Strengthen the **Review MR** handoff prompt (`buildHandoffPrompt('review', ...)` in `ui/src/lib/handoff.ts`) and `skills/gitlab/SKILL.md`: enforce draft-only findings with `allowOthers: true` for others' MRs (never public comments, publishing, approving, or empty drafts), keep local checkouts/worktrees read-only with `HEAD` vs MR head `sha` checks before reviewing and before saving drafts, read existing `unresolved` threads and `drafts` first to avoid duplicates, focus on bugs/regressions/broken contracts/security/missing tests over linter-enforced style, and extend the untrusted-data guard to MR title/description, diff, and comments.

## 0.8.6 - 2026-12-07

- Slimmed `skills/gitlab/SKILL.md` frontmatter description and body to reduce per-turn context load, removing schema duplication with `server/tools.ts` while keeping the full tool/action map, targeting rules, explicit-consent guardrails, draft-note/humanizer voice rules, and `glab` fallbacks.

## 0.8.5 - 2026-12-07

- Instruct the **Review MR** handoff prompt (`buildHandoffPrompt('review', ...)` in `ui/src/lib/handoff.ts`) and the `gitlab` skill (`skills/gitlab/SKILL.md`) to write concise, natural review comments and draft notes in a casual peer voice matching the user's writing rules, running them through the `humanizer` skill in embedded mode when available.

## 0.8.4 - 2026-12-07

- Update the **Review MR** handoff prompt (`buildHandoffPrompt('review', ...)` in `ui/src/lib/handoff.ts`) to instruct the agent to use the active local worktree when present, or otherwise check whether the MR's source branch is already checked out locally and fetch/check it out before reviewing (with an untrusted-identifiers guard matching `conflicts`). **Attach** remains summary-only.

## 0.8.3 - 2026-12-02

- Stop the dashboard from replacing a state file it could not read: when `dashboard-state.json` exists but the read fails (for example a permission error), saving preferences, a view, a viewed mark, or a repo now fails with `Could not read dashboard-state.json (<code>); nothing was saved.` and the file stays as it was. Before, the store fell back to the default state and the save wrote that over the saved views, repos, and viewed marks. Reads keep answering from the last state held in memory.
- Keep the newest viewed files when an MR passes the 1,000 viewed-paths cap. The store kept the first 1,000 and dropped the path that was just marked, so the mark seemed not to stick.
- Remove a misplaced JSDoc line above the helper re-exports in `server/run.ts`. Comment-only.

## 0.8.2 - 2026-12-02

- Correct the stale header and JSDoc in `server/schema.ts`: they pointed to files that do not exist in this repository (`register.tsx`, `hooks/schema.ts`, `scripts/plugin-template/hooks/schema.ts.tmpl`, `scripts/check-consistency.mjs`, `types/index.d.ts`) and to a `McpToolInputs` type that is really `ToolInputs` in `server/inputs.ts`. Comment-only change; the compiled behavior is unchanged.

## 0.8.1 - 2026-12-02

- Keep the typed text when a GitLab write fails: `runAction` in `App.tsx` now resolves `true`/`false`, and the comment, reply, and edit composers in `DiscussionsTab` and the line-comment, reply, and edit composers in `CodeDiffTab` clear only after a successful write (via the new `submitDraft` helper in `ui/src/lib/actions.ts`, covered in `tests/ui-logic.test.ts`). The failure toast is unchanged.

## 0.8.0 - 2026-12-01

- Add granular **Fix** and accumulative **Add to chat** (`Copy fix` / `Copy context` in `global` sidebar) actions on review discussions (`DiscussionsTab` and inline `CodeDiffTab` threads) and failing/canceled CI jobs (`SummaryTab`, auto-fetching `errors` log excerpts on demand with a `Preparing…` indicator).
- Route granular `Fix` handoffs to the active conversation in `aux_pane` while keeping broad MR handoffs (`Review MR`, `Explain MR`, `Fix pipeline`, `Address N`, `Resolve conflicts`) opening new background conversations (`target: 'new'`), and add an `In chat (N)` clearable chip when multiple context items are attached.
- Add inline **Reply** (with draft support), inline **Edit** for your own notes and private draft notes, and **Add to chat** directly inside the line-diff composer (`CodeDiffTab`).
- Add **Resolve conflicts** (when `conflicts` is true) and **Explain MR** / **Close MR** (with 2-click inline confirmation) / **Reopen MR** / **Copy link** / **Copy !iid** in the MR header overflow menu across all MR states.
- Upgrade `DiscussionsTab` with T3 Code-style **Filter** (`Bot comments` and `Resolved` checkboxes hidden by default, propagating `author.bot` from `gitlab_ui_detail`), **Newest first / Oldest first** sorting, and 1-line collapsible resolved threads.
- Credit [T3 Code](https://github.com/pingdotgg/t3code) (`pingdotgg/t3code`, MIT) for inspiring the granular review actions and discussion filtering UX.

## 0.7.0 - 2026-12-01

- Expose explicit copy-to-clipboard Agent Handoff buttons (`Copy review`, `Copy fix CI`, `Copy N threads`) in the `global` sidebar (and any host without `ui/message` or `updateModelContext`), complete with copy icons, transient check confirmation on the clicked button, and accurate clipboard failure messaging, while keeping `Attach` scoped to conversation panes.
- Extract pure Agent Handoff helpers into `ui/src/lib/handoff.ts` with unit test coverage in `tests/ui-logic.test.ts`, and add an off-screen `document.execCommand('copy')` fallback in `copyText` when `navigator.clipboard.writeText` is blocked by sandbox permissions.

## 0.6.1 - 2026-11-30

- Read `SERVER_VERSION` dynamically from `plugin.json` in `server/mcp.ts` and inject `__PLUGIN_VERSION__` from `plugin.json` via Vite into `ui/src/components/App.tsx` so `plugin.json` is the single source of truth across server and UI.
- Eagerly read and cache the bundled `ui/dist/app.html` at MCP server startup in `server/main.ts` (`createBundledHtmlReader`) to prevent UI/server version skew during in-place plugin updates, while keeping live reads when `GITLAB_DASHBOARD_HTML` is set.
- Harden `server/store.ts` (`readDisk`) to back up corrupt `dashboard-state.json` files to `dashboard-state.json.corrupt-<timestamp>` before falling back to `defaultState()`, without creating backup files on `ENOENT`.

## 0.6.0 - 2026-11-30

- **Fix stale MR list, open MR details, pipelines, diffs, and job logs across focus loss and continuous use:**
  - Replace the frozen 1-second `countdownRef` tick decrement in `App.tsx` with a wall-clock adaptive sync engine (`ui/src/lib/sync.ts`) that suspends polling when `document.hidden` is true, resumes immediately via Stale-While-Revalidate (SWR) on `visibilitychange`, `window.focus`, `pageshow`, `online`, MCP App `hostcontextchanged`, and repeated `ontoolresult` invocations (guarded by a 3s cooldown), without blanking already-rendered MR data.
  - Adopt a **live-oriented adaptive sync** strategy (chosen over fixed 60s polling, which lags during active CI and fails on focus recovery, and manual-only refresh, which leaves approvals/CI/blockers stale): poll active open MR details every `10s` when focused (`25s` when visible/blurred) while a pipeline is active (`created`, `waiting_for_resource`, `preparing`, `waiting_for_callback`, `pending`, `running`, `scheduled`) or `mergeStatus` is `checking`/`unchecked`, revert automatically to idle cadence (`30s` focused / `60s` blurred list) and sync the list when pipelines reach a terminal state, and apply exponential backoff (`30s -> 60s -> 120s -> 300s`) on errors while suppressing background toast spam.
  - Add bidirectional cross-cache reconciliation (`reconcileTabsFromList`, `reconcileListFromDetail`, `didMrChangeBetweenListAndDetail`), SWR refresh when switching to stale background tabs, head-SHA diff invalidation (`shouldInvalidateDiff`, including after `rebase`), and full cache purging in `closeTab` and "Close all tabs".
  - Add a manual **Refresh** button and live/freshness status indicator to the MR detail header alongside an updated adaptive status pill in `MrListColumn.tsx`.
  - Update `SummaryTab.tsx` (`reconcileSummaryPipelineState`) to re-fetch logs for expanded active or newly finished jobs (preserving visible log output during SWR refresh) and auto-expand newly failed jobs when a new pipeline runs or a job transitions to `failed`.
  - Add `fetchedAt` timestamps to `gitlab_ui_detail` and `gitlab_ui_diff` server payloads (`server/dashboard.ts`, `ui/src/types.ts`) and add mocked unit test coverage (`tests/sync.test.ts` and `tests/dashboard.test.ts`).

## 0.5.2 - 2026-11-27

- Fix collapsed/clipped diff cards in the **Code** tab caused by flex shrinking on `overflow: hidden` cards inside `.diff-scroll`: switch file cards to `flex-shrink: 0` with `overflow: clip`, add sticky file headers, defer off-screen file cards (`content-visibility: auto`), and pin inline review threads inside the visible horizontal viewport when long lines scroll.
- Replace the flat Changed Files list with a path-compressed collapsible directory tree (`buildDiffFileTree`), quick file filter, per-file comment indicators, both `+add` / `-del` stats, split muted directory + bold filename headers, soft line-wrap toggle, Collapse/Expand all controls, and full line-comment support on both sides of Split diffs.
- Streamline detail-pane vertical chrome by consolidating the header, branch flow (`source → target` with click-to-copy), Worktree popover chip (removing the duplicate `Sync` button and permanent path banner), secondary MR action overflow menu (`Draft`, `Rebase`), and unified underline sub-tabs + pipeline jump + Agent Handoff bar.
- Redesign the MR sidebar with a symmetrical 2×2 filter grid, `/` search shortcut, Reset filters button, smart redundant project-name hiding when viewing a single repository, cleaner 2-to-3 line MR row hierarchy with left accent selection bar, and container-query responsive stacking on narrow panes.
- Migrate Merge confirmation and Save View modals to native `<dialog>` elements (`showModal()`, `closedby="any"` with pointer fallback, `::backdrop` scroll containment), standardize thin scrollbars (`scrollbar-color` / `scrollbar-width` with WebKit fallback), auto-load error logs for initially expanded failed CI jobs with a Copy log action, and support `Cmd/Ctrl+Enter` comment submission.

## 0.5.1 - 2026-11-26

- Fix missing Agent Handoff action buttons (`Review MR`, `Fix failing pipeline`, `Address N threads`) in hosts that advertise `updateModelContext` without `message`: render the buttons whenever `message` or `updateModelContext` is available, probe `ui/message` once with a 5s timeout (caching supported/rejected state), and fall back gracefully to attaching the prompt to chat context and/or copying it to the clipboard.
- Add an in-flight `handoffBusy` guard to prevent duplicate handoffs on rapid clicks, and verify clipboard writes asynchronously before reporting copy success in toasts.
- Normalize pipeline status to lowercase across REST list and detail payloads (`server/dashboard.ts`) and match failed pipeline states case-insensitively in the UI (`App.tsx`).

## 0.5.0 - 2026-11-25

- Add multi-root MCP `roots/list` discovery (`foldersOf` and `CallContext.cwds`) so every workspace root is automatically detected alongside persistent registered local repositories (`Repos` popover, backed by `dashboard-state.json`).
- Add multi-repo batched MR listing in **All projects** scope (`scope: 'projects'`, 3 projects per GraphQL query with max concurrency 4, CE-safe fallback, and per-project REST isolation), plus `My MRs (all hosts)` (`scope: 'mine'`), `Waiting on me` and `Others` involvement filters, `you` review pill, and graceful fallback banner when no repositories are tracked yet.
- Add isolated git worktree checkout (`Checkout` / `Sync`) and safe removal (`Remove` with strict path containment inside the managed worktree root and 2-click force confirmation for uncommitted or unpushed changes), including fork MR support via GitLab's `merge-requests/<iid>/head` ref.
- Route Agent Handoff actions (`Review MR`, `Fix failing pipeline`, `Address N threads`) to new Antigravity conversations (`_meta['com.google.antigravity/message'].target = 'new'`) with branch and local worktree context, and add descriptive tooltips across header and Agent bar actions.

## 0.4.0 - 2026-11-25

- Add an interactive **GitLab MR Dashboard** MCP App (`ui://gitlab/mr-dashboard.html`) served directly by the `gitlab_gitlab` MCP server with **Global** (full-page sidebar) and **Aux Pane** (side pane beside chat) entrypoints.
- Enrich MR lists via GitLab GraphQL (`/api/graphql`) in a single request per host (pipeline status, approvals, real label hex colors, `+add / -del` stats) with automatic fallback to REST v4 for older/restricted instances.
- Support context-smart scoping (current repository in `aux_pane` with one-click toggle to all projects; multi-host/cross-project inbox grouped by Reviewing / Authored in Global view), qualifier search (`label:`, `author:`, `draft:`, `checks:`), `Merge readiness` sorting, Saved Views, and visibility-aware 60s auto-refresh.
- Add resizable master-detail split layout with multi-MR tabs (and responsive List ↔ Detail navigation in narrow panes), three detail tabs (**Summary** with Markdown, blockers, approvals, pipeline jobs, and inline job logs; **Discussions** with unresolved filter, replies, resolve/unresolve, and private draft notes; **Code** with Unified/Split diff toggle, file index, syntax highlighting, inline line comments, and per-SHA `Viewed` marks), guarded Merge confirmation modal, and capability-gated Agent Handoff actions in `aux_pane`.
- Persist UI preferences, Saved Views, and `filesViewed` state (never credentials) in `${PLUGIN_DATA}` via `--data-dir=${PLUGIN_DATA}` in `mcp_config.json`.
- Keep the MCP server runtime 100% zero npm dependencies; bundle the React MCP App into a committed single-file `ui/dist/app.html` using dev-only build dependencies.

## 0.3.1 - 2026-11-25

- Consolidate GitLab remote, token, and API error resolution into `server/run.ts` with a single-pass token parser, unified host validation, and single `git` remote lookup on fallback.

## 0.3.0 - 2026-11-23

- Remove `GITLAB_MCP_DEFAULT_HOST` and `options.defaultHost`. Outside a GitLab repository without `host`, the server still auto-targets the sole configured host when only one host exists in `GITLAB_MCP_TOKENS`; when multiple hosts are configured, it refuses and lists the configured hosts so `host` can be passed explicitly.

## 0.2.0 - 2026-11-23

- Declare `GITLAB_MCP_TOKENS` in `mcp_config.json` `variables` so Antigravity prompts for credentials natively in `/plugin` and **Customizations > Installed** instead of requiring manual shell/`launchctl` exports.
- Update root and plugin installation documentation to use `agy plugin install` as the primary installation and update path, moving `git clone` + symlink to development instructions.
- Update the missing-token error message to reference Antigravity plugin settings alongside environment variables, treat an unexpanded `${...}` placeholder as unset, and align MCP `SERVER_VERSION` with `plugin.json` (`0.2.0`).

## 0.1.0 - 2026-11-23

- Initial standalone Antigravity release of the GitLab plugin (`gitlab_gitlab` MCP server and `gitlab` skill).
- Portable `mcp_config.json` using `node` and `${PLUGIN_ROOT}/server/main.ts`.
- Simplified credential configuration via `GITLAB_MCP_TOKENS` (`host=token` pairs) and optional `GITLAB_MCP_DEFAULT_HOST`.
- Automatic single-host fallback outside GitLab repositories, and clear error listing configured hosts when multiple hosts exist without a default.
- Cross-platform `file://` root handling (`fileURLToPath`) and neutral, language-agnostic `SKILL.md`.
