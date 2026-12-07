---
name: claude-agent
description: Claude Code bridge and interactive side pane. Use when asked to consult Claude for a second opinion, delegate coding/review/architecture work, or open Claude Agent.
---

# Claude Agent

Server: `claude-agent_claude-agent` (direct or via `call_mcp_tool`).

## Tools

- `claude_open`: Open/focus the **Claude Agent** side pane; with `prompt`, starts an async turn with no timeout, live permission approvals, and automatic chat reply delivery (`replyToChat: true` default). Pass `{}` to open the UI only.
- `claude_ask`: Synchronous `auto`-mode turn (auto-declines permission prompts; subject to timeout).
- `claude_session`: `list`, `get` (status, latest reply, touched files), `wait` (up to 60s without cancelling), or `cancel`.

## Routing & workflow

- **Long or multi-file work** (reviews, audits, architecture deep-dives, refactors, edits, or anything over ~1 min): call `claude_open` with `prompt`, tell the user the `sessionId`, and **end your turn** so the open side pane delivers Claude's reply automatically.
- **Quick questions** (< 1 min, read-only): call `claude_ask`.
- **Fallback / status checks**: call `claude_session` (`wait` or `get`) only if the side pane was closed, in a headless session, or when the user asks for progress.
- **Permissions**: keep the default `mode` (`auto`); pass `mode: "bypassPermissions"` only when the user explicitly asks for bypass mode.
