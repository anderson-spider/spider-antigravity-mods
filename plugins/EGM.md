# plugins

## Overview

Each subdirectory is a self-contained Google Antigravity plugin and a pnpm workspace package (`pnpm-workspace.yaml` lists `plugins/*`). Every plugin has these root files:

- `plugin.json`: the manifest. Its `name` must equal the directory name. Its `version` must match the top `CHANGELOG.md` heading and the root `README.md` table. `scripts/check-versions.mjs` enforces both, and `scripts/package-plugin.mjs` also enforces the name rule.
- `mcp_config.json`: launches one stdio MCP server with `node` and `${PLUGIN_ROOT}`.
- `package.json`: holds `test` and `typecheck` scripts and has no runtime `dependencies`.
- `README.md` and `CHANGELOG.md`.

Release tags named `<name>-v<X.Y.Z>` package one plugin through `scripts/package-plugin.mjs`. `.github/workflows/release.yml` accepts any `*-v[0-9]*` tag, and `scripts/release-workflow.mjs` checks it against `plugins/<name>/plugin.json`. The zip includes every file under `plugins/<name>/` except the paths that `scripts/package-plugin.mjs:shouldExcludePluginPath` filters out:

- the `tests`, `node_modules`, `.git` and `.data` folders, at any depth;
- every `package.json`, `tsconfig.json`, `.DS_Store` and `EGM.md`, and every `*.test.*` and `*.tsbuildinfo` file;
- `assets/screenshots/`;
- for `claude-agent`, `gitlab`, and any plugin with `ui/vite.config.ts`, the React UI sources: `ui/src/`, `ui/app.html`, `ui/tsconfig.json` and `ui/vite.config.ts`;
- for `usage-monitor`, the whole `ui/` tree, `scripts/check-syntax.mjs`, and the build inputs `mcp/build-mcp-app.mjs`, `mcp/dashboard-entry.mjs`, `mcp/health-card-entry.mjs` and `mcp/ui-bridge-entry.mjs`.

The `EGM.md` contracts are for the repository only and are not shipped.

All five MCP servers speak JSON-RPC 2.0 over stdio. Their `initialize` echoes the client's requested `protocolVersion` string and falls back to `2025-06-18`.

## Subdirectories & Boundaries

- claude-agent: [./claude-agent/EGM.md](./claude-agent/EGM.md) - Claude Code monitor and Antigravity bridge.
  - The TypeScript MCP server spawns `@agentclientprotocol/claude-agent-acp` and speaks ACP to it.
  - It persists sessions to `${PLUGIN_DATA}/claude-agent-state.json`.
  - It exposes `claude_open`, `claude_ask`, `claude_session` and app-only `claude_ui_*` tools.
  - The React single-file MCP App (`ui/dist/app.html`) streams turns, tool timelines, diffs and permission approvals.
- gitlab: [./gitlab/EGM.md](./gitlab/EGM.md) - GitLab MR, comment, pipeline, job, label and user tools over REST v4 and GraphQL.
  - Tokens come from `GITLAB_MCP_TOKENS` (`host=token` pairs) and are masked in every reply.
  - Writes are guarded: `allowOthers`, a pinned head SHA for merges, and protected-target checks.
  - The React MR Dashboard MCP App has persisted state and local review worktrees under `${PLUGIN_DATA}`.
- sonarqube: [./sonarqube/EGM.md](./sonarqube/EGM.md) - Read-only SonarQube 9.x diagnostics: 8 GET-only Web API tools.
  - Prod and `STAGE_` credential pairs are never mixed.
  - Only `https:` URLs are accepted, and tokens are masked.
  - No UI and no persisted state.
- tailscale: [./tailscale/EGM.md](./tailscale/EGM.md) - Tailscale API v2 management: `tailscale_get` and `tailscale_write`.
  - Accepts `tskey-api-...`, `tskey-client-<clientId>-<secret>` (auto-extracting `clientId`), or `clientId:tskey-client-...` (OAuth token exchange with in-memory caching and 401 retry) in `TAILSCALE_API_KEY`.
  - Strips secret fields on reads, masks configured secrets across all outputs, blocks whole-tailnet deletion, and enforces `redirect: 'manual'`.
  - No UI and no persisted state.
- usage-monitor: [./usage-monitor/EGM.md](./usage-monitor/EGM.md) - Offline token usage, speed, TTFT, context, quota and Session Health monitor.
  - Its `LICENSE` and the root `README.md` give the license as GPL v3 only (`GPL-3.0-only`); its `plugin.json` declares `"license": "GPL-3.0"`.
  - The `.mjs` MCP server is backed by a backend that reads local SQLite and the Language Server, which it discovers over loopback.
  - Two single-file MCP Apps: the dashboard and the health card.
  - An `agy` CLI `statusLine` integration.
