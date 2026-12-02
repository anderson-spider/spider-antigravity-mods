# AGENTS.md

Monorepo of Google Antigravity plugins; one plugin per `plugins/<name>/`.

## Commands

- Setup: Node from `.nvmrc` (Node 22.18+ required for native TypeScript execution), `pnpm install`.
- Root checks: `pnpm check` (`test` + `test:scripts` + `typecheck` + `check:versions`); single plugin: `pnpm --filter <name> test` / `pnpm --filter <name> typecheck`; version consistency: `pnpm check:versions`.
- Release packaging & catalog: `node scripts/package-plugin.mjs <name> --out-dir /tmp/pkg-check --json` and `node scripts/build-catalog.mjs --artifacts-dir /tmp/pkg-check --out-dir /tmp/catalog-check`. Release tags `<name>-v<X.Y.Z>` trigger `.github/workflows/release.yml`.
- Manifest validation (when `agy` CLI is installed): `agy plugin validate --strict plugins/<name>`.
- Single Node test: `node --test --test-name-pattern=<regex> <file>` from the plugin folder.
- Architecture contracts: each code directory has an `EGM.md` (Interface / Invariants / Side Effects, with `[file:symbol]` citations); start from the root `EGM.md`. `pnpm check:egm` (also run by `.github/workflows/egm.yml`) checks titles, fences, relative links, and that every cited file and symbol exists. Update the matching `EGM.md` when a change alters a documented interface, invariant, or side effect. `EGM.md` files are excluded from release zips.

## Code rules

- Plugins should have zero runtime npm dependencies whenever possible (Node built-ins + native TypeScript type-stripping).
- Use `${PLUGIN_ROOT}` and portable commands (`node`) in `mcp_config.json`; never hardcode user home paths or machine-specific binary paths.
- Keep `SKILL.md` generic and language-neutral so any user can install the plugin without inheriting personal workflow rules.
- Credentials: never commit secrets, internal host names, or work data. Scrub credential environment variables before spawning child processes (`git`, `ssh`, etc.) and mask secrets in tool outputs.
- Placeholders only (`gitlab.example.com`, `group/project`, `glpat-...`) in code, tests, and documentation.

## Done for a plugin change

1. `pnpm test`, `pnpm typecheck`, `pnpm check:versions`, and `agy plugin validate --strict plugins/<name>` pass (rebuild `ui/dist/` or `mcp/dist/` via `pnpm --filter <name> build:ui` when `build:ui` is defined).
2. Any shipped change raises `version` in `plugins/<name>/plugin.json` (semver) and adds a `plugins/<name>/CHANGELOG.md` entry (`## X.Y.Z` or `## [X.Y.Z]`).
3. The root `README.md` table matches `plugins/<name>/plugin.json` `version`, and the plugin's `README.md` matches the current behavior.

## Conventions

- English for code, comments, docs, commits, and PR titles; Conventional Commits for commits and PR titles.
