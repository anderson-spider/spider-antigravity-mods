# SonarQube Plugin (`plugins/sonarqube`)

## Overview

This is a Google Antigravity plugin. It shows SonarQube 9.x analyses (quality gate, measures, per-file coverage,
issues, rules, security hotspots, branches, and pull requests) by reading the SonarQube Web API, and it never
modifies anything there. The folder holds no code of its own, only the package manifests and its child components.

- **`plugin.json`** is the Antigravity plugin manifest: `$schema`, `name: "sonarqube"`, `displayName`, `version`,
  `description`, `logo: "assets/logo.svg"`, `author`, `homepage`, `repository`, `license`, `keywords`, and
  `suggestedPrompts`.
  - Its `version` is the release source of truth. `scripts/check-versions.mjs` requires it to be strict semver and to
    match the top `CHANGELOG.md` heading and the `sonarqube` row of the root `README.md` table. The same script
    requires `name` to equal the folder name and fails on a hard-coded `SERVER_VERSION` or `serverInfo` version
    literal in `server/mcp.ts` that differs from `version`.
  - `server/mcp.ts` reads this file at startup to report `serverInfo.version`.
- **`mcp_config.json`** registers a single MCP server, `sonarqube`, which runs `node ${PLUGIN_ROOT}/server/main.ts`.
  - It passes only `SONARQUBE_URL` and `SONARQUBE_TOKEN` as `${VAR}` placeholders, declared as user `variables`. An
    example base URL is `https://sonarqube.example.com`.
  - The server also reads `SONAR_*` and `STAGE_*` variables if they reach its process environment (see
    `./server/EGM.md`).
  - `scripts/build-site.mjs` lists the variable names declared here in the site's setup note.
- **`package.json`** (dev-only and private) defines `test`, which runs `node --test 'tests/*.test.ts'`, and
  `typecheck`, which runs `tsc`. It declares no `dependencies` or `devDependencies`; `tsc` and `@types/node` come
  from the root `package.json`.
  - **`tsconfig.json`** type-checks both `server` and `tests` with `noEmit` and `erasableSyntaxOnly`. Node runs the
    `.ts` sources directly, so there is no build step.
- **Release packaging.** `scripts/package-plugin.mjs` builds the release zip from this folder and leaves out the
  paths `scripts/package-plugin.mjs:shouldExcludePluginPath` filters out (tests, `node_modules`, `.git`, `.data`,
  `package.json`, `tsconfig.json`, `.DS_Store`, `EGM.md`, screenshots, `*.test.*`, `*.tsbuildinfo`). This plugin's
  `README.md` ships in that zip as user-facing documentation.

## Subdirectories & Boundaries

- `server`: [`./server/EGM.md`](./server/EGM.md). A stdio MCP server with no runtime dependencies. It exposes eight
  read-only tools (`sonarqube_quality_gate`, `sonarqube_measures`, `sonarqube_file_measures`, `sonarqube_issues`,
  `sonarqube_issue`, `sonarqube_rule`, `sonarqube_hotspots`, `sonarqube_branches`) over GET-only HTTP. It takes a
  credential snapshot at startup, masks the token in every reply, and finds the project key through
  `sonar-project.properties`.
- `skills/sonarqube`: [`./skills/sonarqube/SKILL.md`](./skills/sonarqube/SKILL.md). The agent skill that tells the
  model when to use the `sonarqube_sonarqube` MCP server and how to combine its tools.
- `tests` (excluded from contracts) holds the Node test runner suites for `server/`. Run them with
  `pnpm --filter sonarqube test`.
- `assets` (excluded from contracts) holds the plugin logo that `plugin.json` references.
