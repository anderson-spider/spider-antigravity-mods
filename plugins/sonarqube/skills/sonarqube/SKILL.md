---
name: sonarqube
description: Read-only SonarQube diagnostics. Use for SonarQube URLs, quality gates, coverage/uncovered lines, bugs, vulnerabilities, code smells, rules, security hotspots, or branch/PR analyses.
---

# SonarQube

Server: `sonarqube_sonarqube` (direct or via `call_mcp_tool`). All tools are read-only.

## Tools

- `sonarqube_quality_gate`: gate status (`OK`/`ERROR`) and condition thresholds.
- `sonarqube_measures`: project/scope metrics (up to 20 keys; new-code values take precedence).
- `sonarqube_file_measures`: per-file metrics (filter with `q`, sort with `sortMetric` + `descending`).
- `sonarqube_issues`: bugs, vulnerabilities, and code smells (open by default; excludes security hotspots).
- `sonarqube_issue`: single open issue by `issueKey` (pass `branch` or `pullRequest` for scoped issues).
- `sonarqube_rule`: rule description and compliant/noncompliant fix examples (e.g. `kotlin:S3776`).
- `sonarqube_hotspots`: security hotspots (`TO_REVIEW` by default; separate from `sonarqube_issues`).
- `sonarqube_branches`: analyzed branches and PRs with gate status; pass `branch` to resolve a `pullRequest` key.

## Scoping

- **Environment**: all tools accept `environment`: `"prod"` (default) or `"stage"`. Pass `"stage"` for stage URLs or `stage`/`staging`/`homolog`. Environments are strictly isolated (no fallback); never pass URLs or tokens as arguments.
- **Project & branch/PR**: pass `cwd` (absolute repo path) when omitting `projectKey` inside a local clone so `sonar-project.properties` detection works without workspace roots. Pass `branch` or `pullRequest` (never both), or omit both for the main branch.
- **From URLs**: parse `projectKey` (`id=`) and `branch`/`pullRequest` directly from dashboard URL query params (and `environment: "stage"` for stage URLs).
- **Refusals**: on missing config or `401`/`403`, show the error verbatim and stop instead of guessing or working around it.

## Diagnostic workflow

1. **Resolve scope**: if given a branch/MR without a PR key, call `sonarqube_branches` with `branch`.
2. **Read the gate**: call `sonarqube_quality_gate` and list every `ERROR` condition.
3. **Coverage / metrics**: call `sonarqube_file_measures` with `metricKeys: ["new_uncovered_lines", "new_lines_to_cover", "new_coverage"]` (or `new_uncovered_conditions`, `new_conditions_to_cover`, `new_branch_coverage`), `sortMetric: "new_uncovered_lines"`, `descending: true`; use `sonarqube_measures` if project-level context is needed.
4. **Issues**: call `sonarqube_issues` for the same scope; fetch unfamiliar rules with `sonarqube_rule` before proposing fixes.
5. **Security hotspots**: for `new_security_hotspots_reviewed` or security review checks, call `sonarqube_hotspots`.
6. **Correlate locally**: inspect the offending files for line-accurate fixes; edit local files only when asked.
