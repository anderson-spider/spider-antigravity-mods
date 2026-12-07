# Changelog

## 0.1.2

### Changed

- Slimmed `skills/tailscale/SKILL.md` frontmatter description and body to reduce per-turn context load, trimming schema duplication with `server/tools.ts` while keeping literal API v2 endpoint paths, `fields` list truncation guidance, write confirmations, and ETag/HuJSON ACL rules.

## 0.1.1

### Features

- Automatically extract `client_id` from bare `tskey-client-<clientId>-<secret>` OAuth client secrets pasted into `TAILSCALE_API_KEY` (while keeping explicit `clientId:tskey-client-...` support).

## 0.1.0

### Features

- Initial release of the `tailscale` Antigravity plugin with a zero-dependency Node 22.18+ stdio MCP server.
- Expose `tailscale_get` and `tailscale_write` tools covering the Tailscale API v2, with secret-field redaction on reads, recursive `fields` projection, HuJSON vs JSON detection, `ETag`/`If-Match` concurrency support, 60,000-character truncation, and whole-tailnet deletion refusal.
- Support both API access tokens (`tskey-api-...`) and OAuth trust credentials (`clientId:tskey-client-...`) in the `TAILSCALE_API_KEY` configuration variable, with in-memory OAuth token caching, concurrent exchange deduplication, and single-retry refresh on `401`.
- Harden HTTP transport (`redirect: 'manual'`, 30s timeout), startup environment scrubbing, and secret masking across outputs and error messages.
- Add `skills/tailscale/SKILL.md` with API v2 endpoint references and safe ACL/write workflows.
