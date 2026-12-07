# session-lens/cli

## Overview

The Antigravity CLI (`agy`) status line integration. It has two files:

- `statusline-config.mjs` installs or removes a managed `statusLine` command
  in the CLI's `settings.json`, and renders the one-line ANSI capsule.
- `statusline.mjs` is the command the CLI runs on every refresh. It reads
  `StatusLineData` JSON from stdin, combines it with metrics from the local
  conversation SQLite database and the backend's `cli-status-snapshot.json`,
  and prints one line.

It reuses `../backend` readers and metrics and the `../shared` display rules.
`../backend/api-actions.mjs` and `../mcp/main.mjs` call
`ensureCliStatusLineConfigured` when the `enableCliStatusLine` setting changes
and when the server starts.

## Interface

### `statusline-config.mjs`
- `resolveCliSettingsPath(env, homeDir)`: returns `<ANTIGRAVITY_GEMINI_DIR or <home>/.gemini>/antigravity-cli/settings.json`. [statusline-config.mjs:resolveCliSettingsPath]
- `resolvePreferredCliStatusLineScriptPath({env, homeDir, fallbackHere})`: returns the installed `<gemini>/config/plugins/session-lens/cli/statusline.mjs` when it exists, otherwise `<PLUGIN_ROOT>/cli/statusline.mjs`. [statusline-config.mjs:resolvePreferredCliStatusLineScriptPath] [../backend/config.mjs:PLUGIN_ROOT]
- `detectNodeOnSystemPath(env, platform)`: returns true when a `node` binary (or `node.exe`/`node.cmd` on win32) is on PATH. [statusline-config.mjs:detectNodeOnSystemPath]
- `buildCliStatusLineCommand(scriptPath, {platform, execPath, nodeOnPath})`: builds the shell command string for `statusLine.command`. [statusline-config.mjs:buildCliStatusLineCommand]
- `isManagedCliStatusLineCommand(cmd)`: returns true when a command points at this plugin's `cli/statusline.mjs`, or at the legacy `cli-statusline.mjs`. [statusline-config.mjs:isManagedCliStatusLineCommand]
- `applyCliStatusLineToSettingsObject(rawObj, {enabled, command, stackWithDefault})`: pure function. Returns `{changed, object, ...reasonFlags}`. [statusline-config.mjs:applyCliStatusLineToSettingsObject]
- `ensureCliStatusLineConfigured({enabled, env, homeDir, scriptPath, platform, execPath, nodeOnPath})`: installs or removes the managed block. Returns `{checked, updated, reason?, error?, command?, settingsPath?}` and never throws. [statusline-config.mjs:ensureCliStatusLineConfigured]
- `cliDisplayWidth(str)`: visible column count, ignoring SGR escapes and counting wide CJK/emoji as 2. `parseCliModelAndEffort(name, effort)`: returns `{modelName, effort}`. [statusline-config.mjs:cliDisplayWidth] [statusline-config.mjs:parseCliModelAndEffort]
- `formatCliStatusLineCapsule(slotCtx, options)`: renders the status string. With a positive terminal width it lays out three columns (left hint, metrics, mode/model). [statusline-config.mjs:formatCliStatusLineCapsule]

### `statusline.mjs`
- `resolveCliLocalSessionMetrics({cliRoot, stdinData, nowMs})`: finds the current conversation `.db` and returns `{found, cascadeId, stepCount, runningRootCount, runningSubCount, tps, avgTps, ttft, stepCost, sessionCost, cacheHitPct, latestPromptTokens, sessionTokens, usedPct, cacheCollapseStreak}`. [statusline.mjs:resolveCliLocalSessionMetrics]
- `buildMergedCliCapsuleContext({stdinData, localMetrics, snapshot, nowMs})`: merges the three sources into the `slotCtx` that `formatCliStatusLineCapsule` consumes. [statusline.mjs:buildMergedCliCapsuleContext]
- `runCliStatusLineMain(argv)`: with `--install` or `--uninstall`, prints the JSON result of `ensureCliStatusLineConfigured`. Otherwise it reads stdin and prints one status line. [statusline.mjs:runCliStatusLineMain]
- CLI entry: `node cli/statusline.mjs [--install|--uninstall]`, or an `import('<file-url>#autorun')` command. It reads stdin fields `agent_state`, `subagents`, `context_window.*`, `cost.total_usd`, `quota`, `model.*`, `cwd`, `conversation_id`/`conversationId`/`session_id`/`sessionId`, `transcript_path`/`transcriptPath`, `terminal_width`, `cycle_mode`, and `vim.mode`. [statusline.mjs:isDirectEntry] [statusline.mjs:runCliStatusLineMain]

## Invariants
- User-owned configuration is never overwritten or removed:
  - A `statusLine` with a non-empty command that this plugin does not manage returns `custom_command_preserved`.
  - A `statusLine` that is not an object returns `custom_statusline_preserved`.
  - A file that fails to parse (`invalid_json`) or is not an object (`non_object_json`) is never rewritten.

  [statusline-config.mjs:applyCliStatusLineToSettingsObject] [statusline-config.mjs:ensureCliStatusLineConfigured]
- A command counts as managed only if it matches `/(?:^|[\\/\s"'])(?:cli-statusline\.mjs|cli[\\/]statusline\.mjs)(?:#autorun)?(?:["')\s]|$)/i`. [statusline-config.mjs:isManagedCliStatusLineCommand]
- When enabled, the managed block forces `type:'command'`, the `command`, `enabled:true`, `padding` (the previous non-negative integer, or 0), and `stack_with_default`, and keeps any other keys. If those fields already match, nothing is written. [statusline-config.mjs:applyCliStatusLineToSettingsObject]
- `ensureCliStatusLineConfigured` never passes `stackWithDefault`, so it always writes `stack_with_default: false`. An empty command returns `empty_command`, and any thrown filesystem error returns `reason: 'io_error'` with `error` set to its message. [statusline-config.mjs:ensureCliStatusLineConfigured] [statusline-config.mjs:applyCliStatusLineToSettingsObject]
- On win32 the command never contains double quotes. A script path with spaces becomes `node --input-type=module -e import('<percent-encoded file URL>#autorun')`. On other platforms the command is `node "<script>"`, or `"<execPath>" "<script>"` when node is not on PATH. [statusline-config.mjs:buildCliStatusLineCommand] [statusline-config.mjs:toPercentEncodedFileUrl]
- `ensureCliStatusLineConfigured` does nothing in the following cases:
  - Test runtime (`test_sandbox_skipped`), unless `SESSION_LENS_ALLOW_TEST_CLI_SETTINGS=1` (or legacy `USAGE_MONITOR_ALLOW_TEST_CLI_SETTINGS=1`).
  - The `antigravity-cli` directory does not exist (`cli_dir_missing`). It never creates that directory.

  [statusline-config.mjs:ensureCliStatusLineConfigured] [../backend/runtime-env.mjs:isTestRuntime]
- Settings writes keep the file's EOL style and indent with 2 spaces. They go to `<settings>.tmp-<pid>` and are then renamed over the target. If that fails, the temp file is unlinked and the file is written directly. [statusline-config.mjs:ensureCliStatusLineConfigured]
- Snapshot freshness, measured from `snapshot.updatedAtMs`:
  - Running and waiting counts and `activeConversation` are used only within 20 s (`SNAPSHOT_LIVE_RUNNING_TTL_MS`).
  - Quotas are used only within 6 h (`SNAPSHOT_QUOTA_TTL_MS`).
  - A local summary counts as running only if it was modified within 10 min (`CLI_RUNNING_STALE_MS`).

  [statusline.mjs:SNAPSHOT_LIVE_RUNNING_TTL_MS] [statusline.mjs:SNAPSHOT_QUOTA_TTL_MS] [statusline.mjs:CLI_RUNNING_STALE_MS]
- When `SESSION_LENS_DATA_DIR` or legacy `USAGE_MONITOR_DATA_DIR` is set, only `CLI_STATUS_SNAPSHOT_FILE` is read. Otherwise the freshest `updatedAtMs` wins among that file and the `antigravity` and `antigravity-cli` sidecar panel copies (`session-lens`, plus legacy `usage-monitor` fallbacks). [statusline.mjs:loadFreshestCliStatusSnapshot] [../backend/config.mjs:CLI_STATUS_SNAPSHOT_FILE]
- Stdin is skipped when it is a TTY. Otherwise it is read for at most 220 ms, and only a non-null JSON object or array is accepted. [statusline.mjs:readStdinJsonWithTimeout]
- The conversation ID is resolved in this order:
  1. A UUID from stdin `conversation_id`/`conversationId`/`session_id`/`sessionId` or, when none of those is set, from `ANTIGRAVITY_CONVERSATION_ID`. The environment variable is read only when stdin parsed to a JSON object.
  2. A UUID path segment in `transcript_path`.
  3. A `conversations_fts` workspace match on `cwd`, tried only when steps 1 and 2 found nothing.
  4. The newest non-subagent `.db` in `<cliRoot>/conversations`, or the newest `.db` when every file belongs to a subagent.

  An ID from steps 1-3 is used only if `<cliRoot>/conversations/<cid>.db` exists; otherwise step 4 applies. A subagent switches to its root conversation's `.db` when that file exists. [statusline.mjs:extractConversationIdFromStdin] [statusline.mjs:findConversationIdByWorkspaceFts] [statusline.mjs:resolveCliLocalSessionMetrics]
- `usedPct` comes from stdin `context_window.used_percentage` first, then local metrics, then a fresh snapshot. A snapshot's `activeConversation` is used only when its `cascadeId` matches the local one, or when there is no local `cascadeId`. [statusline.mjs:buildMergedCliCapsuleContext]
- Quotas come from a fresh snapshot. When the snapshot quotas are stale or absent, they are built from the stdin `quota` object: one pool per non-disabled bucket with a numeric `remaining_fraction`, keyed `Claude & GPT` for third-party names and `Gemini` otherwise. [statusline.mjs:buildStdinFallbackQuotas] [statusline.mjs:buildMergedCliCapsuleContext]
- A non-empty `NO_COLOR` disables every SGR code; an empty `NO_COLOR` leaves color on. Locale `auto` becomes `pt-BR` when the first non-empty value of `LC_ALL`/`LC_MESSAGES`/`LANG` starts with `pt`, and `en-US` otherwise. When all three are unset, `globalThis.navigator.language` is checked the same way before falling back to `en-US`. Slots come from `normalizeTopbarCapsuleSlots` and are joined with ` | `. [statusline.mjs:runCliStatusLineMain] [statusline-config.mjs:detectCliHostLocale] [statusline-config.mjs:formatCliStatusLineCapsule]
- Capsule extras:
  - Unless `showMultiSession` is false, a `● N active · M sub` prefix (Portuguese `ativo`/`ativos`) comes before the slots.
  - A `⚠ cache ×N` alert slot is appended when `cacheCollapseStreak` is 3 or more.
  - With a terminal width, one column is reserved and four three-column layouts are tried in order: full left, short left, short left with a compact center and no effort label, then no left segment. If none fits, the full capsule is returned when it fits, and otherwise only the slots.

  [statusline-config.mjs:formatCliStatusLineCapsule] [statusline-config.mjs:cliComposeBalancedThreeColumn]
- When the `enableCliStatusLine` setting is `false`, nothing is printed. Rejections in direct-entry auto-run are swallowed and `process.exitCode` is set to 0, so the CLI never sees a failure. [statusline.mjs:runCliStatusLineMain] [statusline.mjs:isDirectEntry]

## Side Effects
- Reads and may rewrite `<gemini>/antigravity-cli/settings.json`, through a temp file `settings.json.tmp-<pid>` and a rename. [statusline-config.mjs:ensureCliStatusLineConfigured]
- Probes PATH directories, the `antigravity-cli` directory, and the installed script path with `existsSync`. [statusline-config.mjs:detectNodeOnSystemPath] [statusline-config.mjs:resolvePreferredCliStatusLineScriptPath]
- Environment variables read:
  - `ANTIGRAVITY_GEMINI_DIR`, `PATH`/`Path`/`path`, `SESSION_LENS_ALLOW_TEST_CLI_SETTINGS` / `USAGE_MONITOR_ALLOW_TEST_CLI_SETTINGS`, `LC_ALL`, `LC_MESSAGES`, `LANG`
  - `SESSION_LENS_DATA_DIR` / `USAGE_MONITOR_DATA_DIR`, `ANTIGRAVITY_CONVERSATION_ID`, `NO_COLOR`

  [statusline-config.mjs:ensureCliStatusLineConfigured] [statusline-config.mjs:detectCliHostLocale] [statusline.mjs:runCliStatusLineMain] [statusline.mjs:extractConversationIdFromStdin]
- Reads stdin, plugin settings (`loadSettings`), and the snapshot JSON files. It never writes the snapshot; `../backend/telemetry-builder.mjs` does. [statusline.mjs:readStdinJsonWithTimeout] [statusline.mjs:loadFreshestCliStatusSnapshot]
- Importing `../backend/config.mjs` and `../backend/model-pricing.mjs` has load-time side effects:
  - The whole `<DATA_DIR>/trajectory_usage_cache.json` is loaded.
  - A `process.once('exit')` flush is registered, which rewrites that cache if hydration migrated entries.
  - `pricing-catalog.json` and `plugin.json` are read.

  [../backend/config.mjs:localTrajectoryStore] [../backend/trajectory-store.mjs:createTrajectoryCacheStore] [../backend/pricing-catalog.mjs:rebuildActiveCatalog]
- Read-only SQLite access:
  - `<cliRoot>/conversation_summaries.db`: `SELECT ... FROM conversations_fts WHERE chunk_index = -1 ... LIMIT 40`, plus the summary index.
  - `<cliRoot>/conversations/<cid>.db`: through `readLocalSqliteTrajectory`.

  [statusline.mjs:findConversationIdByWorkspaceFts] [../backend/cli-sqlite-reader.mjs:readLocalSqliteTrajectory]
- Scans `<cliRoot>/conversations` with `readdirSync`/`statSync`. Reads `<cliRoot>/settings.json` as a fallback for the model name. [statusline.mjs:resolveCliLocalSessionMetrics] [statusline.mjs:runCliStatusLineMain]
- Writes one status line (or the install/uninstall JSON) plus a newline to stdout. It runs automatically when invoked directly or through a `#autorun` URL. [statusline.mjs:runCliStatusLineMain] [statusline.mjs:isDirectEntry]

## Verification
- Run: `pnpm --filter session-lens test` (covered by `tests/backend.test.mjs`, `tests/session-health.test.mjs`, `tests/cross-module-regressions.test.mjs`)
- Run: `pnpm --filter session-lens typecheck`
