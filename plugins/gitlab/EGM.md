# gitlab

## Overview

Google Antigravity plugin for GitLab merge requests, pipelines, jobs, job logs, comments, draft notes, and labels, on GitLab SaaS or self-hosted instances. It also ships an interactive MR Dashboard MCP App. The plugin has two code parts: a stdio MCP server (`server/`) and a React MCP App (`ui/`). The server serves the bundled UI as an MCP resource.

- `plugin.json` is the Antigravity plugin manifest: `$schema`, `name: "gitlab"`, `displayName`, `version` (semver), `description`, `logo`, `author`, `homepage`, `repository`, `license`, `keywords`, and `suggestedPrompts`. Its `version` is also read at runtime as the MCP `serverInfo.version` (`server/mcp.ts`) and at build time as the UI's `__PLUGIN_VERSION__` (`ui/vite.config.ts`). Any shipped change raises it and adds a `CHANGELOG.md` entry.
- `mcp_config.json` declares one MCP server named `gitlab`. It runs `node ${PLUGIN_ROOT}/server/main.ts --data-dir=${PLUGIN_DATA}` and passes `GITLAB_MCP_TOKENS` from a user variable. That variable holds comma- or space-separated `host=token` pairs, for example `gitlab.example.com=glpat-...`. The tokens need the `api` scope, or `read_api` for read-only use.
- `package.json` has no runtime dependencies. It defines the scripts `test` (`node --test 'tests/*.test.ts'`), `typecheck` (`tsc && tsc -p ui/tsconfig.json`), and `build:ui`. The React, Vite, and `@modelcontextprotocol/ext-apps` packages are dev dependencies, used only to build (and bundled into) `ui/dist/app.html`.
- `tsconfig.json` type-checks the server and tests (`include: ["server", "tests"]`, `noEmit`, `erasableSyntaxOnly`); `ui/tsconfig.json` covers the UI.
- `README.md` is the user-facing documentation, and `CHANGELOG.md` holds one entry per released version.
- `tests/` holds the Node test suite for both parts. It is not a contract directory. `assets/` holds the logo and screenshots.

Verification: `pnpm --filter gitlab test`, `pnpm --filter gitlab typecheck`, `pnpm --filter gitlab build:ui` (when `ui/src` changes), and `agy plugin validate --strict plugins/gitlab` when the `agy` CLI is installed.

## Subdirectories & Boundaries

- server: [./server/EGM.md](./server/EGM.md) - Stdio JSON-RPC MCP server built on Node built-ins.
  - It exposes 6 model-facing core tools: `gitlab_mr`, `gitlab_mr_comment`, `gitlab_pipeline`, `gitlab_job_log`, `gitlab_label`, `gitlab_user`.
  - It also exposes `gitlab_mr_dashboard` and 6 app-only `gitlab_ui_*` tools, plus the `ui://gitlab/mr-dashboard.html` resource.
  - It resolves the host, project, and token from the git remote and `GITLAB_MCP_TOKENS`, and masks tokens in every reply.
  - It enforces write guards: `allowOthers`, a pinned head SHA for merges, and protected-target checks.
  - It persists dashboard state in `${PLUGIN_DATA}/dashboard-state.json` and manages local review worktrees.
- ui: [./ui/EGM.md](./ui/EGM.md) - Vite build of the MR Dashboard MCP App into the single file `ui/dist/app.html`.
  - `ui/src` is the React app. It talks to the server only through the `ServerBridge` MCP tool calls, at most 4 in flight.
  - It hands work off to the agent chat through `sendMessage` and `updateModelContext`.
- skills/gitlab: [./skills/gitlab/SKILL.md](./skills/gitlab/SKILL.md) - Agent skill that tells the model when and how to use the `gitlab_gitlab` MCP tools.
  - It covers how to target a host, project, and MR.
  - It requires explicit user consent before merge, close, rebase, approve, or cancel, and before any write on someone else's MR.
