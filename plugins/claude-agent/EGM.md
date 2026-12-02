# Claude Agent Plugin

## Overview

`claude-agent` is a Google Antigravity plugin. It lets the Antigravity agent consult or hand work to Claude Code through the Agent Client Protocol (ACP), using `@agentclientprotocol/claude-agent-acp`. It streams the session into an interactive MCP App in the side pane.

Files at this level:

- `plugin.json` is the Antigravity plugin manifest: name `claude-agent`, display name "Claude Agent", semver `version`, logo `assets/logo.svg`, keywords, and suggested prompts. Release tooling reads `version`, and the UI build bakes it in as `__PLUGIN_VERSION__`. `server/version.ts` reports it as the MCP `serverInfo.version`.
- `mcp_config.json` registers one stdio MCP server, `claude-agent`. It is launched as `node ${PLUGIN_ROOT}/server/main.ts --data-dir=${PLUGIN_DATA}`, using portable `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` placeholders. There is no server build step: Node runs the TypeScript directly through native type-stripping.
- `package.json` defines the scripts `test` (`node --test 'tests/*.test.ts'`), `typecheck` (`tsc && tsc -p ui/tsconfig.json`), and `build:ui`. All npm packages are dev dependencies, used for the UI bundle and type checking; the server has no runtime npm dependencies.
- `tsconfig.json` is the server and tests typecheck config (`include: ["server", "tests"]`, `noEmit`), used by the plain `tsc` in `typecheck`.
- `README.md` is the user-facing plugin documentation. `CHANGELOG.md` holds one entry per released `version`.
- `tests/` holds the Node test suites and a fake ACP agent. `assets/` holds the logo and screenshots.

## Subdirectories & Boundaries

- server: [./server/EGM.md](./server/EGM.md). The zero-dependency MCP stdio server.
  - Spawns and supervises the ACP agent child process.
  - Manages sessions, turns, permission requests, and the long-poll event buffer, plus reply-to-chat ownership.
  - Persists state to `<PLUGIN_DATA>/claude-agent-state.json`. When `--data-dir` is missing, empty, or an unexpanded `${...}` placeholder, state lives in memory only.
  - Exposes the model tools `claude_open`, `claude_ask`, `claude_session`, the six app-only `claude_ui_*` tools, and the `ui://claude-agent/app.html` resource.
- ui: [./ui/EGM.md](./ui/EGM.md). The React 19 MCP App, which Vite bundles into the single file `ui/dist/app.html` that the server serves.
  - It talks to the server only through the app-only `claude_ui_*` tools.
  - It talks to the host through `ui/message`, model-context updates, link opening, and `com.google.antigravity/toggle-aux-pane`.
- skills/claude-agent: [./skills/claude-agent/SKILL.md](./skills/claude-agent/SKILL.md). Agent-facing guidance on when to use `claude_ask` (short synchronous questions), `claude_open` (asynchronous turn with no timeout and automatic reply-to-chat), and `claude_session` (`list`, `get`, `wait`, `cancel`).
