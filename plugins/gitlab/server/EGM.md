# server

## Overview

Stdio MCP server of the GitLab plugin. It runs on Node 22.18+ through native TypeScript type-stripping and has zero runtime npm dependencies. Messages are newline-delimited JSON-RPC 2.0.

Call flow:

```text
main.ts (stdio, argv, env)
  -> mcp.ts server()            JSON-RPC core: initialize, tools/*, resources/*
     -> run.ts run()            6 core tools: resolve host/project/token, build Api + Ctx
        -> mr.ts | comments.ts | pipelines.ts | joblog.ts | labels.ts | users.ts
     -> dashboard.ts runDashboardTool()   7 MR Dashboard tools (MCP App backend)
        -> store.ts (UI state on disk), worktree.ts (local review worktrees), core handlers
  context.ts Ctx -> api.ts Api (REST v4 + GraphQL) -> node.ts nodeFetch / git / ssh
```

`run.ts`, `api.ts`, and the tool handlers reach git, ssh, the network, env, and the clock only through injected `Deps`. `mcp.ts` reads `../plugin.json` and the HTML bundle with `node:fs` and times `roots/list` with `setTimeout`. The dashboard runs repo and worktree git through `DashboardRuntime.gitAt` (the `gitAt` of `node.ts`). `dashboard.ts`, `store.ts`, and `worktree.ts` use `node:fs`/`node:os` and `Date.now()` directly. `node.ts` provides the real Node adapters.

## Interface

### Entry point and protocol

- Process entry. CLI flag `--data-dir=<path>` or `--data-dir <path>` selects the persistent state directory; an empty value or an unexpanded `${...}` placeholder is ignored [main.ts:parseDataDir].
- Env `GITLAB_MCP_TOKENS` is captured into `options.tokens` at startup [main.ts:options]. Optional env `GITLAB_DASHBOARD_HTML` overrides the bundled `../ui/dist/app.html` [main.ts:readDashboardHtml].
- Dispatch: names in `DASHBOARD_TOOLS` go to `runDashboardTool(name, deps, input, options, store, { cwds, dataDir, gitAt })`. Every other name goes to `run(deps, TOOLS[name], input, options)` [main.ts:mcp].
- `server(deps: ServerDeps): Server` builds the JSON-RPC server; `Server.receive(line)` handles one inbound line [mcp.ts:server] [mcp.ts:Server] [mcp.ts:ServerDeps].
  - Requests handled: `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read` [mcp.ts:server].
  - Notification handled: `notifications/roots/list_changed` [mcp.ts:server].
  - The server sends a `roots/list` request and `notifications/progress` notifications to the client [mcp.ts:server].
- `PROTOCOL = '2025-06-18'` (fallback protocol version). `SERVER_VERSION` is read from `../plugin.json`, or `'0.0.0'` [mcp.ts:PROTOCOL] [mcp.ts:SERVER_VERSION].
- `createBundledHtmlReader(defaultPath, getOverridePath)`, `foldersOf(roots)`, `folderOf(roots)`, and the types `CallContext` and `ResourceEntry` [mcp.ts:createBundledHtmlReader] [mcp.ts:foldersOf] [mcp.ts:folderOf] [mcp.ts:CallContext] [mcp.ts:ResourceEntry].
- MCP resource: URI `ui://gitlab/mr-dashboard.html`, MIME type `text/html;profile=mcp-app`, name `GitLab MR Dashboard`, `_meta: { ui: { prefersBorder: false } }` [dashboard.ts:DASHBOARD_URI] [dashboard.ts:DASHBOARD_MIME] [main.ts:mcp].

### Tools (`SPECS`, 13 entries)

| Tool | Handler | Actions / modes | Visibility |
| --- | --- | --- | --- |
| `gitlab_mr` | `mr` [mr.ts:mr] | `list`, `get`, `status`, `create`, `update`, `diff`, `commits`, `approve`, `unapprove`, `rebase`, `merge` [tools.ts:MR_ACTIONS] | model |
| `gitlab_mr_comment` | `comment` [comments.ts:comment] | `list`, `unresolved`, `drafts`, `comment`, `reply`, `line`, `edit`, `resolve`, `unresolve`, `publish` [tools.ts:COMMENT_ACTIONS] | model |
| `gitlab_pipeline` | `pipeline` [pipelines.ts:pipeline] | `list`, `jobs`, `wait`, `run`, `retry`, `cancel`, `play`, `artifacts` [tools.ts:PIPELINE_ACTIONS] | model |
| `gitlab_job_log` | `jobLog` [joblog.ts:jobLog] | required `jobId`; `mode`: `errors` (default), `tail`, `full` [tools.ts:SPECS] | model |
| `gitlab_label` | `label` [labels.ts:label] | `list`, `create` [tools.ts:SPECS] | model |
| `gitlab_user` | `user` [users.ts:user] | no action; optional `username` [tools.ts:SPECS] | model |
| `gitlab_mr_dashboard` | `runDashboardTool` | opens the MCP App; `_meta` sets `ui.resourceUri` plus `aux_pane` and `global` entrypoints titled `GitLab MRs` [tools.ts:DASHBOARD_META] | model |
| `gitlab_ui_list`, `gitlab_ui_detail`, `gitlab_ui_diff`, `gitlab_ui_job_log` | `runDashboardTool` | list scope `projects` or `mine` [tools.ts:LIST_SCOPES] | app only [tools.ts:APP_ONLY_META] |
| `gitlab_ui_action` | `runDashboardTool` | `approve`, `unapprove`, `rebase`, `toggle_draft`, `close`, `reopen`, `update_description`, `merge`, `comment`, `reply`, `line_comment`, `edit_note`, `resolve`, `unresolve`, `publish_draft`, `publish_all_drafts`, `retry_job`, `cancel_job`, `play_job`, `retry_pipeline`, `cancel_pipeline`, `run_pipeline`, `checkout_worktree`, `remove_worktree` [tools.ts:UI_ACTIONS] | app only |
| `gitlab_ui_state` | `runDashboardTool` | `get`, `save_preferences`, `save_view`, `delete_view`, `set_file_viewed`, `add_repo`, `remove_repo` [tools.ts:STATE_ACTIONS] | app only |

- `SPECS`, `TOOLS` (the 6 core handlers), `DASHBOARD_TOOLS` (the 7 dashboard names), `ToolSpec`, `CoreToolName` [tools.ts:SPECS] [tools.ts:TOOLS] [tools.ts:DASHBOARD_TOOLS] [tools.ts:ToolSpec] [tools.ts:CoreToolName].
- `ToolInputs` holds the input shape of every tool [inputs.ts:ToolInputs]. `allOf`, `AllOf`, and `SchemaFor` bind each JSON schema to its input type at compile time [schema.ts:allOf] [schema.ts:AllOf] [schema.ts:SchemaFor].

### Core runtime

- `run(deps, tool, input, options): Promise<Reply>` is the wrapper for every core tool. The host comes from `input.host`, else the git remote (an SSH alias is resolved), else the only configured host. It then picks that host's token and the project, builds `gitlab(...)` and `makeCtx(...)`, runs the tool, and maps errors to replies [run.ts:run].
- `resolveEnv(deps, options)` returns the token map and the workspace `{ host, project, branch? }`, or `{ error }` [run.ts:resolveEnv] [run.ts:ResolvedEnv] [run.ts:WorkspaceInfo].
- `ENV_NAME = 'GITLAB_MCP_TOKENS'`. The value holds `host=token` pairs separated by commas or whitespace, for example `gitlab.example.com=glpat-...` [run.ts:ENV_NAME] [run.ts:parseTokens].
- `maskSecrets(value, secrets)`. Also exports `hostName`, `projectPath`, `errorText`, `parseRemote`, `sshHostname`, `locate`. Types `Deps`, `Options`, `Reply`, `Tool` [run.ts:maskSecrets] [run.ts:Deps] [run.ts:Reply] [run.ts:Tool].
- `gitlab(fetch, host, project, token): Api` builds the REST v4 and GraphQL client of one host and project (`root`, `rootPage`, `get`, `page`, `text`, `send`, `graphql`, `url`). Also `GitlabError`, `NoProjectError`, `errorMessage`, `nextPage`, `Fetch`, `FetchResponse`, `GraphqlReply`, `Page`, `Query`. `graphql()` throws `GitlabError(400)` when the reply has `errors` and no `data` [api.ts:gitlab] [api.ts:Api] [api.ts:GitlabError] [api.ts:NoProjectError].
- `Ctx` and `makeCtx(api, branch, clock, foreign)`; the errors `InputError` and `NoMrError`; the input coercers `str`, `strings`, `bool`, `id`, `need`, `paging`, `items`, `more`; and `mrIid`, `writable`, `username`, `userIds`, `clip`, `json`, `MAX_CHARS`, `MAX_PER_PAGE` [context.ts:Ctx] [context.ts:makeCtx] [context.ts:mrIid] [context.ts:writable].
- Node adapters: `nodeDeps(cwd, beat)`, `nodeFetch`, `gitAt(cwd, args)`, `resolveCwd`, `childEnv` [node.ts:nodeDeps] [node.ts:nodeFetch] [node.ts:gitAt] [node.ts:resolveCwd] [node.ts:childEnv].

### Tool handlers

- `mr`, `summary`, `withDraft`, `statusView` (mergeability view with a `blockers[]` list) [mr.ts:mr] [mr.ts:statusView].
- `comment`, `draftView`, `discussionView`, `unresolvedView` [comments.ts:comment].
- `pipeline`, `pipelineView`, `jobView`, `variables` (`KEY=value` parser), `POLL_MS` [pipelines.ts:pipeline] [pipelines.ts:variables].
- `jobLog`, `cleanLog`, `errorExcerpt`, `failureSnippet`, `ERROR_LINE`, `SNIPPET_CHARS` [joblog.ts:jobLog] [joblog.ts:failureSnippet].
- `label`, `findLabel`, `ensureLabel`, `requireLabels`, `labelView`, `DEFAULT_COLOR = '#428BCA'` [labels.ts:label] [labels.ts:requireLabels].
- `user`, `userView` [users.ts:user].

### MR Dashboard backend

- `runDashboardTool(name, deps, input, options, store, runtime)` dispatches `gitlab_mr_dashboard` and the six `gitlab_ui_*` tools. Types: `DashboardToolName`, `DashboardMrItem`, `DashboardRuntime`, `ActiveRepo` [dashboard.ts:runDashboardTool] [dashboard.ts:DashboardMrItem].
  - `gitlab_mr_dashboard` returns `structuredContent` `{ configuredHosts, workspace, registeredRepos, initialScope, initialSelection?, initialState?, initialInvolvement?, state }`. On a token error it returns a non-error reply with `{ configuredHosts: [], error, state }`. `gitlab_ui_list`, `gitlab_ui_detail`, `gitlab_ui_diff`, `gitlab_ui_job_log`, and `gitlab_ui_action` return an `isError` reply. `gitlab_ui_state` still answers `get`, `remove_repo`, and the local store actions (registered repos only, no workspace repos); only `add_repo` fails with the token error.
  - `gitlab_ui_list` returns `{ mergeRequests, meByHost, enriched, errors, hosts, usedFallbackMine?, fetchedAt }`. With no `host`, `project`, or `scope: 'mine'`, it lists the MRs of the workspace and registered repos; with none of those repos, it lists the token users' own MRs on every host and sets `usedFallbackMine: true`. With `project` and no `host`, the host is the workspace's when the project matches, else the only configured host; otherwise the call is refused.
  - `gitlab_ui_detail` returns `{ detail, fetchedAt }`.
  - `gitlab_ui_diff` returns `{ host, project, iid, files, next?, fetchedAt }`.
  - `gitlab_ui_job_log` returns `{ jobId, mode, text }`.
  - `gitlab_ui_action` returns `{ ok, action, message, ... }`. A `remove_worktree` that needs `force` answers `ok: false` with `needsForce`, `dirty`, and `ahead`, without `isError`.
  - `gitlab_ui_state` returns `{ state, added?, registeredRepos? }`.
- `createStore(dataDir?)` returns a `Store` with `load`, `savePreferences`, `saveView`, `deleteView`, `setFileViewed`, `addRepo`, and `removeRepo`. It is persisted at `<dataDir>/dashboard-state.json`, or kept in memory when `dataDir` is unset. Also `sanitizeState`, `defaultState`, `DEFAULT_PREFERENCES`, and the `DashboardState` types [store.ts:createStore] [store.ts:Store] [store.ts:sanitizeState] [store.ts:DEFAULT_PREFERENCES].
- `checkoutWorktree`, `findWorktree`, `removeWorktree`, `getWorktreeRoot` (`<dataDir>/worktrees`, or `<tmpdir>/gitlab-mcp-worktrees`), `validateBranchName`, `isPathInside`, `canonicalizePath`, `parseWorktreeList`, `resolveMainRepo` [worktree.ts:checkoutWorktree] [worktree.ts:removeWorktree] [worktree.ts:getWorktreeRoot].

## Invariants

### Credentials and secrets

- `GITLAB_MCP_TOKENS` is read once and then deleted from `process.env` at startup [main.ts:options].
- Each token must be 1-512 printable ASCII characters with no space, `,` or `=`. Hosts are lower-cased and must then be DNS names with an optional port. One bad or duplicate pair refuses the whole value as `bad-tokens`. A value left as an unexpanded `${...}` placeholder counts as `no-tokens` [run.ts:TOKEN] [run.ts:HOST] [run.ts:parseTokens] [run.ts:UNEXPANDED_PLACEHOLDER].
- `run()` replaces the selected token with `[token]` in every reply text. Dashboard replies pass through `maskSecrets` with all configured tokens [run.ts:run] [dashboard.ts:runDashboardTool]. Two cases skip it, and their replies carry no token:
  - the token-error reply, whose `offText` message never includes a token value [run.ts:offText];
  - `gitlab_ui_state` `save_preferences`, `save_view`, `delete_view`, and `set_file_viewed`, which resolve no tokens (an empty secret list) because their replies hold only local store state.
- git and ssh child processes run without `GITLAB_MCP_TOKENS`, `GITLAB_TOKEN`, `GITLAB_PRIVATE_TOKEN`, and `GL_TOKEN` in their env [node.ts:SCRUBBED_CHILD_ENV] [node.ts:childEnv].
- `nodeFetch` follows at most 3 redirects by hand. It drops the `PRIVATE-TOKEN` header once a hop leaves the original origin. Only the first request carries the method and body; each hop is re-sent as a body-less `GET` [node.ts:REDIRECTS] [node.ts:nodeFetch].
- An unparseable remote URL is never echoed in an error, because it may carry credentials [run.ts:locate].
- API URLs are always `https://<host>/api/v4` and `https://<host>/api/graphql` [api.ts:gitlab].
- The dashboard store holds only preferences, saved views, viewed-file marks, and repo registrations. It holds no credentials [store.ts:DashboardState].

### Protocol

- `tools/call` accepts only names from `SPECS`. Other names get error -32602 [mcp.ts:NAMES] [mcp.ts:server].
- Each message is one line. Batch arrays and non-objects get -32600, and unparseable JSON gets -32700. Notifications and replies to server requests are never answered [mcp.ts:server].
- `resources/read` answers -32602 for a non-string or unknown `uri`, and -32603 when the read fails. Unknown methods get -32601 [mcp.ts:server].
- A tool that throws is logged to stderr. The client gets a generic `isError` reply with no stack trace [mcp.ts:server].
- `roots/list` is sent only when the client advertised `roots`, with a default timeout of 2,000 ms [mcp.ts:server].
- The bundled dashboard HTML is cached at startup, so a plugin update cannot mix UI and server versions. The `GITLAB_DASHBOARD_HTML` override is read from `process.env` and disk on every `resources/read`; if the bundled file could not be read at startup, it is read from disk on each request [mcp.ts:createBundledHtmlReader].
- A per-call `cwd` must be an absolute path to an existing directory. Otherwise the call fails before any tool runs [node.ts:resolveCwd] [main.ts:mcp]. Each call runs in `input.cwd` when given, else the first client root, else the server's `process.cwd()`. Dashboard tools also receive every client root as `cwds` for workspace-repo discovery [main.ts:mcp].
- Compile time: every `inputSchema` `satisfies SchemaFor<...>`. `allOf` rejects missing or duplicate enum members. `TOOLS` must cover every `CoreToolName` [tools.ts:SPECS] [schema.ts:allOf] [tools.ts:TOOLS].

### Write guards

- Writing on an MR authored by someone else needs `allowOthers: true` [context.ts:writable]. The check covers comment writes, `mr` `update`, `approve`, `unapprove`, `rebase`, and `merge`, and MR pipelines started by `run` [comments.ts:comment] [mr.ts:mr] [pipelines.ts:run]. It does not cover ref pipelines, or `retry`, `cancel`, and `play` [pipelines.ts:pipeline].
- `merge` needs an explicit `iid` and the full head SHA (40 or 64 hex characters). When GitLab reports the MR's `sha`, the given SHA must equal it; the SHA is always sent in the merge body, so GitLab itself refuses the merge if the head moved. It refuses MRs that are not `opened`, drafts, MRs with conflicts, and MRs with unresolved blocking discussions [mr.ts:SHA] [mr.ts:merge].
- Merge target rules: `main`, `master`, and `develop` always pass. `release*` and other protected branches need `allowProtectedTarget: true`. A failed branch lookup counts as refused [mr.ts:OPEN_TARGETS] [mr.ts:checkTarget].
- `mrIid` never guesses. Zero open MRs for the branch raises `NoMrError`, and more than one raises `InputError`. Fork MRs and foreign projects are excluded [context.ts:mrIid].
- A dashboard `merge` passes `allowOthers` and `allowProtectedTarget` only when `confirmOthers` and `confirmProtectedTarget` are `true`. The other MR and comment actions and `run_pipeline` pass `allowOthers: true`; job and pipeline retry, cancel, and play have no author check [dashboard.ts:runDashboardTool].
- `draft` applies only to `comment`, `reply`, `line`, and `edit`. Comments and labels have no delete action [comments.ts:comment] [labels.ts:label].
- Label colors must match `#rgb` or `#rrggbb`. Missing labels are refused unless `createMissingLabels` is set [labels.ts:COLOR] [mr.ts:checkLabels] [labels.ts:requireLabels].

### Limits and fallbacks

- List, diff, discussion, draft, label-list, jobs, `wait`, and job-log outputs are clipped at `MAX_CHARS = 60_000`. `get`, `status`, `commits`, pipeline `list`, `artifacts`, `user`, label `create`, and dashboard replies are not. `perPage` is at most 100 [context.ts:clip] [context.ts:MAX_PER_PAGE].
- `wait` defaults to 10 minutes, with a maximum of 30, and polls every 15,000 ms. At most 5 failed jobs get a log excerpt [pipelines.ts:wait] [pipelines.ts:POLL_MS] [pipelines.ts:LOGGED_JOBS].
- `jobLog` modes:
  - `errors`: lines matching `ERROR_LINE` (or the case-insensitive `pattern`) with 3 context lines each, merged into ranges and capped at 300 excerpt lines in total (context included), then the last 30 lines.
  - `tail`: the last 100 lines by default.
  - `full`: everything, clipped to `MAX_CHARS`.

  [joblog.ts:CONTEXT] [joblog.ts:MAX_MATCH_LINES] [joblog.ts:TAIL_WITH_ERRORS] [joblog.ts:DEFAULT_TAIL]
- Comment limits:
  - `unresolved` reads at most `DISCUSSION_PAGES = 20` pages of 100 discussions. Past that it returns `next` and a `note`.
  - Note bodies in that view are cut at `BODY_CHARS = 1_500` characters, followed by `…`.
  - A line comment's path lookup reads at most `DIFF_PAGES = 50` pages of 100 files.

  [comments.ts:DISCUSSION_PAGES] [comments.ts:BODY_CHARS] [comments.ts:DIFF_PAGES] [comments.ts:unresolved] [comments.ts:diffPaths]
- GitLab version fallbacks:
  - A 404 on `/merge_requests/:iid/diffs` (GitLab before 15.7) falls back to `/merge_requests/:iid/changes` [mr.ts:diff] [dashboard.ts:runDashboardTool].
  - Approvals and approval state read as absent on 403 or 404, in `mr` `status` and in the dashboard detail, which also treats `/user`, draft notes, labels, the target branch, pipelines, jobs, and bridges as absent on 403 or 404; the MR and its discussions are required [mr.ts:optional] [dashboard.ts:optional].
- Dashboard list fetching:
  - GraphQL is tried first with EE fields, then retried once with CE fields on a 400.
  - Any other failure falls back to REST, except a 401.
  - Numeric project ids always use REST.
  - Multiple repos are fetched in batches of 3 projects with a concurrency of 4.
  - Page sizes: GraphQL `first: 40` per user list and `first: 50` per project; REST `per_page` 50 per project and 40 otherwise. The multi-repo list keeps 20 MRs per project for `opened` and 10 for other states.

  [dashboard.ts:listHostGraphql] [dashboard.ts:MULTI_REPO_BATCH_SIZE] [dashboard.ts:MULTI_REPO_CONCURRENCY] [dashboard.ts:buildUserListQuery] [dashboard.ts:buildProjectListQuery] [dashboard.ts:listHostRest] [dashboard.ts:listHostProjectsMulti]
- Child processes time out after 10,000 ms for `git`, 5,000 ms for `ssh`, and 60,000 ms for worktree `gitAt`, each with a 4 MiB `maxBuffer`. A process that cannot start or times out resolves with a non-zero exit code [node.ts:nodeDeps] [node.ts:gitAt] [node.ts:processRun].
- Store limits and writes:
  - At most 50 saved views, 50 repos, 500 MRs with viewed marks, and 1,000 viewed paths per MR; past the cap the oldest paths are dropped. Viewed marks reset when the head SHA changes.
  - `listWidthPct` is clamped to the range 22-70.
  - Writes are atomic: a temp file, then `rename`.
  - Corrupt JSON is renamed to `.corrupt-<ms>`. A missing file is the default state.
  - A file that exists but cannot be read (any read error other than `ENOENT`) is left alone: reads answer from the last state held in memory, and a mutation rejects with `Could not read dashboard-state.json (<code>); nothing was saved.` instead of writing over the file.

  [store.ts:MAX_VIEWS] [store.ts:MAX_VIEWED_MRS] [store.ts:clampWidth] [store.ts:createStore] [store.ts:setFileViewed]
- Worktree rules:
  - Branch names must pass `validateBranchName`, which blocks a leading `-`, `..`, `@{`, and control or special characters.
  - Worktree paths must resolve inside the managed root after `realpath`.
  - Without `force`, removal refuses worktrees that are dirty or have commits ahead of their upstream, and returns `needsForce`. A branch with no upstream (such as `review/mr-<iid>`) counts as 0 ahead.
  - Only `review/*` branches are deleted after removal.

  [worktree.ts:validateBranchName] [worktree.ts:isPathInside] [worktree.ts:removeWorktree]
- Local repos registered from the dashboard must be absolute paths (or start with `~/`) to existing git repositories, on a host that has a token [dashboard.ts:resolveLocalRepo].

## Side Effects

- Stdio: reads stdin line by line, writes JSON-RPC messages to stdout, and writes logs to stderr [main.ts:mcp] [mcp.ts:ServerDeps].
- HTTP: GitLab REST v4 and GraphQL requests with the `PRIVATE-TOKEN` header. Project calls go under `/projects/<encoded group/project>/...`, for example `merge_requests`, `notes`, `discussions`, `draft_notes`, `pipelines`, `jobs/<id>/trace`, `labels`, and `repository/branches`. Instance calls are `/user`, `/users`, and `/merge_requests` [api.ts:gitlab] [node.ts:nodeFetch] [mr.ts:mr] [comments.ts:comment] [pipelines.ts:pipeline] [dashboard.ts:runDashboardTool].
- Writes to GitLab: create, update, merge, approve, unapprove, and rebase MRs; post, edit, resolve, and publish notes and draft notes; run, retry, cancel, and play pipelines and jobs; create labels [mr.ts:mr] [comments.ts:comment] [pipelines.ts:pipeline] [labels.ts:ensureLabel].
- Child processes:
  - git with `remote` (list), `remote get-url`, `rev-parse`, `worktree list|add|remove`, `fetch`, `merge --ff-only`, `status --porcelain`, `rev-list --count`, `show-ref`, and `branch -d|-D` [run.ts:locate] [run.ts:currentBranch] [worktree.ts:checkoutWorktree] [worktree.ts:removeWorktree].
  - `ssh -G <alias>`, which prints the resolved config and connects nowhere [run.ts:sshHostname].
- Fetching an MR head for review updates the local ref `refs/review/mr-<iid>` [worktree.ts:checkoutWorktree].
- Checking out a worktree reuses or creates a local branch. It tries the source branch (or `review/mr-<iid>` for a fork or missing remote branch), then that name under `review/` unless it already starts with `review/`, then `review/mr-<iid>`, skipping names checked out outside the managed root. A missing branch is created with `git worktree add -b`, plus `--track` when it starts from `origin/<source>` [worktree.ts:checkoutWorktree].
- `git fetch origin` contacts the remote with the user's own git credentials (no GitLab token). A reused managed worktree, or an existing local branch checked out into a new worktree, is fast-forwarded with `git merge --ff-only` to the fetched ref; on failure a warning is returned and the branch is left as it was [worktree.ts:checkoutWorktree].
- Filesystem:
  - Reads `../plugin.json` and `../ui/dist/app.html`, or the override file [mcp.ts:readPluginVersion] [mcp.ts:createBundledHtmlReader].
  - Creates `<dataDir>` if needed and reads and writes `<dataDir>/dashboard-state.json` through a `dashboard-state.json.<pid>.<ms>.<rand>.tmp` file renamed into place. An unparsable file is renamed to `dashboard-state.json.corrupt-<ms>` [store.ts:createStore].
  - Creates worktree directories under the managed root [worktree.ts:checkoutWorktree].
  - Runs `stat` and `realpath` checks [node.ts:resolveCwd] [dashboard.ts:defaultIsDir] [worktree.ts:canonicalizePath].
- Timers: `wait` polling sleeps through `Clock` and sends `notifications/progress` beats. The roots request has a timeout [pipelines.ts:wait] [node.ts:nodeDeps] [mcp.ts:server].
- Environment: reads `GITLAB_MCP_TOKENS` and `GITLAB_DASHBOARD_HTML`, the home directory for `~` expansion, and `os.tmpdir()` [main.ts:options] [main.ts:readDashboardHtml] [dashboard.ts:expandHome] [worktree.ts:getWorktreeRoot].

## Verification

- Run: `pnpm --filter gitlab test` (`node --test 'tests/*.test.ts'`)
- Run: `pnpm --filter gitlab typecheck`
- Single test, from `plugins/gitlab`: `node --test --test-name-pattern=<regex> tests/<name>.test.ts`
