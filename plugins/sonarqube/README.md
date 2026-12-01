# SonarQube Plugin for Antigravity

Diagnose SonarQube 9.x analyses through its read-only Web API: quality gate status and conditions, project and per-file coverage and measures, open issues, rule descriptions, security hotspots, and analyzed branches/pull requests.

## Features

- **Zero runtime dependencies:** native Node.js TypeScript MCP server (`server/main.ts`, Node 22.18+).
- **Strictly read-only:** all 8 tools perform `GET` requests to fixed SonarQube Web API endpoints; nothing on the SonarQube server can be modified.
- **Automatic project detection:** when `projectKey` is omitted (for example `my-org:my-app`), walks up from `cwd` (or MCP workspace roots) to the `.git` root to read `sonar.projectKey` from the nearest `sonar-project.properties`.
- **Environment isolation (`prod` & `stage`):** supports `"prod"` (default) via Antigravity plugin variables (`SONARQUBE_URL` and `SONARQUBE_TOKEN`) and optional `"stage"` via OS environment variables (`STAGE_SONARQUBE_*` / `STAGE_SONAR_*`), with zero cross-source or cross-environment fallback.

## Setup

### 1. Install the plugin

Install directly with the Antigravity CLI:

```bash
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/main/plugins/sonarqube
```

Re-run the same command to update an existing installation in place, or run `agy plugin uninstall sonarqube` to remove it.

### 2. Enable and configure credentials

Because `mcp_config.json` declares `SONARQUBE_URL` and `SONARQUBE_TOKEN` as plugin variables, Antigravity installs `sonarqube` disabled until you enter your credentials:

1. Open `/plugin` in the CLI or **Customizations > Installed** in Antigravity Desktop.
2. Enable **SonarQube** and fill in:
   - `SONARQUBE_URL`: HTTPS base URL of your SonarQube server (for example `https://sonarqube.example.com` or `https://sonarqube.example.com/sonar`).
   - `SONARQUBE_TOKEN`: User token (for example `squ_...`) generated in SonarQube (**My Account > Security**) with **Browse** permission on your projects.

#### Environment variable resolution & optional `stage` environment

Each environment resolves from the first complete pair, without mixing URL and token across sources or falling back between `prod` and `stage`:

- **`prod` (default):**
  1. `SONARQUBE_URL` + `SONARQUBE_TOKEN` (from Antigravity plugin variables or environment)
  2. `SONAR_URL` + `SONAR_TOKEN` (from environment)
- **`stage` (`environment: "stage"`):**
  1. `STAGE_SONARQUBE_URL` + `STAGE_SONARQUBE_TOKEN` (from environment)
  2. `STAGE_SONAR_URL` + `STAGE_SONAR_TOKEN` (from environment)

Only `https://` URLs without embedded credentials, query strings, or fragments are accepted (context paths such as `/sonar` are preserved).

## Tools (`sonarqube_sonarqube` MCP server)

- `sonarqube_quality_gate`: quality gate status (`OK`/`ERROR`) and every condition (actual value vs threshold)
- `sonarqube_measures`: up to 20 project metrics (new-code period values take precedence; missing metrics appear in `noValue`)
- `sonarqube_file_measures`: per-file metrics, paged, filterable by `q` and sortable by `sortMetric`
- `sonarqube_issues`: paged issues (`OPEN`, `CONFIRMED`, `REOPENED` by default), filterable by `statuses`, `severities`, and `type`
- `sonarqube_issue`: single open issue by `issueKey` (or `null` when resolved, closed, or absent)
- `sonarqube_rule`: rule metadata and plain-text description with compliant/noncompliant guidance
- `sonarqube_hotspots`: paged security hotspots (`TO_REVIEW` by default, or `REVIEWED`)
- `sonarqube_branches`: analyzed branches and pull requests with quality gate status

All 8 tools accept an optional `environment?: "prod" | "stage"` (default `"prod"`). Every tool except `sonarqube_rule` also accepts an optional `projectKey` and `cwd` (absolute repository path).

## Security Invariants

- Read-only, no generic API tool: every request is a `GET` to one of 8 fixed endpoints.
- Credentials are captured at startup and scrubbed from `process.env` immediately.
- Token travels only in `Authorization: Basic <base64(token:)>`, is permanently stripped on cross-origin redirects (and never re-attached on redirect bounce-back), and both raw and base64 forms are masked as `[token]` in every output.
- No cross-source URL/token mixing and no `prod`/`stage` fallback.

## Development & Validation

For local development with live reloads, clone `spider-antigravity-mods` and symlink `plugins/sonarqube` into Antigravity's global plugins directory:

```bash
git clone https://github.com/anderson-spider/spider-antigravity-mods.git
ln -s "$(pwd)/spider-antigravity-mods/plugins/sonarqube" ~/.gemini/config/plugins/sonarqube
```

Run tests, typechecks, and strict manifest validation from `plugins/sonarqube`:

```bash
node --test 'tests/*.test.ts'
pnpm typecheck
agy plugin validate --strict .
```
