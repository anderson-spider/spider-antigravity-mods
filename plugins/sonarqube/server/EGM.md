# SonarQube MCP Server (`plugins/sonarqube/server`)

## Overview

A stdio Model Context Protocol (MCP) server with no runtime dependencies. It runs on Node 22.18+ through native TypeScript
type-stripping and exposes eight read-only SonarQube Web API tools. `../mcp_config.json` starts it as
`node ${PLUGIN_ROOT}/server/main.ts`.

The code is split into these layers:

- `main.ts` wires the process: it takes a credential snapshot from the environment, reads JSON-RPC from stdin, writes
  to stdout, and logs to stderr.
- `mcp.ts` implements the JSON-RPC/MCP protocol: initialize, tool listing and calls, and the client `roots/list`
  exchange.
- `run.ts` runs one tool call. It picks the instance (`prod` or `stage`), resolves access, masks the token, caps the
  reply size, and maps errors.
- The tool handlers live in `quality.ts`, `issues.ts`, `hotspots.ts` and `branches.ts`. They share input validation
  from `input.ts`, the GET-only client from `api.ts`, and `sonar-project.properties` discovery from `project.ts`.
- `node.ts` holds the Node adapters: `fetch` with manual redirect handling, environment access, and filesystem probes.
- `tools.ts` is the tool registry: input schemas plus handlers.
- `inputs.ts` and `schema.ts` make `tsc` fail when an input schema in `tools.ts` drifts from `ToolInputs`. `inputs.ts`
  holds only types. `schema.ts` also exports one runtime value, `allOf`, which `tools.ts` calls at module load to build
  the schema `enum` arrays.

`schema.ts` is byte-identical to `plugins/gitlab/server/schema.ts`. Its header comment mentions
`scripts/plugin-template/hooks/schema.ts.tmpl` and `scripts/check-consistency.mjs`, but neither file exists in this
repository. Nothing enforces the copy, so keep the two files in sync by hand.

## Interface

- **MCP tools** (registered in this order): `sonarqube_quality_gate`, `sonarqube_measures`, `sonarqube_file_measures`,
  `sonarqube_issues`, `sonarqube_issue`, `sonarqube_rule`, `sonarqube_hotspots`, `sonarqube_branches`
  [tools.ts:SPECS]. Each one maps to a handler: `qualityGate`, `measures`, `fileMeasures`, `issues`, `issue`, `rule`,
  `hotspots`, `branches` [tools.ts:TOOLS].
- **Required tool inputs**: `metricKeys` (`sonarqube_measures`, `sonarqube_file_measures`), `issueKey`
  (`sonarqube_issue`) and `ruleKey` (`sonarqube_rule`). All other inputs are optional [tools.ts:SPECS]
  [inputs.ts:ToolInputs].
- **Shared optional inputs**:
  - Most tools accept `environment` (`prod` or `stage`), `cwd`, `projectKey`, `branch` and `pullRequest`.
  - `sonarqube_rule` takes only `ruleKey` and `environment`.
  - `sonarqube_branches` takes no `pullRequest`.

  [tools.ts:SPECS] [inputs.ts:ToolInputs]
- **Tool-specific optional inputs**:
  - `sonarqube_file_measures`: `q`, `sortMetric`, `descending`, `page`, `pageSize`.
  - `sonarqube_issues`: `statuses`, `severities`, `type`, `page`, `pageSize`.
  - `sonarqube_hotspots`: `status`, `page`, `pageSize`.

  [tools.ts:SPECS]
- **Enumerations**:
  - `ENVIRONMENTS` = `prod`, `stage` [access.ts:ENVIRONMENTS].
  - `STATUSES` = `OPEN`, `CONFIRMED`, `REOPENED`, `RESOLVED`, `CLOSED` [issues.ts:STATUSES].
  - `SEVERITIES` = `BLOCKER`, `CRITICAL`, `MAJOR`, `MINOR`, `INFO` [issues.ts:SEVERITIES].
  - `TYPES` = `BUG`, `VULNERABILITY`, `CODE_SMELL` [issues.ts:TYPES].
  - `HOTSPOT_STATUSES` = `TO_REVIEW`, `REVIEWED` [hotspots.ts:HOTSPOT_STATUSES].
- **JSON-RPC methods**:
  - Requests handled: `initialize`, `ping`, `tools/list`, `tools/call`. Any other request that has an id gets error
    `-32601` [mcp.ts:server].
  - Notification handled: `notifications/roots/list_changed` [mcp.ts:server].
  - Request sent to the client: `roots/list`, only when the client declared the `roots` capability [mcp.ts:server].
- **Protocol constants**:
  - `PROTOCOL = '2025-06-18'`. `initialize` returns it only when the client sends no string `protocolVersion`;
    otherwise it echoes the client's version [mcp.ts:PROTOCOL].
  - `serverInfo` is `{ name: 'sonarqube', version: SERVER_VERSION }` [mcp.ts:SERVER_VERSION].
- **SonarQube endpoints** (`ENDPOINTS`) [api.ts:ENDPOINTS]:
  - `/api/qualitygates/project_status`
  - `/api/measures/component`
  - `/api/measures/component_tree`
  - `/api/issues/search`
  - `/api/rules/show`
  - `/api/hotspots/search`
  - `/api/project_branches/list`
  - `/api/project_pull_requests/list`
- **Credential environment variables** (`ENV_NAMES`): `SONARQUBE_URL`, `SONARQUBE_TOKEN`, `SONAR_URL`, `SONAR_TOKEN`,
  `STAGE_SONARQUBE_URL`, `STAGE_SONARQUBE_TOKEN`, `STAGE_SONAR_URL`, `STAGE_SONAR_TOKEN` [access.ts:ENV_NAMES].
- **Exported entry points**:
  - `server(deps): Server` exposes `receive(line)`. `folderOf(roots)` returns the folder of the first root when that
    root is a `file://` URI, else `undefined`; later roots are never inspected [mcp.ts:server] [mcp.ts:folderOf].
  - `run(deps, tool, input, options): Promise<Reply>` [run.ts:run]. Helpers: `reply`, `maskToken` [run.ts:maskToken].
  - `resolveAccess(io, options, environment = 'prod')` returns either `{ base, token, source }` or
    `{ off: 'none' | 'half-option' | 'bad-token' | 'bad-url' }` [access.ts:resolveAccess]. Helpers: `checkToken`,
    `checkUrl`, `offText` [access.ts:checkUrl].
  - `sonar(fetch, base, token): Sonar` is the GET-only client, and `urlOf(base, endpoint, params)` builds its URLs
    [api.ts:sonar] [api.ts:urlOf]. It throws `SonarError` [api.ts:SonarError].
  - `findProjectKey(io)` returns `{ key, file }` or `undefined`. Helpers: `propertyKey`, `foldersUp`, `parentOf`
    [project.ts:findProjectKey].
  - Node adapters: `nodeDeps(cwd, envSnapshot?)`, `nodeFetch(url, init, fetcher?)`,
    `resolveCwd(inputCwd, fallbackCwd, isDir?)` [node.ts:nodeDeps] [node.ts:nodeFetch] [node.ts:resolveCwd].
  - Input helpers: `InputError`, `text`, `required`, `list`, `oneOf`, `integer`, `paging`, `scope`, `projectKey`,
    `json`, `isObject`, `arrayOf`, and `PAGE_SIZE_MAX` [input.ts:InputError] [input.ts:arrayOf]
    [input.ts:PAGE_SIZE_MAX]. Issue helpers: `issueOf`, `htmlText` [issues.ts:htmlText].
  - Compile-time schema helpers: `allOf` (an identity at runtime) and `SchemaFor` [schema.ts:allOf]
    [schema.ts:SchemaFor].

## Invariants

- **Read-only.** Every SonarQube request is a `GET` to `base` plus a fixed `ENDPOINTS` path. The `Fetch` type allows
  only `method: 'GET'`, and redirect hops are hard-coded to `GET`. No tool input chooses the URL path [api.ts:Fetch]
  [api.ts:urlOf] [node.ts:nodeFetch].
- **Credentials are read once.** At startup, all eight `ENV_NAMES` are copied into `capturedEnv` and deleted from
  `process.env` [main.ts:capturedEnv]. `main.ts` always calls `run` with options `{}`, so at runtime access comes only
  from that snapshot [main.ts:mcp].
- **Access selection** [access.ts:pick] [access.ts:ENV_PAIRS]:
  - Options are tried first: `url`/`token` for `prod`, `stageUrl`/`stageToken` for `stage`. Setting only one of the
    pair returns `half-option`.
  - Then environment pairs are tried in order: `SONARQUBE_*` then `SONAR_*` for `prod`, and `STAGE_SONARQUBE_*` then
    `STAGE_SONAR_*` for `stage`.
  - A pair counts only when both values are set. Pairs are never mixed, and `stage` never falls back to `prod`. If no
    pair is complete, the result is `none`.
- **Unset values.** A value counts as unset when it is blank or an unexpanded placeholder matching
  `UNEXPANDED_PLACEHOLDER` (`/^\$\{[A-Z0-9_]+\}$/`) [access.ts:isSet].
- **Token check.** The trimmed token must match `TOKEN_SHAPE` (`/^[\x21-\x7e]{1,512}$/`) [access.ts:checkToken]. It
  is checked before the URL, so `bad-token` wins over `bad-url` [access.ts:resolveAccess].
- **URL check.** The URL must use `https:` and carry no credentials, query or fragment. The base is the origin plus
  the pathname without trailing slashes, so a context path is kept [access.ts:checkUrl].
- **Refusals.** Use `OFF_TEXT` or `STAGE_OFF_TEXT` through `offText`. These texts name variables but never their
  values, and the reply is marked `isError` [access.ts:offText] [run.ts:run].
- **`environment` input.** Absent or null means `prod`. Otherwise the trimmed, lower-cased value must be `prod` or
  `stage`, or the call returns an `isError` reply [run.ts:parseEnvironment].
- **Masking.** After access resolves, every reply, error replies included, has the raw token and `btoa('<token>:')`
  replaced by `[token]` [run.ts:maskToken] [run.ts:run].
- **Size caps**:
  - `MAX_CHARS = 60_000` reply characters, then the suffix `[cut at 60000 characters: page or filter for less]`
    [run.ts:reply].
  - `RULE_TEXT_MAX = 6_000` characters of rule description, then `[cut]` [issues.ts:rule].
  - `LISTED_MAX = 30` branches and 30 pull requests, with the main branch listed first when it passes the `branch`
    filter [branches.ts:branches].
  - `BODY_PREVIEW = 500` characters of a response body quoted in error messages [api.ts:BODY_PREVIEW].
- **Paging.** `page` is an integer from 1 to 10000 (default 1). `pageSize` is an integer from 1 to
  `PAGE_SIZE_MAX = 100` (default 20). They are sent as `p` and `ps` [input.ts:paging] [input.ts:integer].
- **`metricKeys`** is required and must hold 1 to `METRIC_KEYS_MAX = 20` non-empty strings [quality.ts:metricKeysOf].
- **Input normalization**:
  - `branch` and `pullRequest` cannot both be set; passing both throws `InputError` [input.ts:scope].
  - String inputs are trimmed and must not be empty. List inputs must be non-empty arrays of non-empty strings
    [input.ts:text] [input.ts:list].
  - Enum values are upper-cased before they are checked [input.ts:oneOf].
  - `descending` must be a boolean [quality.ts:fileMeasures].
- **Tool defaults**:
  - `sonarqube_issues` uses `OPEN_STATUSES` (`OPEN`, `CONFIRMED`, `REOPENED`) when `statuses` is absent
    [issues.ts:issues].
  - `sonarqube_issue` always filters by `OPEN_STATUSES` and answers `{ issue: null }` when nothing matches
    [issues.ts:issue].
  - `sonarqube_hotspots` uses `TO_REVIEW` when `status` is absent [hotspots.ts:hotspots].
  - `sonarqube_file_measures` always sends `qualifiers=FIL` and `strategy=all` [quality.ts:fileMeasures].
  - `sonarqube_file_measures` `sortMetric` sends `metricSort=<metric>` and `asc`, plus `s=metricPeriod` and
    `metricPeriodSort=1` for `new_*` keys, else `s=metric`. It always adds `metricSortFilter=withMeasuresOnly`, which
    drops files with no value for that metric. It is not checked against `metricKeys` [quality.ts:sortParams]
    [quality.ts:fileMeasures].
  - `sonarqube_branches` treats `branch` as an exact-name filter on branch names and pull-request source branches,
    not as an analysis scope. Each `total` counts the filtered set [branches.ts:branches].
- **Project key resolution**:
  - An explicit `projectKey` wins. Otherwise the server searches each folder from `cwd` upward for
    `sonar-project.properties` with `sonar.projectKey`, nearest folder first [input.ts:projectKey]
    [project.ts:findProjectKey].
  - Exceptions: `sonarqube_rule` takes no project. `sonarqube_issue` detects the key only when `branch` or
    `pullRequest` is set; otherwise it sends `componentKeys` only when `projectKey` is given [issues.ts:issue].
  - The search stops at the first folder that contains `.git`. If no folder up to the filesystem root contains `.git`,
    only `cwd` is checked [project.ts:foldersUp].
  - The file is parsed with Java properties syntax, and the last `sonar.projectKey` wins [project.ts:propertyKey].
- **Working folder**:
  - A `cwd` input must be a non-empty absolute path to an existing directory, or the call returns an `isError` reply
    [node.ts:resolveCwd] [main.ts:mcp].
  - Without `cwd`, the server uses the folder of the first MCP root when that root is a `file://` URI (a later
    `file://` root is never used). When `roots/list` times out, fails, or is superseded by a `list_changed`, it keeps
    the last known folder. An answer whose first root is not `file://` clears the folder. With no folder, it uses
    `process.cwd()` [mcp.ts:folderOf] [mcp.ts:server] [main.ts:mcp].
  - `roots/list` waits `rootsTimeoutMs` (default 2000 ms). An answer that arrives after a `list_changed` notification
    is discarded [mcp.ts:server].
  - `roots/list` is sent lazily by every `tools/call` while the roots are stale (`sonarqube_rule` and calls with an
    explicit `cwd` included). Concurrent calls in that state each send their own request, with no deduplication
    [mcp.ts:server].
- **Redirects.** At most `REDIRECTS = 3` hops are followed by hand. Once a hop leaves the configured origin, the
  `Authorization` header is dropped for that hop and every later one [node.ts:nodeFetch].
- **Error mapping**:
  - `InputError` and `SonarError` become masked `isError` replies [run.ts:run].
  - A fetch rejection becomes "The SonarQube server did not answer: ...". HTTP 401/403 becomes a token-refused
    message. 404 becomes a not-found message that quotes the body's `errors[].msg`, else the endpoint path. Any other
    status of 400 or above becomes "SonarQube answered HTTP <n>: ..." with the `errors[].msg` values joined by `; `,
    else the first 500 body characters. A body that is not JSON becomes an error [api.ts:sonar] [api.ts:apiErrors].
  - Any other exception is logged and returns a generic `isError` text [mcp.ts:server].
  - A pull-request listing failure is reported as `pullRequests.error` instead of failing the tool
    [branches.ts:branches].
- **Protocol errors**:
  - Only tool names in `SPECS` are accepted. Anything else gets error `-32602 Unknown tool` [mcp.ts:NAMES].
  - Input that cannot be parsed gets `-32700`, and a message that is not an object gets `-32600`. Blank lines are
    ignored [mcp.ts:server].
- **Output channels.** stdout carries only newline-delimited JSON-RPC messages. Diagnostics go to stderr
  [main.ts:mcp].
- **Version.** `SERVER_VERSION` is read from `../plugin.json`. It falls back to `'0.0.0'` when the file is unreadable or
  has no version [mcp.ts:readPluginVersion].

## Side Effects

- **Environment.** At startup the eight credential variables are read from `process.env` and deleted from it
  [main.ts:capturedEnv]. `process.cwd()` is read as the last fallback for the working folder [main.ts:mcp].
- **stdio**:
  - stdin is read line by line with `node:readline` [main.ts:createInterface].
  - stdout receives JSON-RPC responses and server-initiated `roots/list` requests [main.ts:mcp] [mcp.ts:server].
  - stderr receives `sonarqube: receive failed: <stack>` and `sonarqube: <tool> failed: <stack>`. These logs do not
    pass through `maskToken` [main.ts:createInterface] [mcp.ts:server].
- **Filesystem reads only**:
  - `../plugin.json` is read synchronously when the module loads [mcp.ts:readPluginVersion].
  - `stat` checks a `cwd` input [node.ts:resolveCwd].
  - `access` probes `<dir>/.git` in each folder walked upward [node.ts:pathExists].
  - `readFile` reads `<dir>/sonar-project.properties` [node.ts:nodeDeps].
  - Nothing writes to the filesystem.
- **Outbound HTTP.** Requests use `GET <base><endpoint>?<query>` with `Authorization: Basic base64(<token>:)` and
  `Accept: application/json`. Redirects are handled manually, and redirect bodies are cancelled before the next hop
  [api.ts:sonar] [node.ts:nodeFetch]. `sonarqube_branches` makes two requests; every other tool makes one
  [branches.ts:branches].
- **Timers.** Each pending `roots/list` request holds one `setTimeout` [mcp.ts:server].
- **Process.** The server never calls `process.exit` and never spawns child processes [main.ts:mcp].

## Verification

- Run: `pnpm --filter sonarqube test` (Node test runner over `../tests/*.test.ts`)
- Run: `pnpm --filter sonarqube typecheck`
