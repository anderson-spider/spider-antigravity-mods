# Tailscale MCP Server (`plugins/tailscale/server`)

## Overview

A stdio Model Context Protocol (MCP) server with no runtime dependencies. It runs on Node 22.18+ through native TypeScript type-stripping and exposes `tailscale_get` and `tailscale_write` against `https://api.tailscale.com/api/v2`. `../mcp_config.json` starts it as `node ${PLUGIN_ROOT}/server/main.ts`.

The code is split into these layers:

- `main.ts` captures `TAILSCALE_API_KEY` at startup, removes it from `process.env`, constructs the token provider, and wires stdin/stdout to `mcp.ts`.
- `mcp.ts` implements the JSON-RPC 2.0 MCP protocol (`initialize`, `ping`, `tools/list`, `tools/call`) with no `roots/list` exchange and no filesystem state.
- `tools.ts` defines `SPECS` (including MCP `annotations`) and `runTool` dispatch, validating write methods before credential/path checks.
- `inputs.ts` and `schema.ts` bind `SPECS` input schemas to TypeScript `ToolInputs` at compile time via `SchemaFor` and `allOf`. `schema.ts` matches `plugins/gitlab/server/schema.ts` and `plugins/sonarqube/server/schema.ts`.
- `access.ts` parses `TAILSCALE_API_KEY` (`tskey-api-...`, `tskey-client-<clientId>-<secret>`, or `clientId:tskey-client-...`), exchanges and caches OAuth tokens via `POST /api/v2/oauth/token`, and masks configured secrets.
- `api.ts` implements the pure HTTP client: path hardening (`buildUrl`), whole-tailnet deletion guard (`forbidden`), secret-field stripping and `fields` projection (`transform`), JSON/HuJSON body detection (`buildInit`), formatting/truncation (`format`), and single-retry OAuth refresh on `401` (`call`).
- `node.ts` wraps Node's `fetch` with `redirect: 'manual'` and a 30-second timeout (`TIMEOUT_MS`).

## Interface

- **MCP tools** [tools.ts:SPECS] [tools.ts:runTool]:
  - `tailscale_get`: `{ path: string (required), fields?: string[] }` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`). Sends `GET` with `redact: true`.
  - `tailscale_write`: `{ method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' (required), path: string (required), body?: unknown, ifMatch?: string }` (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`).
- **JSON-RPC methods** [mcp.ts:server]:
  - Requests handled: `initialize`, `ping`, `tools/list`, `tools/call`; any other request with an `id` receives `-32601`.
  - `PROTOCOL = '2025-06-18'`; `initialize` echoes the client's string `protocolVersion` or falls back to `PROTOCOL`, and returns `serverInfo: { name: 'tailscale', version: SERVER_VERSION }` [mcp.ts:PROTOCOL] [mcp.ts:SERVER_VERSION].
- **Credential input** [access.ts:ENV_NAME] [access.ts:parseCredential]:
  - Single environment variable `TAILSCALE_API_KEY` accepting `tskey-api-...` (or any printable ASCII key without `:` or whitespace), `tskey-client-<clientId>-<secret>` (auto-extracting `clientId`), or explicit `clientId:tskey-client-...`.
- **Exported entry points**:
  - `parseCredential`, `maskSecrets`, `createTokenProvider`, `OFF_TEXT` [access.ts:parseCredential] [access.ts:maskSecrets] [access.ts:createTokenProvider] [access.ts:OFF_TEXT].
  - `BASE`, `WRITE_METHODS`, `MAX_CHARS`, `buildUrl`, `forbidden`, `transform`, `buildInit`, `format`, `call` [api.ts:BASE] [api.ts:WRITE_METHODS] [api.ts:MAX_CHARS] [api.ts:buildUrl] [api.ts:forbidden] [api.ts:transform] [api.ts:buildInit] [api.ts:format] [api.ts:call].
  - `nodeFetch`, `TIMEOUT_MS` [node.ts:nodeFetch] [node.ts:TIMEOUT_MS].
  - `SPECS`, `runTool` [tools.ts:SPECS] [tools.ts:runTool].
  - `server` [mcp.ts:server].

## Invariants

- **Startup credential scrub.** `TAILSCALE_API_KEY` is read once into memory and immediately deleted from `process.env` [main.ts:capturedCredential].
- **Check order.** Invalid `tailscale_write` method fails first [tools.ts:runTool], then `provider.check()` (missing, placeholder `${...}`, invalid ASCII, or `tskey-client-` lacking an embedded or explicit `clientId`) [access.ts:parseCredential], then `buildUrl(req.path)` [api.ts:buildUrl], then `forbidden(req.method, path)` [api.ts:forbidden], and only then `provider.getToken()` and the network call [api.ts:call]. Invalid paths and forbidden deletes never trigger an OAuth token exchange.
- **Credential parsing.** Blank strings and unexpanded `${VAR}` placeholders count as `no-key`; `tskey-client-<clientId>-<secret>` extracts `clientId` automatically, while incomplete `tskey-client-...` strings without a valid `<clientId>-<secret>` suffix return `oauth-missing-id`; printable ASCII outside `[\x21-\x7e]` or malformed `:` pairs return `bad-key` [access.ts:parseCredential].
- **OAuth caching and refresh.** OAuth tokens are fetched from `OAUTH_TOKEN_URL` (`https://api.tailscale.com/api/v2/oauth/token`) using `grant_type=client_credentials`, deduplicated while in flight, cached until `OAUTH_REFRESH_SKEW_MS` (`60_000` ms) before expiry (defaulting to `DEFAULT_EXPIRES_IN_SEC = 3_600` when `expires_in` is absent/invalid), and refreshed at most once on an HTTP `401` API response [access.ts:createTokenProvider] [api.ts:call].
- **Path & action guards.** `buildUrl` accepts only strings starting with `/` without `..`, whitespace, `\`, `#`, C0 controls, `%` before `?`, empty/`.` segments (except one trailing `/`), or URL normalization drift [api.ts:buildUrl]. `forbidden` refuses only `DELETE /tailnet/{tailnet}` [api.ts:forbidden].
- **Redaction & masking.** Read responses strip `machineKey`, `nodeKey`, `tailnetLockKey`, `secret`, `s3SecretAccessKey`, `token`, and any key matching `/(Key|Secret|Token)$/` before applying `fields` [api.ts:transform]. Configured API keys, OAuth `clientSecret`, and OAuth `access_token` (raw, URL-encoded, and Basic-encoded) are replaced with `[token]` across all outputs and error messages [access.ts:maskSecrets] [api.ts:format] [api.ts:call].
- **Truncation.** Responses are capped at `MAX_CHARS = 60_000` characters of body after masking [api.ts:format].
- **Redirects & timeouts.** `nodeFetch` sets `redirect: 'manual'` so `Authorization` is never forwarded on `3xx` responses, and applies `AbortSignal.timeout(30_000)` [node.ts:nodeFetch].
- **Output channels.** stdout carries only newline-delimited JSON-RPC frames; diagnostic logs go to stderr [main.ts:mcp].

## Side Effects

- **Environment.** Reads and deletes `TAILSCALE_API_KEY` from `process.env` at startup [main.ts:capturedCredential].
- **stdio.** Reads JSON-RPC lines from stdin and writes JSON-RPC responses to stdout; writes unexpected uncaught tool/parse errors to stderr [main.ts:mcp].
- **Filesystem.** Reads `../plugin.json` synchronously at module load to populate `SERVER_VERSION` [mcp.ts:readPluginVersion]. Writes nothing to disk.
- **Outbound HTTP.** Sends HTTPS requests only to `https://api.tailscale.com/api/v2` (including `POST /api/v2/oauth/token` when configured with `clientId:tskey-client-...`) [api.ts:BASE] [access.ts:OAUTH_TOKEN_URL].
- **Process.** Never spawns child processes and never calls `process.exit`.

## Verification

- Run: `pnpm --filter tailscale test`
- Run: `pnpm --filter tailscale typecheck`
