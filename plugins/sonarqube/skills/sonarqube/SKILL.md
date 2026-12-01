---
name: sonarqube
description: Diagnose SonarQube 9.x analyses (quality gate, coverage/new coverage, per-file measures, bugs, vulnerabilities, code smells, rules, security hotspots, branches, and pull requests) through this plugin's read-only SonarQube MCP server (`sonarqube_sonarqube`). Use automatically whenever the user pastes a SonarQube URL or mentions Sonar, SonarQube, quality gate, quality gate failed, new coverage, uncovered lines, code smells, security hotspots, or asks to check Sonar.
---

# SonarQube

Use this plugin's MCP server (`sonarqube_sonarqube`) to diagnose SonarQube analyses. All tools are strictly read-only — nothing is modified on the SonarQube server.

## Tools (`sonarqube_sonarqube` MCP server)

Tools may be exposed directly or lazy-loaded via `call_mcp_tool` with `ServerName: "sonarqube_sonarqube"`:

- `sonarqube_quality_gate`: quality gate status (`OK`/`ERROR`) and every condition (actual value vs error threshold).
- `sonarqube_measures`: up to 20 project metrics (`new_coverage`, `new_branch_coverage`, `new_bugs`, `coverage`, etc.); new-code period values take precedence and missing metrics appear in `noValue`.
- `sonarqube_file_measures`: per-file metrics, paged (`page`, `pageSize` up to 100); filter with `q` and sort with `sortMetric` + `descending: true`.
- `sonarqube_issues`: paged issues (open by default: `OPEN`, `CONFIRMED`, `REOPENED`), filterable by `statuses`, `severities` (`BLOCKER`, `CRITICAL`, `MAJOR`, `MINOR`, `INFO`), and `type` (`BUG`, `VULNERABILITY`, `CODE_SMELL`).
- `sonarqube_issue`: read one open issue by `issueKey` (returns `null` when resolved, closed, or absent). Pass `branch` or `pullRequest` (plus `projectKey` or `cwd`) for scoped issues.
- `sonarqube_rule`: read a rule's name, type, severity, tags, and plain-text description with compliant/noncompliant examples (e.g. `kotlin:S3776`).
- `sonarqube_hotspots`: paged security hotspots (`TO_REVIEW` by default, or `REVIEWED`). Security hotspots are NOT returned by `sonarqube_issues`.
- `sonarqube_branches`: analyzed branches and pull requests with their quality gate statuses (main branch first, then newest, up to 30 each). Pass `branch` to find the `pullRequest` key for a source branch.

## Scoping & project detection

- All 8 tools (including `sonarqube_rule`) accept an optional `environment` parameter: `"prod"` (default) or `"stage"`.
  - Pass `environment: "stage"` whenever the user pastes a stage SonarQube URL or asks about `stage`, `staging`, or `homolog`. Omit it (or pass `"prod"`) otherwise.
  - `prod` and `stage` are strictly isolated and never fall back to one another. Never pass a URL or token in tool arguments.
- Every tool except `sonarqube_rule` takes `projectKey`. If omitted, the server searches for `sonar.projectKey` in `sonar-project.properties` from the working directory up to the git root.
- Inside a local clone in Antigravity, pass `cwd` (the repository's absolute path) whenever `projectKey` is omitted so `sonar-project.properties` detection works reliably even without workspace roots.
- Scoped tools take either `branch` or `pullRequest` (never both). Omit both to read the main branch.
- When the user gives a SonarQube URL (e.g. `.../dashboard?id=<projectKey>&pullRequest=<pr>` or `...&branch=<branch>`), extract `projectKey` and `branch`/`pullRequest` directly from the URL query parameters (and pass `environment: "stage"` if the URL is for stage).
- If a call is refused (missing URL/token or HTTP 401/403), show the error verbatim to the user and do not guess or work around it.

## Diagnostic workflow

When diagnosing a failing quality gate or PR/MR analysis, follow this order:

1. **Confirm scope**: if the user names a branch or MR without a PR key, call `sonarqube_branches` with `branch` to find the analyzed `branch` or `pullRequest` key.
2. **Read the gate first**: call `sonarqube_quality_gate` for that scope and identify every `ERROR` condition.
3. **Drill into coverage / metric failures**:
   - Call `sonarqube_measures` for the failing condition metrics if you need extra context.
   - Call `sonarqube_file_measures` with `metricKeys: ["new_uncovered_lines", "new_lines_to_cover", "new_coverage"]` (or `new_uncovered_conditions`, `new_conditions_to_cover`, `new_branch_coverage`), `sortMetric: "new_uncovered_lines"`, `descending: true` to find the exact files causing coverage failure.
4. **Drill into issue failures**:
   - Call `sonarqube_issues` for the same scope (narrow by `type` or `severities` as needed).
   - Call `sonarqube_rule` on unfamiliar rule keys before proposing a fix so the fix matches SonarQube's compliant solution.
5. **Check security hotspots separately**: if the gate fails on `new_security_hotspots_reviewed` or the user asks about security review items, call `sonarqube_hotspots`.
6. **Correlate with local code**: read the offending source files locally to give concrete, line-accurate fixes; only edit files if the user asked for a fix.
