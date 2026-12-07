# Plugin Invariants

Non-obvious security, persistence, caching, and protocol invariants for the three complex plugins. `sonarqube` and `tailscale` are small enough that their `README.md`, `SKILL.md`, and tests are the source of truth.

## `claude-agent`

- **`claude_ask` read-only lock**: runs under `readOnlyLock` in `auto` mode, auto-declines `session/request_permission`, blocks mode switches and `claude_open` prompts on that session until completion, restores the prior mode, and archives sessions it created. `save_prefs` only persists `defaultModeId: 'auto'` (never `bypassPermissions`).
- **Model matching**: fuzzy matching in `matchModelId` skips `default` and `opusplan` unless the requested model explicitly contains `default` or `plan`.
- **Reply-to-chat ownership**: at most one pending chat reply per session with a 30s claim lease and a 1.5s owner-grace window when multiple live `canMessage` views match the cwd. Cancelled turns (`cancelTurn`, `reconnect`, `dispose`) never queue a chat reply; `claude_session` `get`/`wait` consume pending replies once idle.
- **State persistence**: `<PLUGIN_DATA>/claude-agent-state.json` is written atomically (`0o600` temp + rename). Corrupt JSON is renamed to `*.corrupt-<ms>`, while a non-`ENOENT` read error fails mutations closed without overwriting disk. Missing or unexpanded `--data-dir` keeps state in memory only.
- **Env & secrets**: `buildAcpEnv` strips `CLAUDECODE`, git/npm/AWS tokens, and `ANTIGRAVITY_CSRF_TOKEN` (keeping `ANTHROPIC_API_KEY`); `redactSecrets` masks tokens in stderr, errors, and tool details.
- **Bundled UI**: `ui/dist/app.html` is cached once at server startup so in-place plugin updates never mix UI/server versions (`CLAUDE_AGENT_APP_HTML` overrides live).

## `gitlab`

- **Token isolation & scrubbing**: `GITLAB_MCP_TOKENS` is captured once and deleted from `process.env` at startup. Child `git`/`ssh` processes strip `GITLAB_MCP_TOKENS`, `GITLAB_TOKEN`, `GITLAB_PRIVATE_TOKEN`, and `GL_TOKEN`; `nodeFetch` strips `PRIVATE-TOKEN` on cross-origin redirects; replies mask all configured tokens; unparseable remote URLs are never echoed.
- **Write guards**: writes on another user's MR require `allowOthers: true`. `merge` requires explicit `iid` + full head SHA (40/64 hex), refuses drafts/conflicts/unresolved blocking discussions/non-open MRs, and requires `allowProtectedTarget: true` outside `main`/`master`/`develop` (failed branch lookup fails closed). No delete actions exist.
- **GitLab CE & version fallbacks**: 404 on `/diffs` falls back to `/changes`; dashboard GraphQL tries EE fields then CE on 400 and falls back to REST on non-401 errors (numeric project IDs always use REST); optional detail endpoints treat 403/404 as absent.
- **State & worktrees**: `dashboard-state.json` stores no credentials, writes atomically, backs up corrupt JSON to `.corrupt-<ms>`, and fails mutations closed on non-`ENOENT` read errors without overwriting disk; `filesViewed` keeps the 1,000 newest paths per MR and resets when the head SHA changes. Worktrees must resolve inside the managed root after `realpath`, refuse dirty/ahead removal without `force`, and only delete `review/*` branches.
- **Bundled UI**: `ui/dist/app.html` is cached once at server startup so in-place plugin updates never mix UI/server versions (`GITLAB_DASHBOARD_HTML` overrides live).

## `session-lens`

- **License**: `GPL-3.0-only` (adapted from `yuhuan-dev/antigravity-usage-monitor`), unlike the rest of the MIT repository.
- **`DATA_DIR` precedence (preserve order)**: `sidecar_data/session-lens/panel/data` is resolved *before* `SESSION_LENS_PLUGIN_DATA` (`${PLUGIN_DATA}`) because the `agy` CLI `statusLine` runs outside `mcp_config.json` and both processes must derive the same directory for `settings.json` and `cli-status-snapshot.json`. First run copies `settings.json` from legacy `sidecar_data/usage-monitor/` without deleting it.
- **Cache & metric versions**: bump `CACHE_SCHEMA_VERSION` on cached trajectory shape changes, `MEASUREMENT_VERSION` on speed/timing changes, and `MODEL_IDENTITY_VERSION` on model-attribution changes. Replace cached `steps` arrays instead of mutating them in place (`writeTrajectoryCacheFile` reuses prior bytes by array identity + stat). Cached `tools` records stay privacy-safe (name, duration, status only — zero arguments or file paths).
- **Pricing**: unpriced models return `null` (never `0` or another model's rates); `rebuildActiveCatalog` refills `MODEL_PRICING` and `PLACEHOLDER_MAP` in place and increments `pricingCatalogRevision`.
- **Atomic writes & CLI config**: `saveJson` and trajectory cache saves write to a unique temp file and rename so `statusLine` never reads truncated JSON; `ensureCliStatusLineConfigured` never overwrites an unmanaged `statusLine`.
- **Local data access**: SQLite opens strictly `readOnly: true`; discovered LS URLs are loopback `127.0.0.1` (`rejectUnauthorized: false` and 32 MiB cap apply only on loopback HTTPS).
