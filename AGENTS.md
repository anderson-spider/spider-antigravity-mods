# AGENTS.md

Google Antigravity plugin monorepo: independent stdio MCP plugins in `plugins/<name>/`, release/catalog scripts in `scripts/`, and GitHub Pages catalog assets in `site/`. Requires Node 22.18+ (`.nvmrc` pins 24) and `pnpm`.

## Rules

- **Zero runtime deps**: plugins run on Node built-ins + native TypeScript type-stripping (`.ts`) or plain ESM (`.mjs`); build tooling stays in `devDependencies` producing committed `dist/` HTML.
- **Portable launch**: use `node` and `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` in `mcp_config.json`; keep user home paths and machine-specific binaries out of configs.
- **Generic skills**: keep plugin `SKILL.md` files language-neutral and free of personal workflow rules.
- **Secrets**: keep internal hosts, tokens, and work data out of the repo; use placeholders only (`gitlab.example.com`, `group/project`, `glpat-...`). Capture credentials at startup, scrub child-process env, and mask secrets in tool outputs.
- **Conventions**: English for code, comments, docs, commits, and PR titles; Conventional Commits.

## Verification & Ship Gate

- Repo checks: `pnpm check` (`test` + `test:scripts` + `typecheck` + `check:versions`).
- Single plugin: `pnpm --filter <name> test`, `pnpm --filter <name> typecheck`, `pnpm --filter <name> build:ui` (when defined), and `agy plugin validate --strict plugins/<name>`. Single test file: `node --test --test-name-pattern=<regex> <file>` from the plugin folder.
- Any shipped plugin change: bump semver `version` in `plugins/<name>/plugin.json`, add a matching top `## X.Y.Z` entry in `plugins/<name>/CHANGELOG.md`, update the root `README.md` table, and keep the plugin's `README.md` current.

## Pointers

- Plugin invariants (`claude-agent`, `gitlab`, `session-lens`): [`docs/invariants.md`](docs/invariants.md) — read before changing security guards, persistence, caching, or protocol behavior in those plugins.
- End-to-end release workflow: [`.agents/skills/release-plugin/SKILL.md`](.agents/skills/release-plugin/SKILL.md) — PR, squash-merge, `main` sync, tag (`<name>-v<X.Y.Z>` -> `.github/workflows/release.yml` + Pages `verify-pages`), and local reinstall.
