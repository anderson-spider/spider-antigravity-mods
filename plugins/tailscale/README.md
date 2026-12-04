# Tailscale Plugin for Antigravity

Query and manage your Tailscale tailnet through the Tailscale API v2 (`https://api.tailscale.com/api/v2`) directly from Google Antigravity, using either an API access token (`tskey-api-...`) or an OAuth client secret (`tskey-client-...`, or explicit `clientId:tskey-client-...`).

## Installation

Install from the repository tag or directory using the Antigravity CLI:

```bash
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/tailscale-v0.1.1/plugins/tailscale
```

Or symlink locally for development:

```bash
ln -s "$(pwd)/plugins/tailscale" ~/.gemini/config/plugins/tailscale
```

## Configuration

This plugin declares one credential variable (`TAILSCALE_API_KEY`) in `mcp_config.json`, so Antigravity prompts you to configure it when enabling the plugin (via `/plugin` in the CLI or **Customizations > Installed** in Antigravity Desktop).

Supported credential formats in `TAILSCALE_API_KEY`:

1. **API access token** (`tskey-api-...`): generated in the Tailscale Admin Console under **Settings > Keys** (expires in 1–90 days).
2. **OAuth client secret** (`tskey-client-...`, or explicit `clientId:tskey-client-...`): generated under **Settings > Trust credentials** with least-privilege scopes (`client_id` is extracted automatically from `tskey-client-<clientId>-<secret>`, exchanged for 1-hour Bearer tokens at `https://api.tailscale.com/api/v2/oauth/token`, cached in memory, and refreshed automatically on expiration or a `401` response).

You can also export `TAILSCALE_API_KEY` in the environment before launching Antigravity and reload MCP.

## Tools

- **`tailscale_get`**: Read any Tailscale API v2 resource (`GET`).
  - `path` (required): path relative to `https://api.tailscale.com/api/v2`, starting with `/` (use `-` for the default tailnet, e.g. `/tailnet/-/devices`).
  - `fields` (optional): list of JSON keys to keep at any nesting level, useful for keeping unpaginated responses under the `60,000`-character cap.
  - Read responses show the response `ETag` when present and automatically strip secret fields (`machineKey`, `nodeKey`, `tailnetLockKey`, `secret`, `s3SecretAccessKey`, `token`, and any key ending in `Key`, `Secret`, or `Token`).
- **`tailscale_write`**: Modify tailnet resources (`POST`, `PUT`, `PATCH`, `DELETE`) after user confirmation.
  - `method` (required): `POST`, `PUT`, `PATCH`, or `DELETE`.
  - `path` (required): relative API path starting with `/`.
  - `body` (optional): JSON object or string (non-JSON strings such as commented HuJSON ACL policies are sent as `application/hujson`).
  - `ifMatch` (optional): quoted `ETag` from `GET /tailnet/-/acl` to prevent overwriting concurrent policy edits (`412 Precondition Failed`).
  - Whole-tailnet deletion (`DELETE /tailnet/{tailnet}`) is refused. Write responses retain newly created key secrets (which Tailscale displays only once), while still masking your configured `TAILSCALE_API_KEY` and any OAuth secret/access token.

## Security & Privacy

- `TAILSCALE_API_KEY` is captured once at server startup and immediately deleted from `process.env`.
- Requests are sent only to `https://api.tailscale.com/api/v2` (and `https://api.tailscale.com/api/v2/oauth/token` for OAuth credentials).
- Relative paths are validated against traversal (`..`), percent-encoded segments, control characters, whitespace, fragments, and URL parser normalization mismatches.
- HTTP calls use `redirect: 'manual'` (never forwarding `Authorization` on `3xx` redirects) and a 30-second `AbortSignal.timeout`.
- Configured credentials and OAuth tokens are masked as `[token]` across all tool replies and error messages.

## Development & Tests

From the repository root:

```bash
pnpm --filter tailscale test
pnpm --filter tailscale typecheck
agy plugin validate --strict plugins/tailscale
```

All tests are offline and use injected fake fetches.
