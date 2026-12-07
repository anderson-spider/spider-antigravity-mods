---
name: release-plugin
description: Ship a changed plugin in spider-antigravity-mods end-to-end: verify build/tests/manifest/versions, commit, open and squash-merge the GitHub PR, fast-forward the main checkout, tag to trigger the GitHub Release and Pages catalog workflow, and reinstall the updated plugin with agy. Use when the user asks to finish development, open and merge the PR, sync main, tag a release, or update the installed plugin.
---

# Release Plugin

Ship a plugin change in `spider-antigravity-mods` from a feature branch or worktree through PR merge, local `main` sync, release tag publication, and local Antigravity plugin update. Follows the repo rules in `AGENTS.md` and PR conventions in the `github` skill without repeating them.

## Steps

1. **Verify plugin readiness** for each modified `plugins/<name>/`:
   - Confirm `version` matches across `plugins/<name>/plugin.json`, root `README.md`, `plugins/<name>/CHANGELOG.md`, and ensure no stale hardcoded version constants exist (`pnpm check:versions`).
   - If `plugins/<name>/package.json` defines `build:ui` (`claude-agent`, `gitlab`, and `session-lens`), run `pnpm --filter <name> build:ui` and ensure the updated bundle (`ui/dist/` or `mcp/dist/`) is included.
   - Run `pnpm --filter <name> test && pnpm --filter <name> typecheck && pnpm check:versions && agy plugin validate --strict plugins/<name>`.
   - Smoke-test packaging in a temporary folder (`node scripts/package-plugin.mjs <name> --out-dir /tmp/pkg-check --json && agy plugin validate --strict /tmp/pkg-check/<name>-<X.Y.Z>.zip && rm -rf /tmp/pkg-check`).
   - Done when every check exits `0` and `git status` shows only intentional plugin/root changes.

2. **Commit, push, and open PR**:
   - Stage changes and commit with a Conventional Commit message (`type(<name>): summary (vX.Y.Z)`).
   - Push the branch (`git push -u origin <branch>`) and open a ready PR via `gh pr create --assignee @me`.
   - Done when `gh pr create` returns the PR URL.

3. **Squash-merge PR (handling parallel `README.md` conflicts)**:
   - Run `gh pr merge <number> --squash --delete-branch`.
   - If GitHub reports a conflict or stale base branch, run `git fetch origin main && git merge origin/main`, resolve conflicts cleanly (typically the plugin version table in root `README.md`), commit and push, then re-run `gh pr merge <number> --squash --delete-branch`.
   - Done when the PR is merged into `main` and the remote branch is deleted.

4. **Sync the `main` checkout**:
   - Locate the `main` worktree via `git worktree list` (it may differ from the current worktree).
   - Run `git -C <main-worktree-path> pull --ff-only origin main`.
   - Done when `main` fast-forwards to the merged commit SHA.

5. **Tag and trigger the release workflow**:
   - From the synced `main` checkout, tag the release `<name>-v<X.Y.Z>` matching `plugins/<name>/plugin.json` and push the tag (push tags individually or at most 3 per `git push`, since GitHub Actions ignores `on: push` workflow triggers when more than 3 tags are pushed at once):
     ```bash
     git -C <main-worktree-path> tag <name>-v<X.Y.Z>
     git -C <main-worktree-path> push origin <name>-v<X.Y.Z>
     ```
   - Pushing `<name>-v<X.Y.Z>` triggers `.github/workflows/release.yml` to verify, package `<name>-<X.Y.Z>.zip` + `.sha256`, attest build provenance, publish the GitHub Release, and dispatch a `workflow_dispatch` (`rebuild_pages_only=true`) run on `main` to rebuild and verify `marketplace.json` / `updates.json` on GitHub Pages (avoiding `actions/deploy-pages#383` when multiple tags share a commit; or trigger `gh workflow run release.yml --ref main -f plugin=<name>` if more than 3 tags were pushed together).
   - Wait for both the tag release run and the dispatched `main` Pages rebuild run to succeed (`gh run list --workflow release.yml --limit 5` then `gh run watch <run-id> --exit-status`).

6. **Update the installed plugin in Antigravity**:
   - Check `~/.gemini/config/plugins/<name>`: if it is a symlink to the local repo, skip reinstall (already live after step 4).
   - Otherwise, update in place from the immutable release tag URL (or verify & unpack the Release `.zip` directory first, since `agy plugin install` does not accept `.zip` files directly):
     `agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/<name>-v<X.Y.Z>/plugins/<name>`
     (there is no `agy plugin update` subcommand).
   - Verify with `agy plugin list` that `<name>` shows the new `version` and `enabled` status.
   - Done when the installed version matches `plugins/<name>/plugin.json`. Report the PR link, synced `main` SHA, release tag/URL, and remind the user to reopen the UI pane or restart the MCP server if it was already running.
