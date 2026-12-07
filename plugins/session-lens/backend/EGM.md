# session-lens/backend

## Overview

The offline telemetry engine behind the session-lens MCP App and CLI status
line. It does the following:

- Resolves the host's Antigravity data directories.
- Finds the local Language Server (LS) and calls its JSON RPCs (loopback when discovered; an
  `ANTIGRAVITY_LS_ADDRESS` override is not checked).
- Reads conversation data from local SQLite databases, brain transcripts, and
  deep-stats caches, with LS RPC as a fallback.
- Turns raw trajectory steps into per-step model, token, speed, TTFT, context,
  privacy-safe tool telemetry, and anomaly records, prices them from the bundled
  `pricing-catalog.json`, and aggregates them into session, consumption,
  quota-pool, tool-ranking, and Session Health views.
- Persists a trajectory cache, user settings, and a CLI status snapshot under
  `DATA_DIR`.

`api-actions.mjs` exposes everything through the bridge routes in
`../shared/api-protocol.mjs`. `../mcp/main.mjs` and `../cli/statusline.mjs`
consume it.

Only the local Language Server is supported. SSH hosts work when the MCP
server itself runs on the remote host and discovers its `ls_*.json` daemon
files.

| File | Role |
| --- | --- |
| `config.mjs` | Path, env, and LS endpoint resolution; JSON load/save; shared memos; local trajectory store |
| `atomic-file.mjs` | Atomic text file replacement (temp sibling, then rename) used by `saveJson` |
| `runtime-env.mjs` | Test-runtime switch |
| `ls-discovery.mjs` | Local LS/Hub discovery (daemon files, OS processes) and loopback HTTPS POST |
| `ls-rpc.mjs` | Local LS RPC client and official quota summary |
| `sqlite-client.mjs`, `proto-wire.mjs`, `cli-sqlite-reader.mjs` | Read-only `node:sqlite` access, protobuf wire decoding, summary and trajectory readers |
| `local-scanner.mjs` | Conversation enumeration and incremental trajectory sync |
| `trajectory-metrics.mjs` | Pure step extraction: speed, TTFT, context breakdown, anomalies, live activity, swarm metadata |
| `trajectory-store.mjs`, `trajectory-cache-file.mjs` | In-memory trajectory cache store and atomic cache-file writer |
| `model-pricing.mjs`, `pricing-catalog.mjs` | Model identity and family resolution, phase-aware pricing, offline catalog loading |
| `quota-pools.mjs` | Official quota buckets mapped to model pools |
| `session-health.mjs` | Cache-miss attribution, timing, and hygiene diagnostics |
| `usage-aggregator.mjs` | Multi-window consumption aggregation with snapshot memoization |
| `telemetry-builder.mjs` | Full and fast-path telemetry payload assembly; CLI status snapshot |
| `api-actions.mjs` | Bridge route dispatcher and action handlers |

## Interface

### `api-actions.mjs`
- `dispatchBridgeApiRequest(pathname, method, data)`: looks up `` `${METHOD}:${path}` `` in `BRIDGE_API_ROUTE_DEFS` and returns `{ status, contentType, headers?, body }`. Unmatched routes get 404 `{error:'Not found'}`. [api-actions.mjs:dispatchBridgeApiRequest] [api-actions.mjs:BRIDGE_ROUTE_LOOKUP]
- `executeTelemetryAction(data)`: GET /api/telemetry. Returns 200 JSON with `Cache-Control: no-store`, plus an optional display-step projection (`stepRevision`/`stepsUnchanged`). [api-actions.mjs:executeTelemetryAction]
- `executeSessionHealthAction(data)`: GET /api/session-health. Returns `{ generatedAtMs, conversation, context, sessionHealth, mainSessionHealth? }`. [api-actions.mjs:executeSessionHealthAction]
- `executeSettingsAction(data)` / `executeResetSettingsAction()`: POST /api/settings and /api/settings/reset. Return 200 with the persisted settings, or 500 when the write fails. The returned objects also carry `ok` and, on success, `updated` (the settings object). [api-actions.mjs:executeSettingsAction] [api-actions.mjs:executeResetSettingsAction]
- `executeRebuildCacheAction()`: POST /api/cache/rebuild. Returns `{ ok, clearedAt }` or 500. [api-actions.mjs:executeRebuildCacheAction]

### `config.mjs`
- Path constants: `PLUGIN_ROOT`, `HERE`, `PLUGIN_MANIFEST_FILE`, `LOCAL_CATALOG_FILE`, `DATA_DIR`, `SETTINGS_FILE` (`settings.json`), `CACHE_FILE` (`trajectory_usage_cache.json`), `CLI_STATUS_SNAPSHOT_FILE` (`cli-status-snapshot.json`). [config.mjs:DATA_DIR] [config.mjs:CLI_STATUS_SNAPSHOT_FILE]
- Product directories: `PRODUCT_DATA_ROOTS`, `CONVERSATION_DIRS`, `BRAIN_DIRS`, `ANNOTATION_DIRS`, `DAEMON_DIRS`, `CONVERSATIONS_DIR`, `BRAIN_DIR`, `DEEP_STATS_CACHE_CANDIDATES`. [config.mjs:PRODUCT_DATA_ROOTS] [config.mjs:DEEP_STATS_CACHE_CANDIDATES]
- LS endpoint: `LS_ADDR`, `LS_BASE_URL`, `CSRF_TOKEN`, the mutable `lsRuntimeEndpoint` `{addr, baseUrl, csrfToken, isDynamic}`, and `setLsRuntimeEndpoint(addr, token, {isDynamic})`. [config.mjs:lsRuntimeEndpoint] [config.mjs:setLsRuntimeEndpoint]
- Helpers: `CACHE_SCHEMA_VERSION` (`'v11-tool-telemetry'`), `isPlainObject`, `loadJson(path, fallback)`, `saveJson(path, data) -> boolean` (atomic for every file; logs and returns false on failure), `loadSettings()`, `roundMetric`, `computeRuntimeCodeVersion()`. [config.mjs:CACHE_SCHEMA_VERSION] [config.mjs:saveJson] [config.mjs:loadSettings]
- Shared state: `localTrajectoryStore`, its re-exported methods (`getCachedTrajectory`, `listCachedTrajectoryEntries`, `setCachedTrajectory`, `removeCachedTrajectory`, `hasPendingTrajectoryCacheSave`, `persistTrajectoryCacheIfNeeded`, `flushTrajectoryCacheNow`), `externalDeepStatsMemo`, `localSummaryMemo`, `inFlightRequests`, `quotaSummaryCache`, `cloudSyncState`, and `clearRuntimeCaches() -> boolean`. [config.mjs:localTrajectoryStore] [config.mjs:clearRuntimeCaches]

### `atomic-file.mjs`
- `writeFileAtomicSync(filePath, text)`: writes UTF-8 `text` to a unique `<filePath>.<uuid>.tmp` sibling (opened `wx`) and renames it over `filePath`. On failure it removes the temp file and rethrows. The target directory must already exist. [atomic-file.mjs:writeFileAtomicSync]

### `runtime-env.mjs`
- `runtimeEnv` `{isTestMode}`, `isTestRuntime()`, `configureRuntimeEnv({isTestMode})`. [runtime-env.mjs:runtimeEnv] [runtime-env.mjs:isTestRuntime] [runtime-env.mjs:configureRuntimeEnv]

### `ls-discovery.mjs`
- `discoverAntigravityLsEndpoint(options)` resolves to `{addr, baseUrl, csrfToken, pid}` or null. `ensureLsEndpointDiscovered({force, respectCooldown, ancestorPids})` resolves to a boolean. [ls-discovery.mjs:discoverAntigravityLsEndpoint] [ls-discovery.mjs:ensureLsEndpointDiscovered]
- `isStrictLoopbackUrl`, `postLoopbackHttpsJson(url, csrfToken, body, timeoutMs)`, `setLoopbackHttpsRequester`. [ls-discovery.mjs:postLoopbackHttpsJson]
- Parsers: `parseLsArgsFromCommandLine`, `parseLinuxProcNetTcpPorts`, `parseSsListeningPorts`. [ls-discovery.mjs:parseLsArgsFromCommandLine]

### `ls-rpc.mjs`
- `callLsRpc(method, body = {}, timeoutMs = 5000)` resolves to the parsed JSON response from the local LS. [ls-rpc.mjs:callLsRpc]
- `getOfficialQuotaSummary(forceRefresh, accountName)` returns `{data, fetchedAtMs, isStale, refreshFailed, error, fromCache}`. After each `RetrieveUserQuotaSummary` call it also calls `GetUserStatus` (2500 ms). It returns `{}` instead when that account does not match `accountName` or the account generation changed during the call. [ls-rpc.mjs:getOfficialQuotaSummary]
- `setLoopbackHttpsRequester` is re-exported from `ls-discovery.mjs`. [ls-discovery.mjs:setLoopbackHttpsRequester]

### `sqlite-client.mjs`, `proto-wire.mjs`, `cli-sqlite-reader.mjs`
- `sqlite-client.mjs`: `SQLITE_IN_CHUNK_SIZE` (400), `getNodeSqliteDatabaseSync()`, `hasBuiltinNodeSqlite()`, `computeSqliteWalSig(dbPath) -> {exists, mtimeMs, sig}`, `isSqliteBusyError`, `withReadOnlySqliteDb(dbPath, queryFn)`, `normalizeSqliteIsoTime`. [sqlite-client.mjs:withReadOnlySqliteDb] [sqlite-client.mjs:computeSqliteWalSig]
- `proto-wire.mjs`: `unescapePbtxtString`, `toUint8Array`, `decodeUtf8Slice`, `readProtoVarint` (BigInt), `readSubEnd`, `readProtoString`, `skipProtoField`, `decodeProtoTimestampSlice`, `decodeProtoDurationSlice`, `decodeProtoMapStringEntry`. [proto-wire.mjs:readProtoVarint] [proto-wire.mjs:skipProtoField]
- `cli-sqlite-reader.mjs`:
  - `readLocalSummarySnapshot(productRoots, {forceRefresh})` returns `{available, sig, byId, summariesObj, sideQuestionParents}`.
  - `readLocalSummaryIndex(productRoots)` returns `byId`.
  - `readLocalSqliteTrajectory(dbFilePath, {cascadeId, isRunning})` returns `{cascadeId, numTotalSteps, steps, generatorMetadata, trajectory, ...}` or null.
  - `parseAnnotationPbtxtTitle` and `readAnnotationTitleForCascade` read annotation titles.
  - It also re-exports four `sqlite-client.mjs` functions.

  [cli-sqlite-reader.mjs:readLocalSummarySnapshot] [cli-sqlite-reader.mjs:readLocalSqliteTrajectory]

### `local-scanner.mjs`
- `enumerateAndSyncConversations({summariesObj, sideQuestionParents, currentAccountName, requestedConvId, forceRefresh})` resolves to `{conversations, activeConvSummary, activeCascadeId}`. The conversations are root conversations with nested `subagents`, `liveActivity`, and grouping aggregates. [local-scanner.mjs:enumerateAndSyncConversations]
- `loadExternalDeepStatsCache() -> Map`, `readSwarmManifestForCascade(cascadeId)`, `clearScannerRuntimeMemos()`. [local-scanner.mjs:loadExternalDeepStatsCache] [local-scanner.mjs:readSwarmManifestForCascade] [local-scanner.mjs:clearScannerRuntimeMemos]

### `trajectory-metrics.mjs`
- Versions and thresholds: `MEASUREMENT_VERSION` (4), `MODEL_IDENTITY_VERSION` (1), `MIN_SPEED_DURATION_SECONDS` (0.5), `MIN_MEAN_OUTPUT_TOKENS` (50). [trajectory-metrics.mjs:MEASUREMENT_VERSION] [trajectory-metrics.mjs:MODEL_IDENTITY_VERSION]
- `extractModelSteps(rawSteps, generatorMetadata)`: one normalized record per model call (model identity, token counts, context breakdown, timing and speed fields, anomaly, turn fields, and privacy-safe `tools` records `{name, durationSec, status}` with zero arguments or file paths). [trajectory-metrics.mjs:extractModelSteps]
- Tool telemetry exports: `normalizeMcpServerName`, `resolveNormalizedToolCallName`, `sanitizeCachedStepTools`, `buildStepToolsSig`. [trajectory-metrics.mjs:normalizeMcpServerName] [trajectory-metrics.mjs:resolveNormalizedToolCallName] [trajectory-metrics.mjs:sanitizeCachedStepTools] [trajectory-metrics.mjs:buildStepToolsSig]
- Other exports: `parseIsoMs`, `extractContextBreakdown`, `classifyStepAnomalyError`, `inferCompactionStepModels`, `normalizeCachedStep`, `speedMetric`, `createSpeedAccumulator` / `accumulateSpeed` / `finishSpeed`, `summarizeSpeed`, `summarizeTtft`, `summarizeToolCall`, `getMaxMeaningfulStepIndex`, `extractLiveActivity`, `parseSwarmWorkerRole`, `isParkedOnSwarmWait`, `extractSwarmMetaFromSteps`. [trajectory-metrics.mjs:summarizeSpeed] [trajectory-metrics.mjs:extractLiveActivity]

### `trajectory-store.mjs`, `trajectory-cache-file.mjs`
- `createTrajectoryCacheStore({filePath, loadJson, saveJson, shouldSaveSync})` returns a store with `getCachedTrajectory`, `listCachedTrajectoryEntries`, `setCachedTrajectory`, `removeCachedTrajectory`, `hasPendingTrajectoryCacheSave`, `persistTrajectoryCacheIfNeeded({hasRunningSessions, allowThrottleInTest})`, `flushTrajectoryCacheNow`, `clearCache`, and `cancelFlushTimer`. Every store is registered so a process `exit` flushes its pending save. [trajectory-store.mjs:createTrajectoryCacheStore]
- `CACHE_RUNNING_SAVE_INTERVAL_MS` (30000), `createQuotaCache()`, `resetQuotaCache(cache)`. [trajectory-store.mjs:CACHE_RUNNING_SAVE_INTERVAL_MS] [trajectory-store.mjs:createQuotaCache]
- `writeTrajectoryCacheFile(filePath, data)`: atomically writes an `id -> {..., steps}` cache object. [trajectory-cache-file.mjs:writeTrajectoryCacheFile]

### `model-pricing.mjs`, `pricing-catalog.mjs`
- `resolveModelInfo(...)` returns `{rawModel, modelId, label, baseLabel, shortName, family, pricing, isEstimatedPrice}`. `createStepModelResolver(dynamicModelMap)` returns a memoized `(step) => modelInfo`. [model-pricing.mjs:resolveModelInfo] [model-pricing.mjs:createStepModelResolver]
- `computeStepCost(step, pricing)` returns the USD cost or null. `resolvePricingAt(entry, atMs)` returns the rates in effect at that time. [model-pricing.mjs:computeStepCost] [model-pricing.mjs:resolvePricingAt]
- Other `model-pricing.mjs` exports: `isNeonModelIdentifier`, `isArgonModelIdentifier`, `isCarbonModelIdentifier`, `getBaseModelLabel`, `formatGenericModelSlug`, `formatUpstreamModelId`. [model-pricing.mjs:isCarbonModelIdentifier]
- `pricing-catalog.mjs` exports:
  - The live tables `MODEL_PRICING` and `PLACEHOLDER_MAP`, and `pricingCatalogRevision`.
  - `getPricingPhaseEpoch(atMs)`, `sanitizeCatalogPayload`, `rebuildActiveCatalog()`, `getCloudStatus()`.
  - `isValidSemver`, `compareSemver`, `readInstalledPluginVersion`.

  [pricing-catalog.mjs:rebuildActiveCatalog] [pricing-catalog.mjs:getCloudStatus]

### `quota-pools.mjs`, `session-health.mjs`
- `buildOfficialQuotaPools(officialQuota, clientConfigs)` returns `{dynamicModelMap, quotaPoolsMap, modelQuotas}`. [quota-pools.mjs:buildOfficialQuotaPools]
- `analyzeSessionHealth(steps)` returns `{status, evaluatedSteps, cacheHitPct, cacheMissAttribution, timing, hygiene, findings, stepDiagnosticsByIndex}`. The module also exports `stripStepDiagnostics(health)` and `mergeAgentSessionHealths(list)`. [session-health.mjs:analyzeSessionHealth] [session-health.mjs:mergeAgentSessionHealths]

### `usage-aggregator.mjs`
- `aggregateMultiWindowUsage`, `aggregateSelectedWindowUsage`, `aggregateSessionUsageForFamily`, `aggregateConsumptionPresetBundle`, `buildScopedModelBreakdown`, `buildScopedToolBreakdown`, `clearUsageAggregatorMemo()`, `getNextMondayResetIso`, `CONSUMPTION_PRESET_RANGE_KEYS` (`cycle`, `today`, `24h`, `7d`, `14d`, `30d`, `all`). [usage-aggregator.mjs:aggregateMultiWindowUsage] [usage-aggregator.mjs:buildScopedToolBreakdown] [usage-aggregator.mjs:CONSUMPTION_PRESET_RANGE_KEYS]

### `telemetry-builder.mjs`
- `buildTelemetryPayload(requestedConvId, forceQuotaRefresh, filterOpts)`: the deduplicated entry point. With `filterOpts.scope` set to `conversation`, `consumption`, or `consumption-presets`, it tries a snapshot fast path first. [telemetry-builder.mjs:buildTelemetryPayload]
- `buildTelemetryPayloadInternal(...)`: the full build. Its payload keys are `timestamp`, `hostPlatform`, `uiBundleVersion`, `settings`, `cloudStatus`, `account`, `runningConversations`, `conversations`, `activeConversation`, `consumption`, `quotas`, `modelBreakdown`, and `toolBreakdown`. [telemetry-builder.mjs:buildTelemetryPayloadInternal]
- `buildCliStatusSnapshot(payload, updatedAtMs)`, `buildAgentUnitTelemetry({...})`, `clearTelemetryBuilderMemo()`. [telemetry-builder.mjs:buildCliStatusSnapshot] [telemetry-builder.mjs:buildAgentUnitTelemetry] [telemetry-builder.mjs:clearTelemetryBuilderMemo]

## Invariants

### Paths and configuration
- The Gemini base directory is `ANTIGRAVITY_GEMINI_DIR`, or `<home>/.gemini` if that is unset. [config.mjs:resolveGeminiBaseDir]
- `DATA_DIR` is resolved once at module load. It takes the first match in this order:
  1. `SESSION_LENS_DATA_DIR` or legacy `USAGE_MONITOR_DATA_DIR`
  2. `ANTIGRAVITY_EXECUTABLE_DATA_DIR`
  3. `<PLUGIN_ROOT>/.data` in the test runtime
  4. the first existing of `<gemini>/antigravity/sidecar_data/session-lens/panel/data` or `<gemini>/antigravity-cli/sidecar_data/session-lens/panel/data`
  5. the antigravity panel directory (`.../session-lens/panel/data`), if `<gemini>/antigravity` exists
  6. the CLI panel directory (`.../session-lens/panel/data`), if `<gemini>/antigravity-cli` exists
  7. `SESSION_LENS_PLUGIN_DATA` or legacy `USAGE_MONITOR_PLUGIN_DATA`, but only if it contains no unexpanded `${`
  8. `<PLUGIN_ROOT>/.data`

  Steps 4 to 6 come before `SESSION_LENS_PLUGIN_DATA` on purpose. The CLI `statusLine` process is started by `agy` outside `mcp_config.json`, never receives `${PLUGIN_DATA}`, and reads the `settings.json` and `cli-status-snapshot.json` that the MCP server writes, so both processes must derive the same directory from paths alone. On first run outside test mode, if `<DATA_DIR>/settings.json` does not exist, `config.mjs` copies `settings.json` from any legacy `sidecar_data/usage-monitor/` directory without deleting the legacy directory. [config.mjs:resolveDefaultDataDir] [../cli/statusline.mjs:loadFreshestCliStatusSnapshot]
- `PRODUCT_DATA_ROOTS` starts with an optional custom root from `SESSION_LENS_APP_DATA_DIR`, legacy `USAGE_MONITOR_APP_DATA_DIR`, or `ANTIGRAVITY_APP_DATA_DIR`, followed by `<gemini>/antigravity`, `antigravity-cli`, `antigravity-ide`, and `antigravity-idea`. Duplicates are removed (case-insensitively on win32). A custom value with no path separator and no drive prefix is joined under the Gemini base directory. [config.mjs:resolveProductDataRoots] [config.mjs:dedupeDirCandidates]
- Bump `CACHE_SCHEMA_VERSION` when the cached trajectory shape changes. Every cache signature starts with it, so a bump forces a refetch. [config.mjs:CACHE_SCHEMA_VERSION] [local-scanner.mjs:enumerateAndSyncConversations]
- Bump `MEASUREMENT_VERSION` when the timing or sample-filter algorithm changes. Bump `MODEL_IDENTITY_VERSION` when the model-attribution rules change. `normalizeCachedStep` resets derived speed fields (`speedReason: 'legacy_cache'`) and unverified model keys on a version mismatch, and runs `sanitizeCachedStepTools` so cached `tools` never retain arguments or file paths. [trajectory-metrics.mjs:MEASUREMENT_VERSION] [trajectory-metrics.mjs:normalizeCachedStep] [trajectory-metrics.mjs:sanitizeCachedStepTools]
- Settings are always normalized: `loadSettings` runs `normalizeFullSettings`, and saving runs `mergeSettingsPatch(loadSettings(), patch)`. [config.mjs:loadSettings] [api-actions.mjs:executeSettingsAction]
- Test mode is set by `SESSION_LENS_RUNTIME_MODE` or legacy `USAGE_MONITOR_RUNTIME_MODE` (`test` or `production`), or otherwise by `ANTIGRAVITY_LS_ADDRESS === 'test.invalid'`. In test mode, LS discovery returns false, `DATA_DIR` falls back to `<PLUGIN_ROOT>/.data`, and the CLI status snapshot is not written. [runtime-env.mjs:detectInitialTestMode] [ls-discovery.mjs:ensureLsEndpointDiscovered] [config.mjs:resolveDefaultDataDir] [telemetry-builder.mjs:buildTelemetryPayloadInternal]

### Language Server access
- Every RPC is an HTTP POST of JSON to `${baseUrl}/exa.language_server_pb.LanguageServerService/<method>`. The CSRF token goes in the `x-codeium-csrf-token` header: `ls-rpc.mjs` always sends the header, while the loopback HTTPS helper sends it only when the token is non-empty. [ls-rpc.mjs:postLsRpcOnce] [ls-discovery.mjs:postLoopbackHttpsJson]
- `postLoopbackHttpsJson` refuses any URL that is not `https:` on `127.0.0.1`, `localhost`, or `::1`. On that path only, it sets `rejectUnauthorized: false`, caps the response at 32 MiB, and enforces `timeoutMs`. [ls-discovery.mjs:isStrictLoopbackUrl] [ls-discovery.mjs:LOOPBACK_HTTPS_MAX_RESPONSE_BYTES]
- When no requester is set and `node:https` cannot be loaded, `postLoopbackHttpsJson` falls back to global `fetch`, which drops the 32 MiB cap and `rejectUnauthorized: false`. [ls-discovery.mjs:postLoopbackHttpsJson]
- `callLsRpc` retries once after forced rediscovery on a network error or 401/403, but only outside test runtime and only if the address or token changed. [ls-rpc.mjs:callLsRpc]
- The quota summary is cached per account for 60 s, with a 5 s retry cooldown after a failure. A change of account bumps `accountGeneration` and discards results that were already in flight. [ls-rpc.mjs:QUOTA_CACHE_TTL_MS] [ls-rpc.mjs:QUOTA_RETRY_COOLDOWN_MS] [ls-rpc.mjs:getOfficialQuotaSummary]
- Discovery shares one in-flight promise and has a 4 s cooldown. It reads daemon files that match `/^(?:hub|ls)_.*\.json$/i` before process scans. A candidate is accepted only after a `GetUserStatus` handshake on `127.0.0.1:<port>` succeeds within 1500 ms. [ls-discovery.mjs:LS_DISC_COOLDOWN_MS] [ls-discovery.mjs:DAEMON_INFO_FILE_RE] [ls-discovery.mjs:probeLsCandidate]

### Local data readers
- SQLite is opened only with `new DatabaseSync(path, {readOnly: true})` plus `PRAGMA busy_timeout = 1000`. A `SQLITE_BUSY` or `database is locked` error is retried once, and the handle is closed in `finally`. When `node:sqlite` is unavailable, readers return null or `available: false`. [sqlite-client.mjs:withReadOnlySqliteDb] [sqlite-client.mjs:getNodeSqliteDatabaseSync]
- The change signature for a db is `<dbMtime>:<dbSize>|<walMtime>:<walSize>` over `<db>` and `<db>-wal`. The `-shm` file is ignored. [sqlite-client.mjs:computeSqliteWalSig]
- The summary snapshot runs read-only queries on the `conversation_summaries` and `conversation_parents` tables of `<root>/conversation_summaries.db`. It is memoized by the combined db/WAL signature. [cli-sqlite-reader.mjs:readLocalSummarySnapshot]
- `readLocalSqliteTrajectory` reads the `trajectory_meta`, `trajectory_metadata_blob`, `parent_references`, `gen_metadata`, and `steps` tables:
  - `step_payload` is fetched in `IN (...)` chunks of 400, and only for user-input, planner, error, system-message, invoke-subagent, and running-tail steps (the last 16 when `isRunning`).
  - Records cloned from another cascade are filtered out so they are not billed twice.

  [cli-sqlite-reader.mjs:readLocalSqliteTrajectory] [sqlite-client.mjs:SQLITE_IN_CHUNK_SIZE]
- Trajectory sources are tried in this order:
  1. local SQLite (when a `.db` exists and `node:sqlite` is available)
  2. the LS RPC `GetCascadeTrajectory` (5000 ms)
  3. the offline transcript or deep-stats fallback, for local conversations that are not in the summaries

  A partial RPC result (`numTotalSteps` greater than the steps returned) is rejected so that the cached usage is kept. [local-scanner.mjs:enumerateAndSyncConversations] [local-scanner.mjs:loadOfflineTranscriptConversation]
- Sync limits:
  - `MAX_CONCURRENT_RPC`: 4.
  - `LEGACY_MIGRATION_BATCH_SIZE`: 8 per call.
  - `MAX_SUBAGENT_RECONCILE_DEPTH`: 4.
  - Failed-fetch cooldown: 60 s, or 15 s for running or requested conversations. Keys are `cascadeId::signature`.

  [local-scanner.mjs:MAX_CONCURRENT_RPC] [local-scanner.mjs:FAILED_RPC_COOLDOWN_MS] [local-scanner.mjs:ACTIVE_FAILED_RPC_COOLDOWN_MS]
- Conversation IDs are compared lowercased. Subagents and side questions are attached only under an existing root. A conversation counts as running only if its status is RUNNING and it is not parked on `swarm_wait`. [local-scanner.mjs:enumerateAndSyncConversations] [trajectory-metrics.mjs:isParkedOnSwarmWait]

### Caches and persistence
- The trajectory cache is written atomically: to `<file>.<uuid>.tmp` (opened `wx`), then `renameSync` over the target, and the temp file is unlinked in `finally`. Unchanged `steps` arrays reuse the previous file's bytes, matched by array identity plus file stat. Callers must therefore replace a steps array, not mutate it. [trajectory-cache-file.mjs:writeTrajectoryCacheFile] [trajectory-cache-file.mjs:readReusableBytes]
- While sessions are running, saves are throttled to one per `CACHE_RUNNING_SAVE_INTERVAL_MS` (30 s) through an unref'd timer. Otherwise the store saves immediately. `needsSave` is cleared only after a successful save. [trajectory-store.mjs:persistTrajectoryCacheIfNeeded] [trajectory-store.mjs:CACHE_RUNNING_SAVE_INTERVAL_MS]
- On load, the cache is hydrated through `normalizeCachedStep` and `inferCompactionStepModels`. A migrated cache is marked dirty. [trajectory-store.mjs:hydrateTrajectoryCacheObject]
- `clearRuntimeCaches` writes an empty cache first. If that write fails, it returns false and leaves the in-memory memos untouched. [config.mjs:clearRuntimeCaches] [trajectory-store.mjs:createTrajectoryCacheStore]
- Every other `saveJson` target (`settings.json`, `cli-status-snapshot.json`) is replaced atomically through `writeFileAtomicSync`, so the CLI `statusLine` never reads a truncated file. [config.mjs:saveJson] [atomic-file.mjs:writeFileAtomicSync]

### Metrics, pricing, and aggregation
- Speed is `outputTokens / totalDurationSec`, measured end to end from `createdAt` to the finish time. A step is eligible only if it is complete, takes at least 0.5 s, has at least 50 output tokens, and is not a compaction step. [trajectory-metrics.mjs:extractModelSteps] [trajectory-metrics.mjs:speedMetric]
- Catalog rates are USD per 1M tokens. Cost is `input*rate.input + cacheRead*rate.cache + output*rate.output`, all divided by 1e6. An unpriced model returns `null`, never 0, and prices are never borrowed from another model. [model-pricing.mjs:computeStepCost] [model-pricing.mjs:resolveModelCatalogEntry]
- Price phases are half-open `[from, until)` intervals, and the first match wins. Snapshot memos are invalidated by `pricingCatalogRevision` and by `getPricingPhaseEpoch()`. [model-pricing.mjs:resolvePricingAt] [pricing-catalog.mjs:getPricingPhaseEpoch]
- Loading the catalog:
  - Entries are sanitized: rates must be finite numbers in [0, 10000], `short` and `family` are required, and invalid records are dropped.
  - `rebuildActiveCatalog` refills `MODEL_PRICING` and `PLACEHOLDER_MAP` in place, so imported references stay valid.
  - It increments `pricingCatalogRevision` on every call.
  - Entries and price phases with `input === 0` and `output === 0` are rejected. Placeholder entries need a non-empty `modelId` and `label`.
  - `readInstalledPluginVersion` falls back to `'0.0.0'` when `plugin.json` has no valid version.

  [pricing-catalog.mjs:sanitizeCatalogPayload] [pricing-catalog.mjs:rebuildActiveCatalog] [pricing-catalog.mjs:isValidPlaceholderEntry] [pricing-catalog.mjs:readInstalledPluginVersion]
- Quota pools use the canonical keys `Gemini`, `Argon`, `Carbon`, and `Claude & GPT`. A group that matches none of them gets a pool keyed by its group name, its bucket ID, or `Other`. The `Gemini` and `Claude & GPT` pools always exist. A bucket is classified as 5h or weekly from its window or name, falling back to whether it resets within 6 h. [quota-pools.mjs:buildOfficialQuotaPools] [quota-pools.mjs:classifyOfficialBucketWindow]
- Session Health:
  - Transitions are evaluated only when both prompts are at least 10000 tokens.
  - Implicit compaction: a previous prompt of at least 30000 tokens followed by a prompt under 0.78 times that size counts as `compaction` and resets the miss streak.
  - A cache miss is a hit rate below 0.5 together with a retained ratio below 0.75. A hit rate below 0.5 with a retained ratio of at least 0.75 counts as `context_dilution` instead.
  - Miss reasons are assigned by a fixed if-chain: `plan_mode_switch`, `model_switch`, `error_retry`, a 60 s or longer gap (`idle_or_wait_gap` or `active_slow_gap`), `async_wakeup_fast`, then fallback misses split into `prefix_invalidation` (partial mid-prompt cache break with `cacheReadTokens > 0`, or 2+ consecutive unattributed fallback misses, retroactively upgrading the first miss in the streak) and `replica_miss` (isolated 0%-cache miss). `MISS_REASON_PRIORITY` places `prefix_invalidation` before `replica_miss` and is used only to pick the top reason: the highest count wins, and a tie goes to the earlier entry.
  - Status is `degraded`, `warn`, or `healthy`, and findings are capped at 5. Unattributed misses only trigger `warn` (with corresponding findings) at `prefixInvalidation >= 2` (`prefix_invalidation`) or when isolated replica misses reach `>= 3` and `>= 5%` across `>= 10` eligible transitions (`elevated_replica_misses`). `mergeAgentSessionHealths` sums `prefixInvalidation` and `replicaMiss`, mapping legacy `prefixOrReplicaMiss` payloads into `replicaMiss`.

  [session-health.mjs:analyzeSessionHealth] [session-health.mjs:MISS_REASON_PRIORITY] [session-health.mjs:pickTopMissReason] [session-health.mjs:finalizeHealthSummary] [session-health.mjs:mergeAgentSessionHealths]
- The usage week starts Monday 00:00 local time. Quota billing time is `createdAtMs + min(duration, 600 s)`, capped at the current time. A compaction step with no duration settles at the earliest of now, the next step's `createdAt`, and `createdAt + 180 s`. Only the last usage snapshot is memoized. [usage-aggregator.mjs:getStartOfCurrentWeekMs] [usage-aggregator.mjs:resolveStepQuotaBillingMs] [usage-aggregator.mjs:lastUsageSnapshot]

### Telemetry and API
- Full builds are deduplicated in `inFlightRequests` under the key `<convId|__auto__>::<force|normal>::<range>:<start>:<end>`. [telemetry-builder.mjs:buildTelemetryPayload] [config.mjs:inFlightRequests]
- Consumption-presets cold path: when the `consumption-presets` fast path has no valid snapshot, a full build with `range: 'today'` runs first, deduplicated under `<convId|__auto__>::presets-cold`, and the fast path is then retried. [telemetry-builder.mjs:buildTelemetryPayload]
- The settings action always clears `inFlightRequests`, and calls `clearTelemetryBuilderMemo()` only when `weeklyLimitMode`, `weeklyTokenBudget`, or `weeklyCostBudget` changes. The reset action always clears both. [api-actions.mjs:executeSettingsAction] [api-actions.mjs:executeResetSettingsAction]
- Fast paths:
  - They run only when `forceQuotaRefresh` is false.
  - They reuse the last completed snapshot only while the LS address, catalog revision, phase epoch, and weekly-limit settings are unchanged.
  - They have no time-based TTL.

  [telemetry-builder.mjs:resolveValidFastSnapshot] [telemetry-builder.mjs:lastCompletedTelemetrySnapshot]
- `conversations` is capped at 30 entries (`MAX_RECENT_CONVERSATIONS`). The pool sort order is `Gemini`, `Argon`, `Carbon`, `Claude & GPT`. [telemetry-builder.mjs:MAX_RECENT_CONVERSATIONS] [telemetry-builder.mjs:POOL_PRIORITY_ORDER]
- Routing matches the uppercased method and the exact path. A conversation ID that contains `/`, `\`, or `..` is discarded. Telemetry `scope` is limited to `consumption`, `consumption-presets`, and `conversation`. [api-actions.mjs:dispatchBridgeApiRequest] [api-actions.mjs:executeTelemetryAction]

## Side Effects

### Environment variables
- `config.mjs` reads these at module load: `ANTIGRAVITY_GEMINI_DIR`, `SESSION_LENS_DATA_DIR` / `USAGE_MONITOR_DATA_DIR`, `ANTIGRAVITY_EXECUTABLE_DATA_DIR`, `SESSION_LENS_PLUGIN_DATA` / `USAGE_MONITOR_PLUGIN_DATA`, `SESSION_LENS_APP_DATA_DIR` / `USAGE_MONITOR_APP_DATA_DIR`, `ANTIGRAVITY_APP_DATA_DIR`, `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_SERVER_CSRF_TOKEN`. [config.mjs:resolveDefaultDataDir] [config.mjs:CSRF_TOKEN]
- Other modules read `SESSION_LENS_RUNTIME_MODE` / `USAGE_MONITOR_RUNTIME_MODE` and `ANTIGRAVITY_LS_ADDRESS` (`runtime-env.mjs`), `SESSION_LENS_HOST_PPID` / `USAGE_MONITOR_HOST_PPID` (discovery hint PIDs), and `ANTIGRAVITY_CONVERSATION_ID` (per request, when no `conversationId` is given). [runtime-env.mjs:detectInitialTestMode] [ls-discovery.mjs:ensureLsEndpointDiscovered] [api-actions.mjs:executeTelemetryAction]

### Filesystem writes (under `DATA_DIR`, except the Antigravity CLI `settings.json` below)
- `trajectory_usage_cache.json`: atomic temp file plus rename, through `saveJson` and `writeTrajectoryCacheFile`. [config.mjs:saveJson] [trajectory-cache-file.mjs:writeTrajectoryCacheFile]
- `settings.json`: written by the settings and reset actions, atomically through a `<file>.<uuid>.tmp` sibling and a rename. `saveJson` creates the parent directory recursively. [api-actions.mjs:executeSettingsAction] [config.mjs:saveJson] [atomic-file.mjs:writeFileAtomicSync]
- `cli-status-snapshot.json`: written atomically the same way after every full telemetry build, outside test runtime only. [telemetry-builder.mjs:buildTelemetryPayloadInternal] [telemetry-builder.mjs:buildCliStatusSnapshot]
- A crash between the write and the rename can leave a `*.<uuid>.tmp` file behind; nothing cleans it up. [atomic-file.mjs:writeFileAtomicSync] [trajectory-cache-file.mjs:writeTrajectoryCacheFile]
- When a settings save or reset changes the value of `enableCliStatusLine`, `api-actions.mjs` calls `ensureCliStatusLineConfigured` from `../cli/statusline-config.mjs`, which may rewrite the Antigravity CLI `settings.json`. Other setting changes do not call it. [api-actions.mjs:executeSettingsAction] [api-actions.mjs:executeResetSettingsAction]

### Filesystem reads
- Read-only `node:sqlite` access to `<root>/conversation_summaries.db` and per-conversation `<root>/conversations/<uuid>.db` (with its `-wal` stat). [cli-sqlite-reader.mjs:readLocalSummarySnapshot] [cli-sqlite-reader.mjs:readLocalSqliteTrajectory]
- Directory scans of `conversations/` (`<uuid>.db|.pb|.db-wal`), `annotations/<uuid>.pbtxt`, and brain files. The brain files are `brain/<uuid>/.system_generated/logs/transcript.jsonl` (tail reads capped at 96 KiB) and `.../swarm/members.json`. [local-scanner.mjs:discoverLocalConversationFiles] [local-scanner.mjs:readTranscriptTailSteps] [local-scanner.mjs:readSwarmManifestForCascade]
- Each `DEEP_STATS_CACHE_CANDIDATES` `.deep_stats_cache.json`, memoized by a path/mtime/size signature. [local-scanner.mjs:loadExternalDeepStatsCache]
- `<PLUGIN_ROOT>/pricing-catalog.json` and `plugin.json`. Importing `pricing-catalog.mjs` runs `rebuildActiveCatalog()` as a top-level statement, so the catalog is read at load time. `getCloudStatus` checks for `<PLUGIN_ROOT>/.git`. [pricing-catalog.mjs:rebuildActiveCatalog] [pricing-catalog.mjs:getCloudStatus]
- `DAEMON_DIRS` `hub_*.json` / `ls_*.json` files. On linux, `/proc/<pid>/cmdline`, `stat`, `fd/*`, and `net/tcp{,6}`. [ls-discovery.mjs:readHubDaemonCandidates] [ls-discovery.mjs:readLinuxProcListeningPorts]
- `computeRuntimeCodeVersion` stats plugin source files and `mcp/dist/dashboard.html`. [config.mjs:computeRuntimeCodeVersion]

### Network
- POST requests to the LS over HTTP(S). Discovered base URLs are `127.0.0.1`; an `ANTIGRAVITY_LS_ADDRESS` base URL is used as given, with no loopback check. `https:` loopback URLs go through `postLoopbackHttpsJson`; every other URL (plain HTTP, or HTTPS to a non-loopback host) goes through global `fetch` with default TLS verification. [ls-rpc.mjs:postLsRpcOnce] [ls-discovery.mjs:postLoopbackHttpsJson]
- RPC methods used:
  - `GetUserStatus` (every full build, the discovery handshake, and after each quota RPC)
  - `GetAllCascadeTrajectories` (only when local summaries are unavailable)
  - `GetCascadeTrajectory`
  - `RetrieveUserQuotaSummary` (6000 ms)

  [telemetry-builder.mjs:readTelemetrySources] [local-scanner.mjs:enumerateAndSyncConversations] [ls-rpc.mjs:getOfficialQuotaSummary]
- No cloud catalog sync takes place: `cloudSyncState` is in-memory metadata only. [pricing-catalog.mjs:getCloudStatus]

### Child processes
- Discovery runs `execFile` with no shell, `windowsHide`, a 5 s timeout, and a 2 MiB buffer. The commands are:
  - `ps -ax -o pid=,ppid=,command=|args=`
  - `ss -H -lntp` (linux)
  - `lsof -Pan -p <pid> -iTCP -sTCP:LISTEN`
  - `powershell.exe -NoProfile -NonInteractive -Command` with `Get-CimInstance Win32_Process` or `Get-NetTCPConnection` (win32)

  It also sends `process.kill(pid, 0)` liveness probes. [ls-discovery.mjs:execLsDiscoveryCmd] [ls-discovery.mjs:listCandidateOsProcesses] [ls-discovery.mjs:findListeningPortsForPid] [ls-discovery.mjs:defaultIsLsPidAlive]

### Timers, process hooks, and global state
- `trajectory-store.mjs` registers `process.once('exit')` to save every pending store synchronously. Throttled-save timers are unref'd. [trajectory-store.mjs:createTrajectoryCacheStore] [trajectory-store.mjs:persistTrajectoryCacheIfNeeded]
- Loopback HTTPS requests use an unref'd wall-clock timeout. [ls-discovery.mjs:postLoopbackHttpsJson]
- `getNodeSqliteDatabaseSync` temporarily replaces `process.emitWarning` to suppress the SQLite experimental warning. [sqlite-client.mjs:getNodeSqliteDatabaseSync]
- Test seams: a function at `globalThis.DatabaseSync` replaces the `node:sqlite` constructor, and a function at `globalThis.__agLoopbackHttpsRequest` replaces `https.request` (a requester set through `setLoopbackHttpsRequester` takes precedence). [sqlite-client.mjs:getNodeSqliteDatabaseSync] [ls-discovery.mjs:getLoopbackHttpsRequestFn]
- Process-wide mutable state:
  - `lsRuntimeEndpoint` is mutated by discovery.
  - Memos: `localSummaryMemo`, `externalDeepStatsMemo`, the scanner cooldown, live-activity, transcript, and swarm memos, the telemetry assembly cache and last snapshot, the last usage snapshot, and `displayStepsCache`.
  - Cache rebuilds clear all of them through `clearRuntimeCaches`, `clearScannerRuntimeMemos`, `clearTelemetryBuilderMemo`, and `displayStepsCache.clear()`.

  [config.mjs:setLsRuntimeEndpoint] [api-actions.mjs:executeRebuildCacheAction]
- Writes to stderr only through `console.error`. The messages are `Failed writing <path>`, `RetrieveUserQuotaSummary failed`, and `Failed loading trajectory <id>`. [config.mjs:saveJson] [ls-rpc.mjs:getOfficialQuotaSummary] [local-scanner.mjs:enumerateAndSyncConversations]

## Verification
- Run: `pnpm --filter session-lens test`
- Targeted (from `plugins/session-lens`): `node --test tests/backend.test.mjs tests/ls-discovery.test.mjs tests/sqlite-hybrid-and-side-question.test.mjs tests/session-health.test.mjs tests/tool-telemetry.test.mjs tests/speed-metrics.test.mjs tests/quota-pools.test.mjs tests/model-identity.test.mjs tests/step-anomalies.test.mjs tests/swarm-mode.test.mjs`
- Run: `pnpm --filter session-lens typecheck`
