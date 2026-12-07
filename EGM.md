# spider-antigravity-mods Blueprint

## System Overview

This pnpm monorepo holds native Google Antigravity plugins, one per `plugins/<name>/`, plus the tooling that checks, packages and publishes them. The user-facing project description, install commands and plugin version table live in [`README.md`](./README.md). Contributor rules live in [`AGENTS.md`](./AGENTS.md).

Each plugin is a separate deployable unit. Antigravity installs the plugin directory and starts one stdio MCP server from its `mcp_config.json` (`node ${PLUGIN_ROOT}/...`). No plugin imports code from another plugin or from `scripts/`.

At build and release time the flow is:

1. `.github/workflows/ci.yml` runs on pull requests and on pushes to `main`, with `contents: read` permissions only. It runs `pnpm check`, then packages every plugin, verifies each `.sha256` with `sha256sum -c`, and builds a throwaway catalog and site in `/tmp`. It publishes nothing.
2. `.github/workflows/egm.yml` runs on pull requests and on pushes to `main`, with `contents: read` permissions only. It runs `node scripts/check-egm.mjs` without `pnpm install` and publishes nothing.
3. `.github/workflows/release.yml` has two triggers:
   - A tag push matching `*-v[0-9]*`. Any plugin directory can be released without a workflow edit; the `release` job rejects a tag whose plugin or version does not match.
   - A `workflow_dispatch` with the inputs `plugin` and `rebuild_pages_only`.
4. The `release` job checks that a pushed tag matches `<plugin>-v<semver>` and that its version equals `plugins/<plugin>/plugin.json` `version`. It then runs `pnpm check:versions` and the plugin's `test` and `typecheck`. If the plugin defines `build:ui`, it runs `pnpm --filter <name> build:ui`. Next it runs `scripts/package-plugin.mjs`, attests build provenance, and creates or updates the GitHub Release with the zip and its `.sha256`. This job is skipped when `rebuild_pages_only` is true.
5. The `build-pages` job runs after `release` succeeds or is skipped. It checks out the default branch on a tag push (otherwise the triggering ref) and runs `scripts/release-workflow.mjs collect-releases` to list the newest published release of every plugin. It then rebuilds `marketplace.json`, `updates.json` and the static site with `scripts/build-catalog.mjs --input` and `scripts/build-site.mjs`, using the `site/` assets. The `deploy-pages` job then publishes them to GitHub Pages and runs `scripts/release-workflow.mjs verify-pages`, which fails the job when the site does not serve the `marketplace.json` that was just built (GitHub Pages can report a successful deployment and keep serving the previous one).

`release.yml` has no inline Node code. Its only shell logic is the publish step's `gh release` branch: it uploads to and edits an existing Release, or creates one with `--target "$GITHUB_SHA"` on a dispatch and `--verify-tag` on a tag push. Its other steps call `scripts/release-workflow.mjs`, which takes tag parsing, semver comparison, `.sha256` parsing and CHANGELOG splitting from `scripts/release-utils.mjs`; `scripts/build-catalog.mjs` shares the last three. The GitHub Release body is the raw Markdown section of exactly the released version. The `updates.json` `releaseNotes` are that section as plain text, at most 1000 chars, from `scripts/build-catalog.mjs:extractReleaseNotes`; unlike the Release body, it falls back to the top CHANGELOG section when no heading matches the version.

The root `package.json` has dev dependencies only (`typescript`, `@types/node`). It sets `engines.node` to `>=22.18.0`, the first version that runs plugin TypeScript natively through type stripping. `.nvmrc` pins Node `24` for development.

## Subdirectories & System Boundaries

- plugins: [./plugins/EGM.md](./plugins/EGM.md) - The five Antigravity plugins:
  - `claude-agent`: Claude Code ACP bridge with a React MCP App.
  - `gitlab`: GitLab MR, pipeline and label tools with the MR Dashboard MCP App.
  - `sonarqube`: read-only SonarQube 9.x diagnostics.
  - `tailscale`: Tailscale API v2 read and write tools with API key and OAuth trust credential support.
  - `session-lens`: offline usage, speed, tool telemetry and Session Health monitor with two MCP Apps and a CLI `statusLine`.

  Each plugin has its own `plugin.json` version, `CHANGELOG.md`, tests and typecheck.
- scripts: [./scripts/EGM.md](./scripts/EGM.md) - Release, catalog and site tooling in Node ESM:
  - `check-versions.mjs` checks version consistency.
  - `package-plugin.mjs` builds deterministic release zips and their `.sha256`.
  - `build-catalog.mjs` writes `marketplace.json` and `updates.json`.
  - `build-site.mjs` renders the static catalog `index.html`.
  - `check-egm.mjs` validates the `EGM.md` contracts (titles, fences, relative links, `[file:symbol]` citations).
  - `release-workflow.mjs` runs the `release.yml` steps (`resolve-target`, `package-outputs`, `release-notes`, `collect-releases`, `catalog-hash`, `verify-pages`).
  - `release-utils.mjs` holds the tag, semver, `.sha256` and CHANGELOG helpers shared by `release-workflow.mjs` and `build-catalog.mjs`.

  Tests live in `scripts/tests/`.
- site: [./site/EGM.md](./site/EGM.md) - Static browser assets for the GitHub Pages catalog: `app.js` (theme toggle, copy buttons, tabs and screenshot lightbox), `styles.css` and `favicon.svg`. `scripts/build-site.mjs` copies them into the output folder.
- `.agents/skills/release-plugin`: [./.agents/skills/release-plugin/SKILL.md](./.agents/skills/release-plugin/SKILL.md) - Agent skill describing the plugin release procedure.

## Global Invariants

- Plugins have no runtime npm `dependencies`. Each runs on Node built-ins with native TypeScript (`.ts`) or plain ESM (`.mjs`). Build tools such as Vite, React and `@modelcontextprotocol/ext-apps` stay in `devDependencies` and only produce committed `dist/` HTML [plugins/*/package.json:devDependencies].
- `mcp_config.json` launches with the portable `node` command and `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` placeholders, never user home paths [plugins/*/mcp_config.json:mcpServers].
- Every MCP server speaks JSON-RPC 2.0 over stdio. stdout carries only JSON-RPC frames, and logs go to stderr. `initialize` echoes the client's requested `protocolVersion` string and falls back to `PROTOCOL` (`2025-06-18`) [plugins/claude-agent/server/mcp.ts:PROTOCOL] [plugins/gitlab/server/mcp.ts:PROTOCOL] [plugins/sonarqube/server/mcp.ts:PROTOCOL] [plugins/tailscale/server/mcp.ts:PROTOCOL] [plugins/session-lens/mcp/server.mjs:PROTOCOL].
- A plugin's `plugin.json` `name` must equal its directory name. Its `version` must be semver and agree with:
  - its top `CHANGELOG.md` heading;
  - its row in the root `README.md` table;
  - any hardcoded version literals in the scanned source files.

  `check-versions` enforces this agreement but cannot detect a missing bump. The rule that every shipped change raises the version comes from `AGENTS.md` and is checked in review [scripts/check-versions.mjs:checkVersions].
- Credentials are captured from the environment, scrubbed before child processes are spawned, and masked in tool output:
  - gitlab: [plugins/gitlab/server/node.ts:SCRUBBED_CHILD_ENV]
  - claude-agent: [plugins/claude-agent/server/redact.ts:buildAcpEnv]
  - sonarqube: [plugins/sonarqube/server/run.ts:maskToken]
  - tailscale: [plugins/tailscale/server/access.ts:maskSecrets]
- Code, tests and docs use placeholder hosts and tokens only (`gitlab.example.com`, `glpat-...`), per `AGENTS.md`.
- Release zips are deterministic (fixed mtime, sorted entries). They exclude tests, dev-only manifests, screenshots and the repository-only `EGM.md` contracts [scripts/package-plugin.mjs:packagePlugin] [scripts/package-plugin.mjs:shouldExcludePluginPath].

## Global Side Effects

- Per-plugin persisted state:
  - claude-agent: `${PLUGIN_DATA}/claude-agent-state.json`.
  - gitlab: `${PLUGIN_DATA}/dashboard-state.json` and `${PLUGIN_DATA}/worktrees/`.
  - session-lens: caches, `settings.json` and `cli-status-snapshot.json` under its resolved `DATA_DIR`. `DATA_DIR` usually resolves to the Antigravity `sidecar_data/session-lens/` folder, because `SESSION_LENS_PLUGIN_DATA` / `USAGE_MONITOR_PLUGIN_DATA` (`${PLUGIN_DATA}`) is checked only after that folder; on first run, `settings.json` is copied from legacy `sidecar_data/usage-monitor/` without deleting the old folder [plugins/session-lens/backend/config.mjs:DATA_DIR].
  - sonarqube persists nothing.
  - tailscale persists nothing.
- Outbound network:
  - gitlab: GitLab REST v4 and GraphQL over HTTPS, including writes.
  - sonarqube: SonarQube Web API, HTTPS GET only.
  - tailscale: Tailscale API v2 (`https://api.tailscale.com/api/v2`), including OAuth token exchange and confirmed writes.
  - claude-agent: may fetch `@agentclientprotocol/claude-agent-acp` through an `npx` fallback.
  - session-lens: the local Antigravity Language Server. Discovery is loopback-only, but an `ANTIGRAVITY_LS_ADDRESS` override is not checked.
- Child processes:
  - claude-agent: the ACP agent binary.
  - gitlab: `git` and `ssh -G`.
  - session-lens: `ps`, `ss`, `lsof` or PowerShell for Language Server discovery.
- session-lens may rewrite the `agy` CLI `settings.json` to install or remove its managed `statusLine` command.
- Only `release.yml` publishes: GitHub Releases, build provenance attestations and the GitHub Pages deployment.

## System Verification

- Run: `pnpm check`. It runs `pnpm test` (every plugin plus `test:scripts`), `pnpm typecheck` and `pnpm check:versions`.
- Per plugin: `pnpm --filter <name> test`, `pnpm --filter <name> typecheck`, `pnpm --filter <name> build:ui` when defined, and `agy plugin validate --strict plugins/<name>`.
- Other root scripts:
  - `pnpm build:site` runs `node scripts/build-site.mjs --local --out-dir _site`, a local preview of the catalog site.
  - `pnpm validate` runs `pnpm -r --if-present validate`.
  - `pnpm check:egm` runs `node scripts/check-egm.mjs`, which validates every `EGM.md` contract. It is not part of `pnpm check`; CI runs it through `egm.yml`.
- Packaging dry run: `node scripts/package-plugin.mjs <name> --out-dir /tmp/pkg-check --json`, then `node scripts/build-catalog.mjs --artifacts-dir /tmp/pkg-check --out-dir /tmp/catalog-check`.
