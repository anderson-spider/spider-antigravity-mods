# spider-antigravity-mods

Native plugins for [Google Antigravity](https://antigravity.google) by [anderson-spider](https://github.com/anderson-spider).

## Plugins

| Plugin | Version | Description |
| :--- | :--- | :--- |
| [`batch-tools`](./plugins/batch-tools) | `0.1.3` | Hardened, zero-dependency batch code search (`ripgrep` with pure-Node fallback), multi-file symbol outlines and line slices, and atomic multi-file edits with strict workspace confinement and inline byte budgeting. |
| [`claude-agent`](./plugins/claude-agent) | `0.6.1` | Agent-driven Claude Code monitor and Antigravity bridge powered by `@agentclientprotocol/claude-agent-acp`, with streaming responses, grouped tool timelines, diffs, permission approvals, automatic async reply delivery, and scoped session archiving and persistence across sidebar and side pane. |
| [`gitlab`](./plugins/gitlab) | `0.6.1` | Work on GitLab merge requests, comments, draft notes, pipelines, jobs, and labels with an interactive MR Dashboard (adaptive live sync, multi-repo tracking, isolated worktree checkout, hierarchical diff file tree, Global sidebar & side pane) across `gitlab.com` and self-hosted GitLab instances. |
| [`ios-device-hub`](./plugins/ios-device-hub) | `0.1.0` | Manage Apple iOS Simulators on macOS via `xcrun simctl` with safe UDID/name resolution, lifecycle guards (list, start, stop, create, delete), discovery, screenshots, and an interactive MCP App hub. |
| [`usage-monitor`](./plugins/usage-monitor) | `2.0.2` | Local offline MCP App and CLI `statusLine` monitor for token usage, generation speed (`tok/s`), TTFT, context breakdown, quota pace, and Session Health diagnostics (left sidebar `global`, right side pane `aux_pane`, and inline chat health card). |

## Prerequisites

- [Google Antigravity](https://antigravity.google) (`agy` CLI for one-command installation)
- Node.js **22.18+** (native TypeScript execution, zero runtime dependencies)

## Installing a plugin

Install any plugin directly at its immutable release tag with `agy`:

```bash
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/batch-tools-v0.1.3/plugins/batch-tools
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/claude-agent-v0.6.1/plugins/claude-agent
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/gitlab-v0.6.1/plugins/gitlab
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/ios-device-hub-v0.1.0/plugins/ios-device-hub
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/usage-monitor-v2.0.2/plugins/usage-monitor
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

[MIT](./LICENSE), unless a plugin directory includes its own `LICENSE` file (for example, [`plugins/usage-monitor/LICENSE`](./plugins/usage-monitor/LICENSE) is licensed under GNU GPL v3.0).
