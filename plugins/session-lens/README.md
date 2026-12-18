# Session Lens

Offline MCP App and CLI `statusLine` telemetry monitor for Google Antigravity Desktop and `agy`.

## Preview

### Live Overview

![Session Lens Live Overview dashboard showing KPI metrics, Session Health diagnostics, 10-category Context Window breakdown, and Multi-Pool Quotas with expected-pace markers](./assets/screenshots/dashboard-overview.png)

*Real-time telemetry KPIs (`tok/s`, `TTFT`, USD, cache hit %), **Session Health** diagnostics, 10-category **Context Window** breakdown, and **Available Quotas** with expected-pace markers and burn-rate delta badges.*

### Usage & Trend Breakdown (`7d`)

![Session Lens Usage tab showing 7-day token and cost totals, trend area chart, and per-model breakdown](./assets/screenshots/dashboard-consumption.png)

*7-day aggregated token/cost overview, smooth cubic spline trend chart with peak marker, per-model consumption breakdown, and historical **Top Tools** rankings.*

### Step Records (`Steps`)

![Session Lens Steps tab showing per-step records with agent badges, tool telemetry, speed, TTFT, context breakdown, cache diagnostics, and cost](./assets/screenshots/dashboard-steps.png)

*Chronological per-step telemetry with turn rail, `Main` and subagent (`S1`/`S2`) filters, per-step **Tools** column & multi-select filter, throughput/TTFT metrics, context tokens, cache-miss badges (`Slow`, `Model`, `Plan`, `Prefix`, `Replica`, `Compact`), and per-step cost.*

### Inline Session Health Card

![Inline chat Session Health diagnostic card in Attention state with KPIs, Prompt Cache Attribution, LLM vs Tools active time, Context Hygiene, findings, and action buttons](./assets/screenshots/session-health-card.png)

*In-chat **Session Health** MCP App card showing prompt cache attribution, LLM vs. tool active time split, context hygiene pills, findings, and **Refresh** / **Attach diagnosis to context** actions.*

## Overview

Session Lens tracks token throughput, latency, context allocation, per-step and historical tool call telemetry, quota consumption, and **Session Health** diagnostics locally on your machine without external network calls or host binary patches.

### Surfaces

- **Left Sidebar (`global` MCP App):** Full-page multi-session dashboard (`session_lens_dashboard` → `ui://session-lens/dashboard.html`) accessible from **Plugins > Session Lens**, including the session switcher, cross-session **Live Activity**, and **Usage** (`7d`/`30d`/`All`) trend and **Top Tools** views.
- **Right Side Pane (`aux_pane` MCP App):** Side-pane session monitor (`session_lens_dashboard` → `ui://session-lens/dashboard.html`) with the conversation switcher (auto-follow latest or pin a specific conversation) and **Overview** (KPIs, **Session Health**, **Context Window**, **Available Quotas** without cross-session **Live Activity**), **Steps** (with **Tools** column, tool filters, and **By Tool** analytics), and **Settings** (with **Usage** trend views reserved for the full sidebar).
- **Inline Chat Session Health Card (`session_lens_session_health`):** Compact in-chat MCP App diagnostic card (`ui://session-lens/health-card.html`) with live **Refresh** and capability-gated **Attach diagnosis to context** (`updateModelContext`), plus a concise plain-text summary for non-UI clients.
- **Antigravity CLI (`agy` `statusLine`):** Single-line 24-bit ANSI status bar (`cli/statusline.mjs`, toggled via `/statusline` or **Settings > Structure > CLI Status Bar**) with a minimal `⚠ cache ×N` alert shown only during an active sustained cache collapse (streak ≥ 3).

### Key Capabilities

- **Full Tool Telemetry:**
  - **Per-Step Tool Extraction:** Captures normalized built-in tool names and resolved MCP names (e.g., `mcp:gitlab/gitlab_mr`, deduplicating doubled host server namespaces such as `gitlab_gitlab` → `gitlab`), individual execution durations, and statuses (`ok`, `error`, `canceled`) without ever storing arguments or file paths in the cache.
  - **Steps Table & Multi-Select Filtering:** Displays a compact default-visible `Tools` column (`read_file ×3, edit_file +1`, error indicators) with detailed per-call hover tooltips and a multi-select tool filter in the Steps header.
  - **Session & Historical Rankings:** Provides a clickable **By Tool** card in **Steps > Analytics** (calls, share %, total/avg duration, error/canceled counts, **Calls | Time** sorting) and a historical **Top Tools** card in **Usage** across all time ranges (`Cycle`, `Today`, `24h`, `7d`, `14d`, `30d`, `All`, `Custom`).
- **Session Health Diagnostics:**
  - **Prompt Cache Miss Attribution:** Classifies cache misses across `plan_mode_switch`, `model_switch`, `error_retry`, `idle_or_wait_gap`, `active_slow_gap`, `async_wakeup_fast`, `prefix_invalidation` (partial mid-prompt cache breaks or consecutive unattributed misses), and `replica_miss` (isolated 0%-cache misses) while separating compaction resets and context dilution.
  - **Sustained Cache Collapse Detection:** Flags consecutive cache-miss streaks of 3+ turns across the Overview `SessionHealthWidget`, inline chat card, and CLI `statusLine`.
  - **Active Time & Effective TPS:** Separates LLM generation time from non-blocking tool execution time, calculates Effective TPS over active duration, and tracks active inter-step gaps over 60 seconds.
  - **Context & Workflow Hygiene:** Monitors ≥150k prompt pressure, high-context multimodal turns (≥150k and ≥180k), and single-tool vs. batched tool-turn efficiency, with per-step badges and tooltips in **By Step** and isolated mainline aggregation in multi-agent/swarm sessions.
- **Quota Pace & Burn-Rate Tracking:** Computes expected cycle progress for 5-hour and weekly quota windows, overlays a vertical expected-pace marker on each quota bar, and shows directional delta badges (`▼ -9% · exp 52%`, `▲ +14% · exp 38%`, `● On pace`) with burn-rate tooltips.
- **Live Telemetry Cards:** Tracks output speed (`tok/s`), time-to-first-token (`TTFT`), session average throughput, step/session USD estimates, cache hit rate, tightest quota pool, and total session tokens.
- **10-Category Context Inspector:** Breaks down the active prompt window across assistant replies, tool results, user input, subagent notifications, checkpoints, system prompt, system tools, MCP tools, skills, and user rules, with main/subagent switching.
- **Multi-Pool Quotas:** Monitors 5-hour and weekly quotas, reset countdowns, and per-cycle token/cost totals across `Gemini`, `Gemini 4 Argon`, `Gemini 4 Carbon`, and `Claude & GPT` pools.
- **Call & Trend Breakdown:** Inspects **By Step** and **By Model** records with configurable columns, model name formats (`short`, full `label`, `upstream`, `upstream_compact`), custom token combo formats, turn rails, and aggregated usage views (`Today`, `1d`, `7d`, `14d`, `30d`, `All`, or custom date ranges).
- **Host-Integrated & Bilingual (`en-US` / `pt-BR`):** Applies Antigravity `HostContext` theme, CSS variables, fonts, and locale across all MCP App surfaces and the CLI `statusLine`, with `Follow System` defaulting to `en-US`.

## Installation

Install directly from this repository using the Antigravity CLI:

```bash
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/main/plugins/session-lens
```

Re-run the same command to update in place, or run `agy plugin uninstall session-lens` to remove the plugin.

After installation, enable **Session Lens** (`session-lens`) in `/plugin` or **Customizations > Installed**.

### Upgrading from `usage-monitor` (v1.x / v2.x)

- **Automatic CLI `statusLine` migration:** On MCP server startup, existing plugin-managed `statusLine` entries in `~/.gemini/antigravity-cli/settings.json` (including legacy `usage-monitor` and v1.x paths) are transparently updated to point to `plugins/session-lens/cli/statusline.mjs` without touching third-party `statusLine` commands.
- **Settings & cache preservation:** Settings and caches live in `~/.gemini/antigravity/sidecar_data/session-lens/panel/data` (or its `antigravity-cli` equivalent on CLI-only hosts). On first run, `settings.json` is automatically copied from legacy `sidecar_data/usage-monitor/panel/data` (without deleting the old directory). Set `SESSION_LENS_DATA_DIR` (or fallback `USAGE_MONITOR_DATA_DIR`) in both environments to override it. One-time `settingsSchemaVersion: 2` and `3` migrations insert `session_health` into `overviewModules` and `tools` right after `model` in `stepTableColumns`. Local trajectories re-extract tool metadata automatically via `CACHE_SCHEMA_VERSION`.
- **Offline fallback:** When the Antigravity Language Server is offline, the backend reads local SQLite + WAL databases, `annotations/*.pbtxt`, `transcript.jsonl`, and `.deep_stats_cache.json` under `~/.gemini/antigravity-cli`.

## Security & Offline Guarantees

- **Zero external network requests:** Operates strictly against local files and loopback Antigravity Language Server IPC; no remote pricing sync, telemetry upload, or auto-updater.
- **Zero runtime npm dependencies:** Runs on Node.js `22.18+` built-ins (`node:sqlite`, `node:http`, `node:https`) and native Web Components; Vite and `@modelcontextprotocol/ext-apps` are build-time `devDependencies` only.
- **Zero host tampering:** No `app.asar` modifications, no CDP/DevTools injection, and no OAuth or account-switching logic.
- **CSP-safe self-contained HTML:** Both MCP App resources (`mcp/dist/dashboard.html` and `mcp/dist/health-card.html`) are bundled as standalone `< 10 MiB` HTML files with zero external scripts, stylesheets, or remote assets.

## Development

Symlink the plugin directory into Antigravity's plugin folder for local iteration:

```bash
git clone https://github.com/anderson-spider/spider-antigravity-mods.git
ln -s "$(pwd)/spider-antigravity-mods/plugins/session-lens" ~/.gemini/config/plugins/session-lens
```

Source layout: `backend/`, `shared/`, `ui/dashboard/`, `ui/health-card/`, `cli/`, `mcp/`, and `tests/`.

Rebuild `mcp/dist/dashboard.html` and `mcp/dist/health-card.html` after editing UI or MCP files, then run tests, syntax checks, and strict manifest validation:

```bash
pnpm --filter session-lens build
pnpm --filter session-lens test
pnpm --filter session-lens typecheck
agy plugin validate --strict plugins/session-lens
```

## Credits & Upstream

Session Lens is a modified adaptation of [`yuhuan-dev/antigravity-usage-monitor`](https://github.com/yuhuan-dev/antigravity-usage-monitor) (Copyright © 2026 `yuhuan-dev`, licensed under `GPL-3.0-only`), which provides the foundation for local telemetry scanning, SQLite/protobuf decoding, usage aggregation, quota/step analytics, and the dashboard architecture.

Key modifications introduced in this fork (November–December 2026):
- Migrated to a pure offline Antigravity MCP App (`global` left sidebar, current-session-scoped `aux_pane` right side pane, and inline chat card) with bounded gzip/chunked stdio transport and zero host binary patches, CDP injection, or OAuth logic.
- Added **Session Health** diagnostics (prompt cache-miss attribution, sustained cache collapse detection, LLM vs. tool active time, effective TPS, and context hygiene), with cache-miss and active-time heuristics adapted from [`INK-Q/agy-fast`](https://github.com/INK-Q/agy-fast) (`src/benchmark-core.ts`, MIT License).
- Added 5-hour and weekly **Quota Pace** burn-rate markers, bilingual `en-US` / `pt-BR` localization, and read-only WAL/auto-follow hardening.
- Redesigned the dashboard and inline health card visual layout (`v2.2.0`), including a full-bleed suite console shell, underline navigation bar, container-query multi-column grids, and aligned HostContext theming, to unify the UX with the other plugins in this repository while keeping GPL-3.0 attribution intact.
- Renamed to **Session Lens** (`v3.0.0`) and added full per-step and historical **Tool Telemetry** (built-in and resolved MCP tool names with doubled-namespace deduplication, individual durations, execution status indicators, multi-select filtering, and **By Tool** / **Top Tools** rankings).

## License

Licensed under the [GNU General Public License v3.0 only (GPL-3.0-only)](./LICENSE).
