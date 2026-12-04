# Tailscale Plugin (`plugins/tailscale`)

## Overview

This is a Google Antigravity plugin for querying and managing a Tailscale tailnet through the Tailscale API v2 (`https://api.tailscale.com/api/v2`). The folder holds the package manifests, logo, skill, tests, and the stdio MCP server in `server/`.

- **`plugin.json`** is the Antigravity plugin manifest: `$schema`, `name: "tailscale"`, `displayName`, `version`, `description`, `logo: "assets/logo.svg"`, `author`, `homepage`, `repository`, `license`, `keywords`, and `suggestedPrompts`.
  - Its `version` is the release source of truth. `scripts/check-versions.mjs` requires it to be strict semver and to match the top `CHANGELOG.md` heading and the `tailscale` row of the root `README.md` table.
  - `server/mcp.ts` reads this file at startup to report `serverInfo.version` [server/mcp.ts:readPluginVersion].
- **`mcp_config.json`** registers a single MCP server, `tailscale`, which runs `node ${PLUGIN_ROOT}/server/main.ts` and declares the `TAILSCALE_API_KEY` variable (`tskey-api-...`, `tskey-client-<clientId>-<secret>`, or `clientId:tskey-client-...`).
- **`package.json`** (dev-only and private) defines `test` (`node --test 'tests/*.test.ts'`) and `typecheck` (`tsc`), with zero runtime `dependencies`.
- **`tsconfig.json`** type-checks both `server` and `tests` with `noEmit` and `erasableSyntaxOnly`.
- **Release packaging.** `scripts/package-plugin.mjs` builds the release zip and excludes `tests/`, `package.json`, `tsconfig.json`, `.DS_Store`, `EGM.md`, `*.test.*`, and `*.tsbuildinfo`. `README.md` and `CHANGELOG.md` ship in the archive.

## Subdirectories & Boundaries

- `server`: [`./server/EGM.md`](./server/EGM.md). A zero-dependency stdio MCP server exposing `tailscale_get` and `tailscale_write`, supporting both API keys and OAuth client credentials (`tskey-client-<clientId>-<secret>` or `clientId:tskey-client-...`), with path validation, whole-tailnet deletion blocking, read secret stripping, and secret masking.
- `skills/tailscale`: [`./skills/tailscale/SKILL.md`](./skills/tailscale/SKILL.md). Agent skill documenting Tailscale API v2 endpoints, `fields` usage, and safe `ETag`/HuJSON confirmation workflows.
- `tests` (excluded from contracts) holds offline Node test suites and `schema-types.ts`. Run them with `pnpm --filter tailscale test`.
- `assets` (excluded from contracts) holds `logo.svg` referenced by `plugin.json`.
