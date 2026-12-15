# spider-antigravity-mods

Native plugins for [Google Antigravity](https://antigravity.google) by [anderson-spider](https://github.com/anderson-spider).

## Plugins

| Plugin | Version | Description |
| :--- | :--- | :--- |
| [`claude-agent`](./plugins/claude-agent) | `0.7.2` | Agent-driven Claude Code monitor and Antigravity bridge powered by `@agentclientprotocol/claude-agent-acp`, with streaming responses, grouped tool timelines, diffs, permission approvals, automatic async reply delivery, and scoped session archiving and persistence in the side pane. |
| [`gitlab`](./plugins/gitlab) | `0.9.0` | Work on GitLab merge requests, comments, draft notes, pipelines, jobs, and labels with an interactive MR Dashboard (adaptive live sync, multi-repo tracking, isolated worktree checkout, hierarchical diff file tree, granular Fix/Add-to-chat handoffs, bundled `gitlab-code-review` multi-axis review skill, Global sidebar & side pane) across `gitlab.com` and self-hosted GitLab instances. |
| [`sonarqube`](./plugins/sonarqube) | `0.1.2` | Read-only SonarQube 9.x diagnostics (quality gate, project and per-file coverage/measures, open issues, rule descriptions, security hotspots, branches, and pull requests) with native Antigravity credential variables and optional isolated `stage` environment support. |
| [`tailscale`](./plugins/tailscale) | `0.1.2` | Query and manage your tailnet through the Tailscale API v2 (devices, subnet routes, exit nodes, ACLs/grants in HuJSON, MagicDNS, auth keys, and webhooks) with API key or OAuth trust credential support. |
| [`session-lens`](./plugins/session-lens) | `3.0.1` | Local offline MCP App and CLI `statusLine` telemetry monitor for token usage, generation speed (`tok/s`), TTFT, context breakdown, per-step and historical tool call telemetry, quota pace, and Session Health diagnostics (full left sidebar `global`, focused right side pane `aux_pane`, and inline chat health card). |

## Prerequisites

- [Google Antigravity](https://antigravity.google) (`agy` CLI for one-command installation)
- Node.js **22.18+** (native TypeScript execution, zero runtime dependencies)

## Installing a plugin

Install any plugin directly at its immutable release tag with `agy`:

```bash
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/claude-agent-v0.7.2/plugins/claude-agent
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/gitlab-v0.9.0/plugins/gitlab
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/sonarqube-v0.1.2/plugins/sonarqube
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/tailscale-v0.1.2/plugins/tailscale
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/session-lens-v3.0.1/plugins/session-lens
```

Alternatively, install the latest `main` subdirectory or verify and unpack the lean GitHub Release `.zip` archive (which ships runtime-only files without `tests/` or screenshots, accompanied by `.sha256` checksums and GitHub build provenance attestations):

```bash
# Latest main branch
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/main/plugins/<plugin>

# Or install a SHA-256-verified lean release .zip (agy plugin install expects a directory, not a .zip path)
curl -fsSLO https://github.com/anderson-spider/spider-antigravity-mods/releases/download/<plugin>-v<X.Y.Z>/<plugin>-<X.Y.Z>.zip
curl -fsSLO https://github.com/anderson-spider/spider-antigravity-mods/releases/download/<plugin>-v<X.Y.Z>/<plugin>-<X.Y.Z>.zip.sha256
shasum -a 256 -c <plugin>-<X.Y.Z>.zip.sha256 && unzip -q <plugin>-<X.Y.Z>.zip -d /tmp/<plugin> && agy plugin install /tmp/<plugin>
```

Static catalog feeds (`marketplace.json` for `agy plugin validate` and `updates.json`) are published via GitHub Pages at `https://anderson-spider.github.io/spider-antigravity-mods/`.

Re-running `agy plugin install` updates an existing installation in place; `agy plugin uninstall <plugin>` removes it.

Plugins that declare MCP `variables` install disabled until you enable them and fill in their credentials in Antigravity (`/plugin` in the CLI or **Customizations > Installed** in Antigravity Desktop). See each plugin's README for configuration details.

## Development

To develop locally with live reloads, clone the repository and symlink the plugin into `~/.gemini/config/plugins/`:

```bash
git clone https://github.com/anderson-spider/spider-antigravity-mods.git
ln -s "$(pwd)/spider-antigravity-mods/plugins/<plugin>" ~/.gemini/config/plugins/<plugin>
```

Run checks (plugin tests, release script tests, typechecks, and version consistency) and strict manifest validation from the repository root:

```bash
pnpm install
pnpm check
agy plugin validate --strict plugins/<plugin>
```

## License

[MIT](./LICENSE), unless a plugin directory includes its own `LICENSE` file. In particular, [`plugins/session-lens`](./plugins/session-lens) is a modified adaptation of [`yuhuan-dev/antigravity-usage-monitor`](https://github.com/yuhuan-dev/antigravity-usage-monitor) licensed under [GNU GPL v3.0 only (`GPL-3.0-only`)](./plugins/session-lens/LICENSE), with Session Health cache-miss heuristics adapted from [`INK-Q/agy-fast`](https://github.com/INK-Q/agy-fast) (MIT).

In addition, [`plugins/gitlab`](./plugins/gitlab)'s MR Dashboard review-action and discussion-filtering UX is inspired by [**T3 Code**](https://github.com/pingdotgg/t3code) (`pingdotgg/t3code`, MIT), and its bundled `gitlab-code-review` multi-axis review workflow is inspired by Matt Pocock's [`code-review`](https://github.com/mattpocock/skills/blob/main/docs/engineering/code-review.md) skill (`mattpocock/skills`).
