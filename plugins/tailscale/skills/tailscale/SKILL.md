---
name: tailscale
description: Query and manage a Tailscale tailnet via API v2. Use for tailnet devices, subnet routes, exit nodes, ACLs/grants (HuJSON), MagicDNS, auth keys, or webhooks.
---

# Tailscale

Server: `tailscale_tailscale` (direct or via `call_mcp_tool`), targeting `https://api.tailscale.com/api/v2`.

## Tools

- `tailscale_get`: `GET` any API v2 `path` (`-` = default tailnet); accepts `fields` to filter keys at any depth. Secret fields (`*Key`, `*Secret`, `*Token`) are stripped automatically.
- `tailscale_write`: `POST`, `PUT`, `PATCH`, or `DELETE` tailnet resources (whole-tailnet `DELETE /tailnet/{tailnet}` is refused). New-key secrets returned on `POST` appear once — handle privately and never save to files or commits.

## Common API v2 endpoints

Use `-` for the default tailnet (or an explicit tailnet domain/ID):

| Area | Method | Path | Notes |
| :--- | :--- | :--- | :--- |
| Devices | `GET` | `/tailnet/-/devices` | Pass `fields` (e.g. `["id","hostname","os","addresses","tags","connectedToControl","lastSeen","keyExpiryDisabled","expires"]`) |
| Device | `GET` / `DELETE` | `/device/{deviceId}` | Inspect or remove a node |
| Routes / exit node | `GET` / `POST` | `/device/{deviceId}/routes` | `POST` body `{"routes":["10.0.0.0/24","0.0.0.0/0","::/0"]}` |
| Device lifecycle | `POST` | `/device/{deviceId}/authorized`, `/device/{deviceId}/tags`, `/device/{deviceId}/expire` | Authorize, tag, or expire key |
| ACL / grants | `GET` / `POST` | `/tailnet/-/acl` | Keep quoted `ETag` from `GET` for `ifMatch` on `POST` |
| ACL checks | `POST` | `/tailnet/-/acl/validate`, `/tailnet/-/acl/preview` | Validate or preview policy before applying |
| DNS | `GET` / `POST` | `/tailnet/-/dns/nameservers`, `/tailnet/-/dns/preferences`, `/tailnet/-/dns/searchpaths`, `/tailnet/-/dns/split-dns` | Global DNS, MagicDNS, search paths, split DNS |
| Auth keys | `GET` / `POST` / `DELETE` | `/tailnet/-/keys`, `/tailnet/-/keys/{keyId}` | List, create, or delete keys |
| Webhooks | `GET` / `POST` / `DELETE` | `/tailnet/-/webhooks`, `/tailnet/-/webhooks/{endpointId}` | Tailnet event webhooks |
| Users & settings | `GET` | `/tailnet/-/users`, `/tailnet/-/settings` | Users and tailnet settings |

## Workflow & safety

- **Limit list payloads**: list endpoints are unpaginated and replies truncate at `60,000` chars — pass `fields` on `tailscale_get` when listing devices or keys.
- **Confirm before writes**: before any mutating `tailscale_write`, summarize the exact `method`, `path`, and payload and get explicit user confirmation (read-only ACL checks `/tailnet/-/acl/validate` and `/tailnet/-/acl/preview` may run beforehand).
- **Safe ACL / grant edits**: `GET /tailnet/-/acl` first and keep its quoted `ETag`; send HuJSON with comments or trailing commas as a raw `string` `body` so comments are preserved (`application/hujson`); validate with `/tailnet/-/acl/validate`, show the diff, confirm, then `POST /tailnet/-/acl` with `ifMatch`. On `HTTP 412`, re-fetch, reconcile, and re-confirm.
- **Auth errors**: on missing/invalid `TAILSCALE_API_KEY` or `401`/`403`, show the error verbatim and stop.
