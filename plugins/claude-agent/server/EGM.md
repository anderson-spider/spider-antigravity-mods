# Claude Agent MCP Server

## Overview

A zero-dependency MCP stdio server: newline-delimited JSON-RPC 2.0, Node 22 native TypeScript. It bridges Google Antigravity to Claude Code through the Agent Client Protocol (ACP).

`../mcp_config.json` launches it as `node ${PLUGIN_ROOT}/server/main.ts --data-dir=${PLUGIN_DATA}`. The server does the following:

- Spawns `@agentclientprotocol/claude-agent-acp` as a child process and speaks ACP JSON-RPC over its stdio (`acp-client.ts`).
- Keeps sessions, turns, permission requests, and a per-session event buffer in memory (`session-manager.ts`).
- Persists sessions and UI preferences to a JSON file in the plugin data dir (`store.ts`).
- Exposes 3 model-visible tools and 6 app-only tools, plus the `ui://claude-agent/app.html` MCP App resource. The resource file is built by `../ui`.

## Interface

### Entry point and MCP transport

- `[main.ts:parseDataDir]`: accepts `--data-dir=<v>` or `--data-dir <v>`. It returns `undefined` when the value is empty or still an unexpanded `${VAR}` placeholder.
- `[main.ts:mcp]` wires `server()` to two things:
  - One resource: `APP_URI`, with name `'Claude Agent UI'` and `mimeType` `APP_MIME`.
  - A `call` switch that sends each tool name to a `SessionManager.handle*` method.
- `[main.ts:readAppHtml]` reads `../ui/dist/app.html`. The `CLAUDE_AGENT_APP_HTML` environment variable overrides the path.
- `[mcp.ts:server]` `(deps: ServerDeps) => Server` (`{receive(line)}`).
  - Request methods handled: `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`.
  - Notification handled: `notifications/roots/list_changed`.
  - Messages the server sends: the `roots/list` request and the `notifications/progress` notification.
- `[mcp.ts:PROTOCOL]` is `'2025-06-18'`. `[mcp.ts:SERVER_VERSION]` re-exports `[version.ts:SERVER_VERSION]`.
- `[mcp.ts:createBundledHtmlReader]` `(defaultPath, getOverridePath?) => () => Promise<string>`.
- `[mcp.ts:foldersOf]` `(roots) => string[]` keeps the de-duplicated `file://` roots, converted to filesystem paths.
- Other `mcp.ts` types: `[mcp.ts:CallContext]` (`{cwd, cwds, progress}`), `[mcp.ts:ResourceEntry]`, `[mcp.ts:ServerDeps]`.

### Tools (`[tools.ts:SPECS]`)

Input types come from `[inputs.ts:ToolInputs]`. Schemas are checked against those types at compile time through `[schema.ts:SchemaFor]` and `[schema.ts:allOf]`.

Model-visible tools:

- `claude_open`: carries `_meta` `[tools.ts:OPEN_META]`, which sets `ui.resourceUri` to `APP_URI` and declares an `aux_pane` entrypoint. Inputs: `cwd`, `sessionId`, `prompt`, `mode` (`[tools.ts:OPEN_MODES]` = `auto | bypassPermissions`), `model`, `effort`, `replyToChat`.
- `claude_ask`: requires `prompt`. Other inputs: `cwd`, `sessionId`, `model`, `effort`, `timeoutSeconds`.
- `claude_session`: `action` comes from `[tools.ts:SESSION_ACTIONS]` = `list | get | wait | cancel`. Other inputs: `sessionId`, `cwd`, `includeArchived`, `timeoutSeconds`.

App-only tools, marked with `[tools.ts:APP_ONLY_META]` (`ui.visibility: ['app']`):

- `claude_ui_bootstrap`.
- `claude_ui_session`: actions from `[tools.ts:UI_SESSION_ACTIONS]`: `connect`, `reconnect`, `create`, `get`, `load`, `delete`, `rename`, `archive`, `unarchive`, `set_mode`, `set_model`, `set_config`, `authenticate`, `claim_reply`, `ack_reply`, `release_reply`.
- `claude_ui_prompt`: actions `send | cancel` (`[tools.ts:UI_PROMPT_ACTIONS]`).
- `claude_ui_permission`: outcomes `selected | cancelled` (`[tools.ts:PERMISSION_OUTCOMES]`).
- `claude_ui_poll`: inputs `sessionId`, `afterSeq`, `afterCatalogVersion`, `waitMs`, `clientId`, `canMessage`, `replyTokens`, `workspaceRoots`.
- `claude_ui_fs`: actions `list_dirs | search_files | save_prefs` (`[tools.ts:FS_ACTIONS]`).

### Session orchestration (`session-manager.ts`)

- `[session-manager.ts:APP_URI]` is `'ui://claude-agent/app.html'`. `[session-manager.ts:APP_MIME]` is `'text/html;profile=mcp-app'`.
- `[session-manager.ts:SessionManager]` is constructed with `SessionManagerDeps` (`{store, defaultCwd, binaryDeps?, spawn?, env?, log?, autoArchiveIdleMs?, cancelTimeoutMs?, minAskTimeoutMs?, minWaitTimeoutMs?, replyOwnerGraceMs?}`).
- Tool handlers, all returning `Promise<Reply>` (`[session-manager.ts:Reply]` = `{text, structuredContent?, isError?}`):
  - `[session-manager.ts:SessionManager.handleOpenTool]`
  - `[session-manager.ts:SessionManager.handleAskTool]`
  - `[session-manager.ts:SessionManager.handleSessionTool]`
  - `[session-manager.ts:SessionManager.handleUiBootstrap]`
  - `[session-manager.ts:SessionManager.handleUiSession]`
  - `[session-manager.ts:SessionManager.handleUiPrompt]`
  - `[session-manager.ts:SessionManager.handleUiPermission]`
  - `[session-manager.ts:SessionManager.handleUiPoll]`
  - `[session-manager.ts:SessionManager.handleUiFs]`
- Lifecycle methods:
  - `ensureHydrated`, `ensureConnected => AcpClient`, `reconnect`, `authenticate(methodId)`, `dispose`, and `getDiagnostics => DiagnosticsInfo`.
  - `createSession({cwd?, modeId?, modelId?, effort?, strictMode?, focus?})`, `ensureSessionLoaded(id)`.
  - `setSessionMode`, `setSessionModel`, `setSessionConfigOption`, `renameSession`, `archiveSession`, `unarchiveSession`, `deleteSession`.
  - `startPrompt(id, text, files?, opts?)`, `cancelTurn`, `resolvePermission(id, requestId, 'selected' | 'cancelled', optionId?)`.
  - `pollEvents(...)`, `getBootstrap(...)`.
- Wire types:
  - `[session-manager.ts:SessionSummary]`: `status` is `'idle' | 'running' | 'error'`.
  - `[session-manager.ts:SessionSnapshot]`.
  - `[session-manager.ts:DiagnosticsInfo]`: `status` is `'idle' | 'connecting' | 'ready' | 'auth_required' | 'error'`.
  - `[session-manager.ts:PollEvent]`, keyed on `type`: `timeline_upsert`, `plan_update`, `commands_update`, `session_meta`, `permission_request`, `permission_resolved`, `turn_finished`.
  - `[session-manager.ts:BootstrapPayload]`, `[session-manager.ts:PendingChatReplyRef]` (`status: 'completed' | 'error'`), `[session-manager.ts:PermissionRequestState]`.

### ACP transport and support modules

- `[acp-client.ts:AcpClient]` is constructed with `AcpClientDeps` (`{command, args, cwd, env, spawn?, defaultTimeoutMs?, onNotification?, onRequest?, onExit?, onLog?}`). Members:
  - `request<T>(method, params?, {timeoutMs?})`
  - `notify(method, params?)`
  - `isAlive`
  - `getStderrTail()`
  - `dispose()`
- `[acp-client.ts:AcpRpcError]` `(code, message, data?)`.
- `[acp-types.ts:AcpSessionUpdate]` variants of `sessionUpdate`:
  - `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`
  - `tool_call`, `tool_call_update`
  - `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `usage_update`, `session_info_update`

  The other ACP payload types are also in `acp-types.ts`: `AcpInitializeResult`, `AcpContentBlock`, `AcpRequestPermissionParams`, `AcpPromptResult`, `AcpConfigOption`, and more.
- `[store.ts:createStore]` `(dataDir?) => Store`, with `load`, `savePreferences(patch)`, `recordCwd`, `upsertSession`, `deleteSession`. Every method returns `Promise<StoreData>`. Related: `[store.ts:defaultStoreData]`, and the types `PersistedSession`, `PersistedTimelineItem`, `PersistedUsage`, `UiPreferences`, `StoreData` (`version: 1`).
- `[binary.ts:resolveAcpBinary]` `(deps?) => BinaryResolution` (`{command, args, source: 'env' | 'path' | 'npx', display}`). Related: `[binary.ts:parseArgString]`.
- `fs-helpers.ts`:
  - `[fs-helpers.ts:resolveDirectory]` `(rawCwd, fallbackCwd, home?) => Promise<{cwd} | {error}>`: expands `~`, resolves relative paths against `fallbackCwd`, and uses `fallbackCwd` when `rawCwd` is blank.
  - `[fs-helpers.ts:listDirectories]`.
  - `[fs-helpers.ts:searchWorkspaceFiles]`.
  - `[fs-helpers.ts:expandHome]`.
- `[redact.ts:redactSecrets]` `(text) => string` and `[redact.ts:buildAcpEnv]` `(sourceEnv?) => Record<string, string>`.

## Invariants

### MCP transport

- `[mcp.ts:server]` error codes:
  - `-32700` for unparseable JSON.
  - `-32600` for a non-object or batch request.
  - `-32601` for an unknown method.
  - `-32602` for an unknown tool name, a bad resource `uri`, or an unknown resource.
  - `-32603` for a failed resource read.
- `initialize` echoes the client's string `protocolVersion` and otherwise uses `PROTOCOL`.
- Tool arguments are not validated against JSON Schema (`[mcp.ts:server]`). Handler failures come back as a result with `isError: true`, not as a JSON-RPC error.
- `roots/list` is requested only if the client declared `capabilities.roots` (`[mcp.ts:server]`):
  - The result is cached until `notifications/roots/list_changed`.
  - The timeout is `rootsTimeoutMs ?? 2_000`; on timeout, the previous roots are kept.
  - `CallContext.cwd` is the first root.
- `notifications/progress` is sent only when the request carries `_meta.progressToken` (`[mcp.ts:server]`).
- `[mcp.ts:createBundledHtmlReader]` reads the bundled HTML once at startup, so an in-place update cannot mismatch the UI and server versions. A non-blank `CLAUDE_AGENT_APP_HTML` override is re-read on every call. If the bundled file cannot be read at startup, each call re-reads it asynchronously.

### Session defaults and modes

- `[session-manager.ts:ALLOWED_MODES]` = {`auto`, `bypassPermissions`}. Any other mode fails with `Invalid mode: <id>. Allowed: auto, bypassPermissions.`. `claude_open` instead returns an `isError` result `Invalid mode for claude_open: <id>. Allowed: auto, bypassPermissions.`. Mode lists and mode config options are filtered to this set (`[session-manager.ts:filterAllowedModes]`, `[session-manager.ts:filterConfigOptions]`).
- Defaults:
  - `[session-manager.ts:DEFAULT_MODE_ID]` = `'auto'`.
  - `[session-manager.ts:DEFAULT_MODEL_ID]` = `'opus'`.
  - `[session-manager.ts:DEFAULT_EFFORT_LEVEL]` = `'high'`.

  Each value resolves as: request, then stored preferences, then the default.
- `[session-manager.ts:SessionManager.createSession]` applies model, then effort, then mode. With `strictMode`, a mode that is unsupported or does not apply deletes the new session and throws.
- `[store.ts:ALLOWED_DEFAULT_MODES]` = {`auto`}. `[session-manager.ts:SessionManager.handleUiFs]` `save_prefs` rejects every `defaultModeId` other than `auto`: `bypassPermissions` with `Cannot persist bypassPermissions as the default mode.`, anything else with `Invalid default mode: <id>. Allowed: auto.`. `[store.ts:sanitizePreferences]` also replaces a disallowed default mode with the previous allowed value or `auto`.
- `[session-manager.ts:matchModelId]` resolves a requested model in this order: exact id, exact name, word-sequence match, substring match. The fuzzy steps skip the `default` and `opusplan` ids unless the request contains `default` or `plan`. `[session-manager.ts:SessionManager.createSession]` applies the model when it was requested explicitly, matches the catalog, or the agent reports no model catalog. Model switch failures are ignored.

### Turns and permissions

- At most one turn runs per session (`[session-manager.ts:SessionManager.startPrompt]`). The call throws while `status === 'running'`, and also while `readOnlyLock` is set unless `allowReadOnlyLock` is passed. An empty prompt throws `'Prompt cannot be empty.'`.
- While `readOnlyLock` is set, `[session-manager.ts:SessionManager.setSessionMode]` and `[session-manager.ts:SessionManager.setSessionConfigOption]` reject any mode other than `auto` with `Cannot change mode while a claude_ask turn is in progress.`, and `claude_open` refuses to start a prompt in that session.
- `session/prompt` is sent with `{timeoutMs: 0}`, which means no RPC timeout. Each turn captures `turnGen`, and completion handlers ignore results from superseded turns.
- `[session-manager.ts:SessionManager.cancelTurn]` sends `session/cancel` only to a live, in-process session. It waits up to `[session-manager.ts:DEFAULT_CANCEL_SETTLE_TIMEOUT_MS]` (`5_000`) and then forces the session to `idle` with `stopReason` `'cancelled'`.
- `claude_ask` (`[session-manager.ts:SessionManager.handleAskTool]`):
  - Runs under `readOnlyLock` in mode `auto`.
  - The timeout is clamped to the range `[MIN_ASK_TIMEOUT_MS (10_000) ms, MAX_ASK_TIMEOUT_SECONDS (300) s]`. The default is `DEFAULT_ASK_TIMEOUT_SECONDS` (`120`). On timeout it cancels the turn.
  - A session that the call created is archived afterwards.
  - When the call ends, it restores the session's previous mode.
- `[session-manager.ts:SessionManager.handleAgentRequest]` answers `session/request_permission` for an unknown `sessionId` with `cancelled` immediately.
- While `readOnlyLock` is set, `[session-manager.ts:SessionManager.handleAgentRequest]` declines `session/request_permission` automatically. It picks `reject_once`, then `reject_always`, then any `reject_*` option, and otherwise returns `cancelled`. Without the lock, the request has no timeout. It stays pending until `resolvePermission` answers it, or until `cancelTurn`, `deleteSession`, `reconnect`, `dispose`, or an agent exit answers it with `cancelled`.
- `[session-manager.ts:SessionManager.handleAgentRequest]` handles no client method other than `session/request_permission`. Anything else gets `AcpRpcError(-32601)`. No `fs/*` or `terminal/*` client methods exist.
- `claude_session` `wait` (`[session-manager.ts:SessionManager.handleSessionTool]`) never cancels the turn. Its timeout is clamped to `[MIN_WAIT_TIMEOUT_MS (5_000) ms, MAX_WAIT_TIMEOUT_SECONDS (60) s]`, with default `25` s. `list` filters by exact `cwd`, hides archived sessions unless `includeArchived`, lists at most 25 sessions in the text (plus overflow and hidden-archived lines), and returns at most 50 entries in `structuredContent.sessions` with `total` and `archivedCount`.
- `[session-manager.ts:SessionManager.handleOpenTool]` defaults `replyToChat` to `true` when a `prompt` is given. It then mints a reply token (`rtok-*`) and returns it as `ownedReplyToken`.

### Polling and events

- `[session-manager.ts:SessionManager.pollEvents]` returns at once when `waitMs <= 0`, when events after the cursor are buffered, when the catalog changed, or when an eligible reply was not yet notified to this client. Otherwise it waits, clamped to `[200, MAX_POLL_WAIT_MS (25_000)]` ms, with default `DEFAULT_POLL_WAIT_MS` (`12_000`). For a session poll, it returns `resync: true` plus a full snapshot when `afterSeq > latestSeq`, or when `afterSeq > 0` and events after it were already trimmed. A poll without `sessionId` returns no events.
- Every poll result carries `catalogVersion` (`[session-manager.ts:SessionManager.pollEvents]`):
  - When `afterCatalogVersion` is older, the result adds the `sessions` summaries.
  - It also adds `focusSessionId`, but only if the focus was set after `afterCatalogVersion` and that session is not archived.
  - Eligible replies come back as `pendingReplies` and are marked notified for that `clientId`.
- `[session-manager.ts:SessionManager.handleOpenTool]` focuses its target. A fresh session is focused through `createSession({focus: true})`, and an existing `sessionId` through `[session-manager.ts:SessionManager.bumpCatalog]`. With only `cwd` (no prompt, no `sessionId`), it records that directory in `recentCwds`. With a `prompt` and an unknown `sessionId`, it creates a fresh session instead of failing; without a `prompt`, an unknown `sessionId` is ignored.
- `[session-manager.ts:SessionManager.pushEvent]` stamps a per-session `seq` that only increases and trims the buffer to `[session-manager.ts:MAX_EVENT_BUFFER]` (`2_000`). Streaming chunk events wake waiters after `[session-manager.ts:COALESCE_MS]` (`40` ms); other events wake them immediately.
- `[session-manager.ts:SessionManager.getBootstrap]` keeps only the last `[session-manager.ts:MAX_BOOTSTRAP_ITEMS]` (`80`) items and sets `truncatedItems`.

### Reply-to-chat ownership

- Each session has at most one pending chat reply (`[session-manager.ts:SessionManager.queuePendingChatReply]`). The reply body (assistant text, or the error plus partial response) is clipped to `[session-manager.ts:MAX_CHAT_REPLY_CHARS]` (`24_000`) by `[session-manager.ts:clipForChatReply]`; the header and touched-files lines are outside that limit.
- A claim holds a lease of `[session-manager.ts:REPLY_CLAIM_LEASE_MS]` (`30_000`) (`[session-manager.ts:SessionManager.claimChatReply]`). Only the holder, or anyone if the reply is unclaimed, may ack or release it (`[session-manager.ts:SessionManager.ackChatReply]`, `[session-manager.ts:SessionManager.releaseChatReply]`).
- Eligibility to claim a reply (`[session-manager.ts:SessionManager.isReplyEligibleForClient]`), checked in this order:
  - A client with `canMessage: false` is never eligible.
  - While a claim lease is active, no client is eligible.
  - A request without a `clientId` is eligible for every reply whose lease is not active; the token, owner, workspace-root, and grace checks are skipped. `[session-manager.ts:SessionManager.getBootstrap]` lists pending replies this way.
  - A client holding the matching reply token becomes the owner.
  - While a live owner exists, other clients are excluded.
  - The session cwd must sit under one of the client's workspace roots (`[session-manager.ts:SessionManager.matchesWorkspaceRoots]`). A client that reports no roots matches any cwd.
  - When the reply carries a reply token and more than one live `canMessage` view matches the session cwd, no view is eligible until `[session-manager.ts:DEFAULT_REPLY_OWNER_GRACE_MS]` (`1_500`) has elapsed since the reply was queued. After that, if any of those views shows the session, only views showing it are eligible.
- A poll client counts as alive for `[session-manager.ts:POLL_CLIENT_TTL_MS]` (`60_000`) after its last poll.
- `claude_session` `get` and `wait` clear (consume) the session's pending chat reply when the turn is not running (`[session-manager.ts:SessionManager.handleSessionTool]`).

### Connection and hydration

- `[session-manager.ts:SessionManager.ensureConnected]` shares one connection attempt across concurrent callers and is guarded by an epoch. It throws `'Session manager has been shut down.'` after `dispose`.
- `[session-manager.ts:SessionManager.startAcpClient]` sends `initialize` with `protocolVersion: 1` and `clientInfo.name` `'antigravity-claude-agent'`. The initialize timeout is `90_000` ms for the npx source and `30_000` ms otherwise. A connection from an older epoch is rejected with `'ACP connection superseded.'`.
- If the agent process exits unexpectedly, diagnostics become `error` and pending permissions are cancelled. Each running session becomes `error` and gets an `error` timeline item, a `turn_finished` event with `stopReason: 'error'`, and, when the turn had `replyToChat`, an `error` pending chat reply.
- `reconnect` and `dispose` go through `[session-manager.ts:SessionManager.disposeClient]` instead. Running turns are invalidated and forced to `idle` with a `turn_finished` event (`stopReason: 'cancelled'`), and pending permissions are cancelled. After `dispose`, no events are emitted. No chat reply is queued for a turn that ends as `cancelled`, whether by `cancelTurn`, `reconnect`, or `dispose`.
- `[session-manager.ts:SessionManager.syncAcpSessionList]` sends `session/list` only when `agentCapabilities.sessionCapabilities.list` is set. It only refreshes the title and `updatedAt` of sessions already tracked and never imports other sessions.
- `[session-manager.ts:SessionManager.ensureSessionLoaded]` falls back when `loadSession` is unsupported or `session/load` fails:
  - It sends `session/new` in the same cwd and re-keys the in-memory session under the new ACP session id.
  - It appends a `status` item and deletes the old id from the store.
  - `claude_ui_session` `load` then returns `replacedSessionId` and the updated `sessions` list (`[session-manager.ts:SessionManager.handleUiSession]`).
- `[session-manager.ts:SessionManager.ensureHydrated]` loads the store once and never overwrites sessions already in memory. `[session-manager.ts:SessionManager.archiveStaleSessions]` runs on hydration, on every `getBootstrap`, and on every `claude_session` call. It archives unarchived sessions that are not running, have no pending permissions, and whose `updatedAt` is older than `autoArchiveIdleMs` (default `[session-manager.ts:DEFAULT_AUTO_ARCHIVE_IDLE_MS]`, 7 days). An `autoArchiveIdleMs <= 0` turns it off.
- `[session-manager.ts:SessionManager.archiveSession]` throws while a turn runs. Titles are trimmed and capped at 160 characters (`[session-manager.ts:SessionManager.renameSession]`).
- `[session-manager.ts:SessionManager.createSession]` and `[fs-helpers.ts:resolveDirectory]` require `cwd` to be an existing directory. Neither checks that it is inside the workspace roots.

### ACP client

- `[acp-client.ts:AcpClient]` defaults `defaultTimeoutMs` to `30_000`. A `timeoutMs <= 0` or non-finite value disables the timeout.
- Request ids are numeric and increase.
- A request on a dead client rejects with `'ACP process is not running.'`. When the child exits, or on `dispose`, every pending request is rejected.
- Inbound requests without a handler get `-32601`. The stderr tail is capped at 50 redacted lines.

### Store

- `[store.ts:createStore]` stores state in `<dataDir>/claude-agent-state.json`. Without a `dataDir`, state lives in memory only.
- Writes are atomic: a temp file with mode `0o600` is written, then renamed over the target. The directory is created with mode `0o700`.
- All mutations are serialized through a promise queue.
- An unparseable file is renamed to `*.corrupt-<epochMs>`, and the store resets to defaults. A missing file is the default state.
- A file that exists but cannot be read (any read error other than `ENOENT`) is left alone: `load` answers from the last state held in memory (defaults when none), and a mutation rejects with `Could not read claude-agent-state.json (<code>); nothing was saved.` instead of writing over the file.
- Caps:
  - `[store.ts:MAX_SESSIONS]` = `100`. Archived sessions are evicted first.
  - `[store.ts:MAX_ITEMS_PER_SESSION]` = `300`, keeping the newest.
  - `[store.ts:MAX_RECENT_CWDS]` = `30`.
  - `[store.ts:MAX_TEXT_CHARS]` = `32_000`.
  - Per session (`[store.ts:sanitizeSession]`): `touchedFiles` ≤ 200; title ≤ 160 characters.
  - Per item (`[store.ts:sanitizeItem]`): title ≤ 300 characters, `locations` ≤ 50, `diffs` ≤ 10 with `oldText` and `newText` clipped to `12_000` characters, `rawInput` and `rawOutput` clipped to `8_000` characters.
- `[store.ts:clampWidth]` clamps `sidebarWidthPct` to `[18, 50]`. `[store.ts:DEFAULT_PREFERENCES]` is `{sidebarWidthPct: 28, defaultModeId: 'auto', defaultModelId: 'opus', defaultEffort: 'high'}`.

### Binary resolution, file search, and redaction

- `[binary.ts:resolveAcpBinary]` tries these sources in order:
  1. The `CLAUDE_AGENT_ACP_BIN` environment variable. It must exist and be executable, or be found on `PATH`. If it is set but invalid, resolution throws without trying later sources.
  2. `claude-agent-acp` on `PATH`.
  3. `npx -y @agentclientprotocol/claude-agent-acp`, using the `npx` next to `process.execPath` or on `PATH`.
  4. Otherwise it throws.

  `CLAUDE_AGENT_ACP_ARGS` is appended in every case, and `display` is always redacted.
- `[fs-helpers.ts:searchWorkspaceFiles]` searches breadth-first:
  - It skips `[fs-helpers.ts:IGNORED_DIRS]` and dot-directories.
  - `maxVisited` defaults to `1_000` and `limit` to `30`.
  - Matches are scored: basename exact 100, basename prefix 80, basename contains 60, path contains 40.
- `[fs-helpers.ts:listDirectories]` defaults `limit` to `25`. Hidden directories appear only when the query prefix starts with `.`.
- `[redact.ts:buildAcpEnv]` removes the variables in `[redact.ts:STRIPPED_ENV_KEYS]`: `CLAUDECODE` plus Git host, npm, AWS, and `ANTIGRAVITY_CSRF_TOKEN` credentials. It also turns off npm update, fund, and audit noise. `ANTHROPIC_API_KEY` is not stripped.
- `[redact.ts:redactSecrets]` masks these patterns:
  - `sk-ant-…` and `sk-…` keys.
  - GitHub tokens (`ghp_…`, `gho_…`, `ghu_…`, `ghs_…`, `ghr_…`, and `github_pat_…` forms).
  - GitLab `glpat-...` tokens.
  - AWS access key ids.
  - `Bearer` tokens.
  - `x-api-key` and `ANTHROPIC_API_KEY` assignments.

  It is applied to stderr, errors, tool details, and binary display.
- `[version.ts:readPluginVersion]` reads `../plugin.json` `version` and falls back to `'0.0.0'`.

## Side Effects

### Process and stdio

- `[main.ts:rl]` reads JSON-RPC from stdin. `[mcp.ts:server]` writes one JSON object per line to stdout.
- Diagnostics go to stderr. Server and session lines start with `claude-agent: `. ACP client lines from `[acp-client.ts:AcpClient]` are passed through `onLog` without that prefix: `acp stderr: …`, `acp stdin error: …`, `acp write failed: …`, and `acp non-json stdout: …`.
- `tools/call` and `resources/read` are not awaited, so their responses can arrive out of order.
- `[main.ts:shutdown]` is installed for `SIGINT` and `SIGTERM`. It awaits `SessionManager.dispose()` and then calls `process.exit(0)`. When stdin closes, it disposes without exiting.

### Agent child process

- `[acp-client.ts:AcpClient]` spawns the resolved command with piped stdio. It uses `shell: true` only for `.cmd` or `.bat` files on Windows. The child gets `cwd = process.cwd()` (`[main.ts:manager]`) and the env from `[redact.ts:buildAcpEnv]`.
- `[acp-client.ts:AcpClient.dispose]` sends `SIGTERM`, then `SIGKILL` after `1_500` ms.
- If resolution falls back to npx (`[binary.ts:resolveAcpBinary]`), the package may be downloaded from the npm registry.

### ACP requests and notifications

- Requests sent from `session-manager.ts`:
  - `initialize`, `authenticate` (`120_000` ms timeout), `session/list`.
  - `session/new` and `session/load` (`60_000` ms timeouts).
  - `session/set_config_option`, `session/set_mode`, `session/set_model`.
  - `session/prompt`.
- Notification sent: `session/cancel`.
- Inbound messages handled: the notification `session/update` and the request `session/request_permission`.

### Filesystem

- `[store.ts:createStore]` re-reads `<dataDir>/claude-agent-state.json` on every `load` and every mutation, and writes it and its temp and corrupt siblings.
- `[fs-helpers.ts:listDirectories]` and `[fs-helpers.ts:searchWorkspaceFiles]` read directories (`readdir`, `stat`), and `[fs-helpers.ts:resolveDirectory]` calls `stat`.
- `[binary.ts:resolveAcpBinary]` runs in the `SessionManager` constructor and on every connection attempt. It probes `CLAUDE_AGENT_ACP_BIN`, `PATH` entries, and the directory of `process.execPath` with `statSync` and `accessSync`.
- `[version.ts:SERVER_VERSION]` and `[mcp.ts:createBundledHtmlReader]` read files synchronously at module load.

### Timers

- Poll waiters and coalescing timers (`[session-manager.ts:SessionManager.pollEvents]`, `[session-manager.ts:SessionManager.pushEvent]`).
- `claude_ask` and `claude_session wait` timeouts, with a `10_000` ms progress heartbeat that sends `notifications/progress` (`[session-manager.ts:SessionManager.handleAskTool]`, `[session-manager.ts:SessionManager.handleSessionTool]`).
- The reply owner grace timer, which is `unref`'d (`[session-manager.ts:SessionManager.queuePendingChatReply]`).
- Per-request ACP timeouts (`[acp-client.ts:AcpClient.request]`).
- The cancel settle timer (`cancelTimeoutMs`, default `5_000`) in `[session-manager.ts:SessionManager.cancelTurn]`.
- The `roots/list` timeout (`rootsTimeoutMs ?? 2_000`) in `[mcp.ts:rootsTimeoutMs]`.
- The `1_500` ms `SIGKILL` fallback in `[acp-client.ts:AcpClient.dispose]`.

## Verification

- Run: `pnpm --filter claude-agent test` (tests in `../tests/`: `acp-client`, `binary`, `mcp`, `session-manager`, `store`)
- Run: `pnpm --filter claude-agent typecheck`
