---
name: tailscale
description: Query and manage a Tailscale tailnet through the Tailscale API v2 (devices, subnet routes, exit nodes, ACLs/grants in HuJSON, MagicDNS, auth keys, and webhooks) using this plugin's Tailscale MCP server (`tailscale_tailscale`). Use automatically whenever the user mentions Tailscale, tailnet, MagicDNS, tailnet ACLs/grants, HuJSON policy, subnet routes, exit nodes, or Tailscale devices/keys/webhooks.
---

# Tailscale

Use this plugin's MCP server (`tailscale_tailscale`) to inspect and manage your tailnet through `https://api.tailscale.com/api/v2`.

## Tools (`tailscale_tailscale` MCP server)

Tools may be exposed directly or lazy-loaded via `call_mcp_tool` with `ServerName: "tailscale_tailscale"`:

- `tailscale_get`: Read any Tailscale API v2 endpoint with `GET`. Always accepts `path` (starting with `/`, using `-` for the default tailnet) and optional `fields` to keep only selected keys at any nesting level. Secret fields (`machineKey`, `nodeKey`, `tailnetLockKey`, `secret`, `s3SecretAccessKey`, `token`, and anything ending in `Key`, `Secret`, or `Token`) are automatically stripped.
- `tailscale_write`: Mutate tailnet resources (`POST`, `PUT`, `PATCH`, `DELETE`). Whole-tailnet deletion (`DELETE /tailnet/{tailnet}`) is refused by the server. Write responses retain newly created key secrets (for example from `POST /tailnet/-/keys`), so handle those responses privately and never write secrets to files or commits.

## Common API v2 Endpoints

Use `-` for the default tailnet (or an explicit tailnet domain/ID):

| Area | Method | Path | Notes |
| :--- | :--- | :--- | :--- |
| Devices | `GET` | `/tailnet/-/devices` | Use `fields` (e.g. `["id","hostname","os","addresses","tags","connectedToControl","lastSeen","keyExpiryDisabled","expires"]`) |
| Device details | `GET` | `/device/{deviceId}` | Single node inspection |
| Device routes | `GET` / `POST` | `/device/{deviceId}/routes` | `POST` body `{"routes":["10.0.0.0/24","0.0.0.0/0","::/0"]}` |
| Authorize / tags / expiry | `POST` | `/device/{deviceId}/authorized`, `/device/{deviceId}/tags`, `/device/{deviceId}/expire` | Device lifecycle actions |
| Delete device | `DELETE` | `/device/{deviceId}` | Removes a node from the tailnet |
| ACL / Policy (HuJSON) | `GET` / `POST` | `/tailnet/-/acl` | Keep quoted `ETag` from `GET` and pass in `ifMatch` on `POST` |
| Validate / preview ACL | `POST` | `/tailnet/-/acl/validate`, `/tailnet/-/acl/preview` | Validate policy changes before applying |
| DNS | `GET` / `POST` | `/tailnet/-/dns/nameservers`, `/tailnet/-/dns/preferences`, `/tailnet/-/dns/searchpaths`, `/tailnet/-/dns/split-dns` | MagicDNS, global nameservers, split DNS |
| Auth keys | `GET` / `POST` / `DELETE` | `/tailnet/-/keys`, `/tailnet/-/keys/{keyId}` | New key secrets are returned once on `POST` |
| Webhooks | `GET` / `POST` / `DELETE` | `/tailnet/-/webhooks`, `/tailnet/-/webhooks/{endpointId}` | Tailnet event webhooks |
| Users & Settings | `GET` | `/tailnet/-/users`, `/tailnet/-/settings` | Users and tailnet settings |

## Safe Operational Workflow

1. **Minimize large list payloads**: Tailscale list endpoints are unpaginated and replies past `60,000` characters are truncated. Pass `fields` on `tailscale_get` whenever listing devices or keys.
2. **Require explicit confirmation before writes**: Never call `tailscale_write` (except read-like validation endpoints such as `/tailnet/-/acl/validate` when validating a proposed change) without summarizing the exact `method`, `path`, and payload to the user and getting explicit confirmation.
3. **Safe ACL / Grant updates (ETag + HuJSON)**:
   - Call `tailscale_get` on `/tailnet/-/acl` first and keep the returned quoted `ETag` (for example `"e0b2816b418"`).
   - If passing a HuJSON string with comments or trailing commas, send `body` as a string (not a parsed object) so the server preserves comments and sends `Content-Type: application/hujson`.
   - Validate with `POST /tailnet/-/acl/validate` when appropriate, summarize the diff for the user, and only then call `tailscale_write` (`POST /tailnet/-/acl`) with `ifMatch` set to the quoted `ETag`.
   - If the API returns `HTTP 412`, re-fetch `/tailnet/-/acl`, reconcile with the newer policy, and confirm again before retrying.
4. **Error handling**: If `tailscale_get` or `tailscale_write` reports missing/invalid `TAILSCALE_API_KEY` or `HTTP 401`/`403`, show the error verbatim and do not guess or work around authentication.
