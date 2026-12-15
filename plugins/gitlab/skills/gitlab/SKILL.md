---
name: gitlab
description: GitLab-only workflows for merge requests (MRs), comments, draft notes, pipelines, CI jobs/logs, labels, and the MR dashboard. Use for GitLab URLs or tasks.
---

# GitLab

Server: `gitlab_gitlab` (direct or via `call_mcp_tool`). Use for GitLab only.

## Tools

- `gitlab_mr`: MRs (`list`, `get`, `status`, `diff`, `commits`, `create`, `update`, `approve`, `unapprove`, `rebase`, `merge`).
- `gitlab_mr_comment`: MR threads and private draft notes (`list`, `unresolved`, `drafts`, `comment`, `reply`, `line`, `edit`, `resolve`, `unresolve`, `publish`).
- `gitlab_pipeline`: pipelines and jobs (`list`, `jobs`, `wait`, `run`, `retry`, `cancel`, `play`, `artifacts`).
- `gitlab_job_log`: CI job log (`errors`, `tail`, `full`).
- `gitlab_label`: project/group labels (`list`, `create`).
- `gitlab_user`: token owner (`@me` or omitted) or lookup by `username`.
- `gitlab_mr_dashboard`: open/focus the interactive **GitLab MRs** MCP App UI.

## Targeting & safety

- **From URLs**: parse `host`, `project` (`group/subgroup/project`), and numeric id from `https://<host>/<project>/-/merge_requests/<iid>`, `.../-/pipelines/<id>`, or `.../-/jobs/<id>`.
- **Local clone**: pass `cwd` (absolute repo path) so git remote and branch resolve even without workspace roots; omit `iid` to target the current branch's open MR.
- **Outside a clone**: pass `host` (hostname only, not a URL), `project` (`group/project` or numeric id), and explicit `iid` for MR actions. When `host` is omitted, a single configured host in `GITLAB_MCP_TOKENS` auto-targets; if multiple hosts exist, the error lists them — ask the user instead of guessing.
- **Explicit consent required**: run mutating actions (merge, close via `stateEvent: "close"`, rebase, approve, publish drafts, `run`/`retry`/`cancel`/`play`, `createMissingLabels: true`, `gitlab_label create`, or `allowOthers: true` on someone else's MR) only when the user explicitly asked. Requesting a code review of an MR (or invoking `gitlab-code-review`) authorizes `allowOthers: true` for private `draft: true` notes only — never public comments, `publish`, or `approve` — unless the user explicitly asks for a chat-only review. Edit local files only when asked for a fix.
- **Refusals**: on auth, host, permission, or safety-guard errors, report the error and its guidance verbatim; stop instead of guessing or bypassing with another tool.

## Workflows

- **Read before writing**: inspect current state first — `gitlab_mr status` for merge readiness and head `sha`; `gitlab_label list` before applying labels (`addLabels`/`removeLabels` refuse missing names).
- **Create MR**: push the branch with `git` first (tools do not push). Follow repo rules (`AGENTS.md`, `CONTRIBUTING.md`, MR templates, commit-lint) and user rules for title, language, and description. `gitlab_mr create` opens ready and assigned to `@me` — pass `draft: true` only when asked.
- **Reviews, comments & draft notes**: for full MR code reviews, use the bundled `gitlab-code-review` skill (3 independent axes, read-only base-drift/conflict check, evidence verification, and strict private draft-note gate). For ad-hoc comments or drafts, check `gitlab_mr_comment` `unresolved` and `drafts` first, keep bodies concise in a casual peer voice matching repo and user writing rules (running through `humanizer` in embedded mode when available), post visible comments only when explicitly asked, and save review findings as **draft notes** (`draft: true`, one call per note — `line` builds the diff position automatically; fall back to general `comment` draft if rejected).
- **Pipelines & job logs**: check status once and report it; call `wait` only when asked or required to proceed. With `gitlab_job_log`, include the relevant raw excerpts (errors, failing step, tail) alongside your diagnosis. `artifacts` only lists URLs.

## Out of scope

Issues, deleting a draft note, reading remote files/branches, and downloading artifacts are not covered. State the gap and fall back to `glab` (`-R <full project URL>` or `--hostname <host>` off the remote host) if installed, or `git` for branch state; never invent a tool or action. Deleting a draft note (only when explicitly asked) uses `glab api -X DELETE projects/<url-encoded path>/merge_requests/<iid>/draft_notes/<id>`.
