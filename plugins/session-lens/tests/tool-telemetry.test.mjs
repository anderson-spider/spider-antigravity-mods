import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { backendHarness } from './backend-harness.mjs';
import { createMockDom } from './mock-dom.mjs';

import {
  getNodeSqliteDatabaseSync,
  readLocalSqliteTrajectory,
} from '../backend/cli-sqlite-reader.mjs';
import {
  buildStepToolsSig,
  extractModelSteps,
  normalizeCachedStep,
  normalizeMcpServerName,
  resolveNormalizedToolCallName,
  sanitizeCachedStepTools,
} from '../backend/trajectory-metrics.mjs';
import { buildScopedToolBreakdown } from '../backend/usage-aggregator.mjs';
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  DEFAULT_STEP_TABLE_COLUMNS,
  mergeSettingsPatch,
  normalizeFullSettings,
} from '../shared/settings-normalization.mjs';

import { StepTableWidget } from '../ui/dashboard/components/widgets/StepTableWidget.js';
import { I18N_MESSAGES_EN_US } from '../ui/dashboard/i18n/en-US.js';
import { i18nStore } from '../ui/dashboard/i18n/index.js';
import { I18N_MESSAGES_PT_BR } from '../ui/dashboard/i18n/pt-BR.js';
import { summarizeStepTools } from '../ui/dashboard/registries/stepColumnRegistry.js';
import { isEquivalentTelemetry, telemetryStore } from '../ui/dashboard/store/telemetryStore.js';
import { uiStore } from '../ui/dashboard/store/uiStore.js';
import { ConsumptionView } from '../ui/dashboard/views/ConsumptionView.js';
import { StepsDetailView } from '../ui/dashboard/views/StepsDetailView.js';

function encodeVarint(val) {
  let v = BigInt(val);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

function encodeFieldVarint(fieldNum, val) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(val)]);
}

function encodeFieldBytes(fieldNum, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(b.length), b]);
}

function encodeTimestamp(sec, nanos = 0) {
  return Buffer.concat([
    encodeFieldVarint(1, sec),
    ...(nanos ? [encodeFieldVarint(2, nanos)] : []),
  ]);
}

function encodeStepMeta({
  createdSec,
  createdNanos = 0,
  completedSec = 0,
  completedNanos = 0,
  finishedSec = 0,
  finishedNanos = 0,
  stepIndex = 0,
  modelEnumInt = 0,
  inputTokens = 0,
  cacheReadTokens = 0,
  outputTokens = 0,
}) {
  const parts = [encodeFieldBytes(1, encodeTimestamp(createdSec, createdNanos))];
  if (completedSec) parts.push(encodeFieldBytes(8, encodeTimestamp(completedSec, completedNanos)));
  if (finishedSec) parts.push(encodeFieldBytes(7, encodeTimestamp(finishedSec, finishedNanos)));
  if (modelEnumInt || inputTokens || cacheReadTokens || outputTokens) {
    const muParts = [];
    if (modelEnumInt) muParts.push(encodeFieldVarint(1, modelEnumInt));
    if (inputTokens) muParts.push(encodeFieldVarint(2, inputTokens));
    if (outputTokens) muParts.push(encodeFieldVarint(3, outputTokens));
    if (cacheReadTokens) muParts.push(encodeFieldVarint(5, cacheReadTokens));
    muParts.push(encodeFieldVarint(6, 24));
    parts.push(encodeFieldBytes(9, Buffer.concat(muParts)));
  }
  parts.push(encodeFieldBytes(20, encodeFieldVarint(2, stepIndex)));
  return Buffer.concat(parts);
}

function installMockBrowser() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  const prevResizeObs = globalThis.ResizeObserver;
  const { document } = createMockDom();
  globalThis.document = document;
  globalThis.window = {
    innerWidth: 960,
    innerHeight: 720,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.requestAnimationFrame = (fn) => {
    fn();
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  return {
    document,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
      globalThis.ResizeObserver = prevResizeObs;
    },
  };
}

test('normalizeMcpServerName & resolveNormalizedToolCallName handle built-ins, call_mcp_tool, and doubled host namespaces', () => {
  // Server namespace deduplication
  assert.equal(normalizeMcpServerName('gitlab_gitlab'), 'gitlab');
  assert.equal(normalizeMcpServerName('sonarqube_sonarqube'), 'sonarqube');
  assert.equal(normalizeMcpServerName('tailscale_tailscale'), 'tailscale');
  assert.equal(normalizeMcpServerName('mcp_foo_foo'), 'foo');
  assert.equal(normalizeMcpServerName('cloudflare_workers'), 'cloudflare_workers');
  assert.equal(normalizeMcpServerName('github'), 'github');
  assert.equal(normalizeMcpServerName('  GitLab_GitLab  '), 'gitlab');
  assert.equal(normalizeMcpServerName(''), '');

  // Built-in normalization
  assert.equal(resolveNormalizedToolCallName({ name: 'default_api:read_file' }), 'read_file');
  assert.equal(resolveNormalizedToolCallName({ name: 'functions.edit_file' }), 'edit_file');
  assert.equal(resolveNormalizedToolCallName({ name: 'run_command' }), 'run_command');

  // Wrapper call_mcp_tool / mcp_tool with various argument casings
  assert.equal(
    resolveNormalizedToolCallName({
      name: 'default_api:call_mcp_tool',
      argumentsJson: JSON.stringify({
        ServerName: 'gitlab_gitlab',
        ToolName: 'gitlab_mr',
        Arguments: { token: 'glpat-secret', path: '/Users/dev/secret.txt' },
      }),
    }),
    'mcp:gitlab/gitlab_mr'
  );
  assert.equal(
    resolveNormalizedToolCallName({
      name: 'mcp_tool',
      argumentsJson: JSON.stringify({
        server_name: 'sonarqube_sonarqube',
        tool_name: 'get_issues',
      }),
    }),
    'mcp:sonarqube/get_issues'
  );
  assert.equal(
    resolveNormalizedToolCallName({
      name: 'call_mcp_tool',
      argumentsJson: 'not valid json {{{',
    }),
    'call_mcp_tool'
  );

  // Direct MCP naming forms
  assert.equal(
    resolveNormalizedToolCallName({ name: 'mcp__gitlab_gitlab__list_mrs' }),
    'mcp:gitlab/list_mrs'
  );
  assert.equal(
    resolveNormalizedToolCallName({ name: 'mcp__github__create_pr' }),
    'mcp:github/create_pr'
  );
  assert.equal(
    resolveNormalizedToolCallName({ name: 'mcp_tailscale_tailscale_list_devices' }),
    'mcp:tailscale/list_devices'
  );
  assert.equal(
    resolveNormalizedToolCallName({ name: 'mcp_my_srv_my_srv_list_items' }),
    'mcp:my_srv/list_items'
  );
  assert.equal(
    resolveNormalizedToolCallName({ name: 'mcp:sonarqube_sonarqube/quality_gate' }),
    'mcp:sonarqube/quality_gate'
  );
  assert.equal(resolveNormalizedToolCallName({ name: '' }), '');
  assert.equal(resolveNormalizedToolCallName(null), '');
});

test('extractModelSteps captures per-tool duration and status with zero arguments or file paths persisted', () => {
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:00.000Z',
        completedAt: '2026-06-01T10:00:03.000Z',
        generatorModel: 'MODEL_PLACEHOLDER_M35',
        modelUsage: {
          model: 'MODEL_PLACEHOLDER_M35',
          inputTokens: '1200',
          outputTokens: '200',
          cacheReadTokens: '800',
        },
      },
      plannerResponse: {
        response: 'Checking files and MR',
        toolCalls: [
          {
            id: 'tc-1',
            name: 'default_api:read_file',
            argumentsJson: JSON.stringify({ Path: '/Users/alice/private/secrets.env' }),
          },
          {
            id: 'tc-2',
            name: 'default_api:call_mcp_tool',
            argumentsJson: JSON.stringify({
              ServerName: 'gitlab_gitlab',
              ToolName: 'gitlab_mr',
              Arguments: { privateToken: 'glpat-very-secret', mrId: 42 },
            }),
          },
          {
            id: 'tc-3',
            name: 'run_command',
            argumentsJson: JSON.stringify({ CommandLine: 'curl -H "Authorization: Bearer supersecret"' }),
          },
        ],
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_VIEW_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:03.100Z',
        completedAt: '2026-06-01T10:00:03.550Z',
        toolCall: { id: 'tc-1', name: 'default_api:read_file' },
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_MCP_TOOL',
      status: 'CORTEX_STEP_STATUS_ERROR',
      metadata: {
        createdAt: '2026-06-01T10:00:03.600Z',
        completedAt: '2026-06-01T10:00:05.100Z',
        toolCall: { id: 'tc-2', name: 'call_mcp_tool' },
      },
      mcpTool: {
        serverName: 'gitlab_gitlab',
        toolName: 'gitlab_mr',
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_CANCELED',
      metadata: {
        createdAt: '2026-06-01T10:00:05.200Z',
        completedAt: '2026-06-01T10:00:05.450Z',
        toolCall: { id: 'tc-3', name: 'run_command' },
      },
    },
    // Second model step: standalone execution step fallback when plannerResponse.toolCalls is absent
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:10.000Z',
        completedAt: '2026-06-01T10:00:12.000Z',
        generatorModel: 'MODEL_PLACEHOLDER_M35',
        modelUsage: {
          model: 'MODEL_PLACEHOLDER_M35',
          inputTokens: '1500',
          outputTokens: '150',
          cacheReadTokens: '1000',
        },
      },
      plannerResponse: {
        response: 'Fallback execution step only',
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_EDIT_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:12.000Z',
        completedAt: '2026-06-01T10:00:12.200Z',
      },
    },
  ];

  const generatorMetadata = [
    {
      stepIndices: [0],
      chatModel: {
        model: 'MODEL_PLACEHOLDER_M35',
        usage: { inputTokens: 1200, outputTokens: 200, cacheReadTokens: 800 },
        timeToFirstToken: '0.8s',
      },
    },
    {
      stepIndices: [4],
      chatModel: {
        model: 'MODEL_PLACEHOLDER_M35',
        usage: { inputTokens: 1500, outputTokens: 150, cacheReadTokens: 1000 },
        timeToFirstToken: '0.6s',
      },
    },
  ];

  const extracted = extractModelSteps(steps, generatorMetadata);
  assert.equal(extracted.length, 2);

  const firstTools = extracted[0].tools;
  assert.equal(firstTools.length, 3);
  assert.deepEqual(firstTools[0], { name: 'read_file', durationSec: 0.45, status: 'ok' });
  assert.deepEqual(firstTools[1], { name: 'mcp:gitlab/gitlab_mr', durationSec: 1.5, status: 'error' });
  assert.deepEqual(firstTools[2], { name: 'run_command', durationSec: 0.25, status: 'canceled' });

  // Privacy invariant: zero arguments, secrets, or file paths anywhere in serialized step tools
  const serialized = JSON.stringify(extracted[0].tools);
  assert.equal(serialized.includes('secrets.env'), false);
  assert.equal(serialized.includes('/Users/alice'), false);
  assert.equal(serialized.includes('glpat-very-secret'), false);
  assert.equal(serialized.includes('supersecret'), false);
  assert.equal(serialized.includes('argumentsJson'), false);
  for (const t of firstTools) {
    assert.deepEqual(Object.keys(t).sort(), ['durationSec', 'name', 'status']);
  }

  // Fallback execution step without plannerResponse.toolCalls
  assert.deepEqual(extracted[1].tools, [{ name: 'edit_file', durationSec: 0.2, status: 'ok' }]);

  // Sanitization strips injected extra keys from cached tool records
  const sanitized = sanitizeCachedStepTools([
    {
      name: 'default_api:read_file',
      durationSec: 1.2346,
      status: 'error',
      argumentsJson: '{"Path":"/etc/passwd"}',
      filePath: '/etc/passwd',
    },
    { name: 'bad_duration', durationSec: -5, status: 'unknown' },
    { name: '' },
  ]);
  assert.deepEqual(sanitized, [
    { name: 'read_file', durationSec: 1.235, status: 'error' },
    { name: 'bad_duration', durationSec: null, status: 'ok' },
  ]);

  const normStep = normalizeCachedStep({
    stepIndex: 0,
    tools: [{ name: 'edit_file', durationSec: 0.5, status: 'ok', command: 'rm -rf /' }],
  });
  assert.deepEqual(normStep.tools, [{ name: 'edit_file', durationSec: 0.5, status: 'ok' }]);
  assert.equal(
    buildStepToolsSig(firstTools),
    'read_file:0.45:ok,mcp:gitlab/gitlab_mr:1.5:error,run_command:0.25:canceled'
  );
});

test('SQLite reader mcp_only mode resolves call_mcp_tool names while dropping built-in tool arguments', (t) => {
  const DatabaseSync = getNodeSqliteDatabaseSync();
  if (!DatabaseSync) {
    t.skip('node:sqlite is unavailable in this Node runtime');
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), 'session-lens-sqlite-tools-'));
  const cid = '11111111-2222-4333-8444-555555555555';
  const dbPath = join(dir, `${cid}.db`);
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE trajectory_meta (trajectory_id TEXT, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    db.prepare('INSERT INTO trajectory_meta VALUES (?, ?, 1, 1)').run(cid, cid);

    const makeToolCall = (id, name, argsObj) =>
      Buffer.concat([
        encodeFieldBytes(1, id),
        encodeFieldBytes(2, name),
        encodeFieldBytes(3, JSON.stringify(argsObj)),
      ]);

    const baseSec = 1794960000;
    const plannerMeta = encodeStepMeta({
      createdSec: baseSec,
      finishedSec: baseSec + 2,
      stepIndex: 0,
      modelEnumInt: 1035,
      inputTokens: 900,
      cacheReadTokens: 1500,
      outputTokens: 250,
    });
    const plannerPayload = encodeFieldBytes(
      20,
      Buffer.concat([
        encodeFieldBytes(1, 'Inspecting repo and MR'),
        encodeFieldBytes(
          7,
          makeToolCall('tc-read', 'default_api:read_file', {
            Path: '/Users/dev/top-secret/credentials.json',
          })
        ),
        encodeFieldBytes(
          7,
          makeToolCall('tc-mcp', 'default_api:call_mcp_tool', {
            ServerName: 'gitlab_gitlab',
            ToolName: 'gitlab_mr',
            Arguments: { private_token: 'glpat-do-not-store' },
          })
        ),
      ])
    );

    const execReadMeta = encodeStepMeta({
      createdSec: baseSec + 2,
      createdNanos: 100_000_000,
      completedSec: baseSec + 2,
      completedNanos: 400_000_000,
      stepIndex: 1,
    });

    const execMcpMeta = encodeStepMeta({
      createdSec: baseSec + 2,
      createdNanos: 500_000_000,
      completedSec: baseSec + 3,
      completedNanos: 500_000_000,
      stepIndex: 2,
    });

    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)').run(0, 15, 3, plannerMeta, plannerPayload);
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)').run(1, 8, 3, execReadMeta, Buffer.alloc(0));
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)').run(2, 38, 7, execMcpMeta, Buffer.alloc(0));
    db.close();

    const traj = readLocalSqliteTrajectory(dbPath, { keepFullText: false });
    assert.ok(traj);
    assert.equal(traj.steps.length, 3);
    // Built-in tool call arguments must NOT be retained when keepFullText=false
    const tcRead = traj.steps[0].plannerResponse.toolCalls[0];
    assert.equal(tcRead.name, 'default_api:read_file');
    assert.equal(tcRead.argumentsJson, undefined);
    // MCP wrapper call retains argumentsJson only for server/tool resolution
    const tcMcp = traj.steps[0].plannerResponse.toolCalls[1];
    assert.equal(tcMcp.name, 'default_api:call_mcp_tool');
    assert.ok(typeof tcMcp.argumentsJson === 'string' && tcMcp.argumentsJson.includes('gitlab_gitlab'));

    const modelSteps = extractModelSteps(traj.steps, traj.generatorMetadata);
    assert.equal(modelSteps.length, 1);
    assert.deepEqual(modelSteps[0].tools, [
      { name: 'read_file', durationSec: 0.3, status: 'ok' },
      { name: 'mcp:gitlab/gitlab_mr', durationSec: 1, status: 'error' },
    ]);
    assert.equal(JSON.stringify(modelSteps[0].tools).includes('glpat-do-not-store'), false);
    assert.equal(JSON.stringify(modelSteps[0].tools).includes('credentials.json'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildScopedToolBreakdown & backendHarness populate toolBreakdown across all historical ranges and presets', async () => {
  assert.deepEqual(buildScopedToolBreakdown([]), []);

  const nowMs = Date.now();
  const hourMs = 3600 * 1000;
  const dayMs = 24 * hourMs;

  const makeModelStep = (atMs, toolCalls, execSteps) => [
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: new Date(atMs).toISOString(),
        completedAt: new Date(atMs + 2000).toISOString(),
        generatorModel: 'MODEL_PLACEHOLDER_M35',
        modelUsage: {
          model: 'MODEL_PLACEHOLDER_M35',
          inputTokens: '1000',
          outputTokens: '200',
          cacheReadTokens: '400',
        },
      },
      plannerResponse: {
        response: 'Done',
        toolCalls,
      },
    },
    ...execSteps,
  ];

  const recentAt = nowMs - 2 * hourMs;
  const weekAt = nowMs - 5 * dayMs;
  const oldAt = nowMs - 20 * dayMs;

  const recentStepsRaw = [
    ...makeModelStep(
      recentAt,
      [
        { id: 'r1', name: 'default_api:read_file', argumentsJson: '{"Path":"/tmp/a.txt"}' },
        { id: 'r2', name: 'default_api:read_file', argumentsJson: '{"Path":"/tmp/b.txt"}' },
        {
          id: 'r3',
          name: 'call_mcp_tool',
          argumentsJson: JSON.stringify({ ServerName: 'gitlab_gitlab', ToolName: 'gitlab_mr' }),
        },
      ],
      [
        {
          type: 'CORTEX_STEP_TYPE_VIEW_FILE',
          status: 'CORTEX_STEP_STATUS_DONE',
          metadata: {
            createdAt: new Date(recentAt + 2000).toISOString(),
            completedAt: new Date(recentAt + 2200).toISOString(),
            toolCall: { id: 'r1', name: 'read_file' },
          },
        },
        {
          type: 'CORTEX_STEP_TYPE_VIEW_FILE',
          status: 'CORTEX_STEP_STATUS_DONE',
          metadata: {
            createdAt: new Date(recentAt + 2200).toISOString(),
            completedAt: new Date(recentAt + 2600).toISOString(),
            toolCall: { id: 'r2', name: 'read_file' },
          },
        },
        {
          type: 'CORTEX_STEP_TYPE_MCP_TOOL',
          status: 'CORTEX_STEP_STATUS_ERROR',
          metadata: {
            createdAt: new Date(recentAt + 2600).toISOString(),
            completedAt: new Date(recentAt + 4600).toISOString(),
            toolCall: { id: 'r3', name: 'call_mcp_tool' },
          },
        },
      ]
    ),
    ...makeModelStep(
      recentAt + 10_000,
      [{ id: 'r4', name: 'edit_file' }],
      [
        {
          type: 'CORTEX_STEP_TYPE_EDIT_FILE',
          status: 'CORTEX_STEP_STATUS_CANCELED',
          metadata: {
            createdAt: new Date(recentAt + 12_000).toISOString(),
            completedAt: new Date(recentAt + 12_500).toISOString(),
            toolCall: { id: 'r4', name: 'edit_file' },
          },
        },
      ]
    ),
  ];

  const weekStepsRaw = makeModelStep(
    weekAt,
    [{ id: 'w1', name: 'run_command' }],
    [
      {
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: {
          createdAt: new Date(weekAt + 2000).toISOString(),
          completedAt: new Date(weekAt + 5000).toISOString(),
          toolCall: { id: 'w1', name: 'run_command' },
        },
      },
    ]
  );

  const oldStepsRaw = makeModelStep(
    oldAt,
    [
      {
        id: 'o1',
        name: 'mcp__sonarqube_sonarqube__issues',
      },
    ],
    [
      {
        type: 'CORTEX_STEP_TYPE_MCP_TOOL',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: {
          createdAt: new Date(oldAt + 2000).toISOString(),
          completedAt: new Date(oldAt + 3200).toISOString(),
          toolCall: { id: 'o1', name: 'mcp__sonarqube_sonarqube__issues' },
        },
      },
    ]
  );

  const h = backendHarness({
    summaries: {
      'conv-recent': {
        stepCount: recentStepsRaw.length,
        lastModifiedTime: new Date(recentAt + 15_000).toISOString(),
        status: 'IDLE',
      },
      'conv-week': {
        stepCount: weekStepsRaw.length,
        lastModifiedTime: new Date(weekAt + 6000).toISOString(),
        status: 'IDLE',
      },
      'conv-old': {
        stepCount: oldStepsRaw.length,
        lastModifiedTime: new Date(oldAt + 4000).toISOString(),
        status: 'IDLE',
      },
    },
    trajectories: {
      'conv-recent': { trajectory: { steps: recentStepsRaw, generatorMetadata: [] } },
      'conv-week': { trajectory: { steps: weekStepsRaw, generatorMetadata: [] } },
      'conv-old': { trajectory: { steps: oldStepsRaw, generatorMetadata: [] } },
    },
  });

  // 1. Full telemetry payload for active recent conversation
  const payload = await h.buildTelemetryPayloadInternal('conv-recent', { consumptionRange: 'all' });
  assert.ok(Array.isArray(payload.activeConversation.recentSteps[0].tools));
  assert.ok(Array.isArray(payload.activeConversation.toolBreakdown));
  const sessionTools = payload.activeConversation.toolBreakdown;
  assert.equal(sessionTools[0].name, 'read_file');
  assert.equal(sessionTools[0].calls, 2);
  assert.equal(sessionTools[0].sharePct, 50);
  assert.equal(sessionTools[0].totalDurationSec, 0.6);
  assert.equal(sessionTools[0].avgDurationSec, 0.3);
  assert.equal(sessionTools[0].isMcp, false);

  const gitlabRow = sessionTools.find((t) => t.name === 'mcp:gitlab/gitlab_mr');
  assert.ok(gitlabRow);
  assert.equal(gitlabRow.isMcp, true);
  assert.equal(gitlabRow.errorCount, 1);
  assert.equal(gitlabRow.canceledCount, 0);

  const editRow = sessionTools.find((t) => t.name === 'edit_file');
  assert.ok(editRow);
  assert.equal(editRow.canceledCount, 1);

  // 2. Display-projected telemetry preserves step tools & toolsSig cleanly
  const displayRes = await h.executeTelemetryAction({
    conversationId: 'conv-recent',
    stepDetails: 'display',
  });
  const displayPayload = JSON.parse(displayRes.body);
  assert.ok(Array.isArray(displayPayload.activeConversation.recentSteps[0].tools));
  assert.ok(typeof displayPayload.activeConversation.recentSteps[0].toolsSig === 'string');

  // 3. All historical ranges expose toolBreakdown via consumption-presets and individual range queries
  const presetsRes = await h.executeTelemetryAction({
    conversationId: 'conv-recent',
    scope: 'consumption-presets',
  });
  const presetsPayload = JSON.parse(presetsRes.body);
  for (const key of ['cycle', 'today', '24h', '7d', '14d', '30d', 'all']) {
    assert.ok(
      Array.isArray(presetsPayload.ranges[key].toolBreakdown),
      `preset ${key} must include toolBreakdown`
    );
  }
  assert.equal(presetsPayload.ranges['24h'].toolBreakdown[0].name, 'read_file');
  assert.equal(presetsPayload.ranges['24h'].toolBreakdown[0].calls, 2);
  assert.equal(
    presetsPayload.ranges['7d'].toolBreakdown.find((t) => t.name === 'run_command')?.calls,
    1
  );
  assert.equal(
    presetsPayload.ranges['7d'].toolBreakdown.find((t) => t.name === 'mcp:sonarqube/issues'),
    undefined
  );
  assert.equal(
    presetsPayload.ranges['30d'].toolBreakdown.find((t) => t.name === 'mcp:sonarqube/issues')?.calls,
    1
  );

  // 4. Custom date range query filters toolBreakdown cleanly
  const customRes = await h.executeTelemetryAction({
    conversationId: 'conv-recent',
    scope: 'consumption',
    range: 'custom',
    startMs: nowMs - 25 * dayMs,
    endMs: nowMs - 10 * dayMs,
  });
  const customPayload = JSON.parse(customRes.body);
  assert.equal(customPayload.toolBreakdown.length, 1);
  assert.equal(customPayload.toolBreakdown[0].name, 'mcp:sonarqube/issues');
});

test('settingsSchemaVersion v2->v3 one-time migration inserts tools after model and respects v3 removal', () => {
  assert.equal(CURRENT_SETTINGS_SCHEMA_VERSION, 3);
  assert.equal(DEFAULT_STEP_TABLE_COLUMNS.indexOf('tools'), DEFAULT_STEP_TABLE_COLUMNS.indexOf('model') + 1);

  // v2 settings without tools -> inserted right after model
  const migratedFromV2 = normalizeFullSettings({
    settingsSchemaVersion: 2,
    stepTableColumns: ['step', 'model', 'tps', 'ttft', 'cost'],
  });
  assert.equal(migratedFromV2.settingsSchemaVersion, 3);
  assert.deepEqual(migratedFromV2.stepTableColumns, ['step', 'model', 'tools', 'tps', 'ttft', 'cost']);

  // v2 settings without model -> inserted right after step
  const migratedNoModel = normalizeFullSettings({
    settingsSchemaVersion: 2,
    stepTableColumns: ['step', 'tps', 'cost'],
  });
  assert.deepEqual(migratedNoModel.stepTableColumns, ['step', 'tools', 'tps', 'cost']);

  // v3 user explicitly removes tools -> stays removed across patch and reload
  const removedInV3 = mergeSettingsPatch(migratedFromV2, {
    stepTableColumns: ['step', 'model', 'tps', 'ttft', 'cost'],
  });
  assert.equal(removedInV3.settingsSchemaVersion, 3);
  assert.deepEqual(removedInV3.stepTableColumns, ['step', 'model', 'tps', 'ttft', 'cost']);
  const reloadedV3 = normalizeFullSettings(removedInV3);
  assert.deepEqual(reloadedV3.stepTableColumns, ['step', 'model', 'tps', 'ttft', 'cost']);
});

test('summarizeStepTools & StepTableWidget render compact tools cell, error badge, and detailed hover tooltip', () => {
  const env = installMockBrowser();
  const widget = StepTableWidget({ standalone: true });
  try {
    i18nStore.setState({ locale: 'en-US' });

    // Pure summary helper
    assert.equal(summarizeStepTools([]).isEmpty, true);
    assert.equal(summarizeStepTools([]).compactText, '—');

    const summary = summarizeStepTools([
      { name: 'read_file', durationSec: 0.2, status: 'ok' },
      { name: 'read_file', durationSec: 0.3, status: 'ok' },
      { name: 'read_file', durationSec: 0.1, status: 'ok' },
      { name: 'edit_file', durationSec: 0.4, status: 'ok' },
      { name: 'mcp:gitlab/gitlab_mr', durationSec: 1.5, status: 'error' },
    ]);
    assert.equal(summary.isEmpty, false);
    assert.equal(summary.compactText, 'read_file ×3, edit_file +1');
    assert.equal(summary.errorCount, 1);
    assert.equal(summary.canceledCount, 0);
    assert.equal(summary.groups.length, 3);

    const steps = [
      {
        stepIndex: 3,
        modelShort: '3-pro',
        modelLabel: 'Gemini 3 Pro',
        tokPerSec: 80,
        ttftSec: 1.2,
        tools: [
          { name: 'read_file', durationSec: 0.2, status: 'ok' },
          { name: 'read_file', durationSec: 0.3, status: 'ok' },
          { name: 'read_file', durationSec: 0.1, status: 'ok' },
          { name: 'edit_file', durationSec: 0.4, status: 'ok' },
          { name: 'mcp:gitlab/gitlab_mr', durationSec: 1.5, status: 'error' },
        ],
      },
      {
        stepIndex: 2,
        modelShort: '3-pro',
        modelLabel: 'Gemini 3 Pro',
        tokPerSec: 90,
        ttftSec: 1.0,
        tools: [],
      },
    ];

    const colKeys = ['step', 'model', 'tools', 'tps'];
    widget.refs.renderStepTable(steps, 'cid-tools', colKeys, 'en-US', {
      hasSubagents: false,
      showStepAgentBadge: false,
      showStepTurnRail: false,
    });

    const rows = widget.refs.stepsTbody.children;
    assert.equal(rows.length, 2);

    // Row 0: compact text + error indicator + detailed tooltip with durations and status
    const toolsCell0 = rows[0].children[2];
    assert.equal(toolsCell0.querySelector('.step-tools-text').textContent, 'read_file ×3, edit_file +1');
    const statusBadge0 = toolsCell0.querySelector('.step-tool-status-badge');
    assert.equal(statusBadge0.hasAttribute('hidden'), false);
    assert.equal(statusBadge0.classList.contains('is-error'), true);
    const tooltip = toolsCell0.getAttribute('title');
    assert.match(tooltip, /read_file ×3/);
    assert.match(tooltip, /200ms, 300ms, 100ms/);
    assert.match(tooltip, /total 600ms/);
    assert.match(tooltip, /mcp:gitlab\/gitlab_mr/);
    assert.match(tooltip, /1\.50s/);
    assert.match(tooltip, /error/i);

    // Row 1: empty tools shows "—" and hides status badge
    const toolsCell1 = rows[1].children[2];
    assert.equal(toolsCell1.querySelector('.step-tools-text').textContent, '—');
    assert.equal(toolsCell1.querySelector('.step-tool-status-badge').hasAttribute('hidden'), true);
  } finally {
    widget.destroy();
    env.restore();
  }
});

test('StepsDetailView multi-select tool filter & By Tool analytics card + ConsumptionView Top Tools card work in en-US and pt-BR', async () => {
  const env = installMockBrowser();
  const prevUi = uiStore.getState();
  const prevTel = telemetryStore.getState();
  let stepsView = null;
  let consView = null;
  try {
    i18nStore.setState({ locale: 'pt-BR' });
    stepsView = StepsDetailView();
    consView = ConsumptionView();

    const recentSteps = [
      {
        stepIndex: 2,
        createdAtMs: 1794960200000,
        modelLabel: 'Gemini 3 Pro',
        modelShort: '3-pro',
        tokPerSec: 80,
        ttftSec: 1.0,
        inputTokens: 1000,
        cacheReadTokens: 2000,
        outputTokens: 250,
        totalTokens: 3250,
        costUsd: 0.01,
        tools: [
          { name: 'mcp:gitlab/gitlab_mr', durationSec: 2.5, status: 'error' },
        ],
        toolsSig: 'mcp:gitlab/gitlab_mr:error:2.5',
      },
      {
        stepIndex: 1,
        createdAtMs: 1794960100000,
        modelLabel: 'Gemini 3 Pro',
        modelShort: '3-pro',
        tokPerSec: 95,
        ttftSec: 0.8,
        inputTokens: 900,
        cacheReadTokens: 1800,
        outputTokens: 200,
        totalTokens: 2900,
        costUsd: 0.008,
        tools: [
          { name: 'read_file', durationSec: 0.2, status: 'ok' },
          { name: 'read_file', durationSec: 0.3, status: 'ok' },
        ],
        toolsSig: 'read_file:ok:0.2|read_file:ok:0.3',
      },
    ];

    const toolBreakdown = buildScopedToolBreakdown(recentSteps);

    const telemetry = {
      activeConversationId: 'cid-tool-ui',
      consumptionRange: '7d',
      settings: normalizeFullSettings({}),
      activeConversation: {
        cascadeId: 'cid-tool-ui',
        title: 'Tool Telemetry Session',
        recentSteps,
        modelBreakdown: [],
        toolBreakdown,
      },
      toolBreakdown,
      consumption: {
        '7d': {
          totalTokens: 6150,
          totalInputTokens: 1900,
          totalOutputTokens: 450,
          totalCacheReadTokens: 3800,
          totalCostUsd: 0.018,
          stepCount: 2,
          conversationCount: 1,
          modelBreakdown: [],
          toolBreakdown,
        },
      },
    };

    uiStore.setState({
      ...prevUi,
      monitorVisible: true,
      activeView: 'steps',
      stepsSubTab: 'models',
      selectedAgentScope: 'all',
    });
    telemetryStore.setState({ telemetry, consumptionRange: '7d' });
    await Promise.resolve();

    // Steps > Analytics "Resumo por Tool" card renders both tools sorted by calls (read_file first: 2 calls vs 1)
    const toolCards = stepsView.el.querySelectorAll('.stool-card');
    assert.equal(toolCards.length, 2);
    assert.equal(toolCards[0].querySelector('.stool-name').textContent, 'read_file');
    assert.equal(toolCards[1].querySelector('.stool-name').textContent, 'mcp:gitlab/gitlab_mr');

    const triggerClick = (el) => {
      const ev = { type: 'click', target: el, stopPropagation() {}, preventDefault() {} };
      if (typeof el.onclick === 'function') el.onclick(ev);
      else if (typeof el.dispatchEvent === 'function') el.dispatchEvent(ev);
    };

    // Switch Steps By Tool sort to Time -> mcp:gitlab/gitlab_mr (2.5s) moves ahead of read_file (0.5s)
    const sortButtons = stepsView.el.querySelectorAll('.stool-section .seg-btn');
    assert.equal(sortButtons.length, 2, 'By Tool card must expose Calls | Time segmented control');
    triggerClick(sortButtons[1]);
    await Promise.resolve();
    const reorderedCards = stepsView.el.querySelectorAll('.stool-card');
    assert.equal(reorderedCards[0].querySelector('.stool-name').textContent, 'mcp:gitlab/gitlab_mr');

    // Clicking a tool card switches to Steps table subtab and filters Steps table to only steps using that tool
    triggerClick(reorderedCards[0]);
    await Promise.resolve();
    assert.equal(uiStore.getState().stepsSubTab, 'steps');
    const visibleStepRows = stepsView.el.querySelectorAll('tbody tr');
    assert.equal(visibleStepRows.length, 1);
    assert.match(visibleStepRows[0].children[2].textContent, /mcp:gitlab\/gitlab_mr/);

    // Consumption "Principais Tools" card renders historical toolBreakdown and sorts by Calls | Time
    uiStore.setState({ ...uiStore.getState(), activeView: 'consumption' });
    await Promise.resolve();
    const consToolNames = () =>
      consView.refs.toolsListEl
        .querySelectorAll('.cons-tool-row .cons-row-title-text')
        .map((el) => el.textContent);
    assert.deepEqual(consToolNames(), ['read_file', 'mcp:gitlab/gitlab_mr']);

    const consSortButtons = consView.refs.toolsSortSwitch.el.querySelectorAll('.seg-btn');
    assert.equal(consSortButtons.length, 2, 'Top Tools card must expose Calls | Time segmented control');
    triggerClick(consSortButtons[1]);
    await Promise.resolve();
    assert.deepEqual(consToolNames(), ['mcp:gitlab/gitlab_mr', 'read_file']);

    // telemetryStore equivalence detects toolsSig and toolBreakdown changes
    const cloneSame = structuredClone(telemetry);
    assert.equal(isEquivalentTelemetry(telemetry, cloneSame), true);
    const cloneDiffSig = structuredClone(telemetry);
    cloneDiffSig.activeConversation.recentSteps[0].toolsSig = 'edit_file:ok:0.1';
    assert.equal(isEquivalentTelemetry(telemetry, cloneDiffSig), false);
    const cloneDiffBreakdown = structuredClone(telemetry);
    cloneDiffBreakdown.toolBreakdown[0].calls = 99;
    assert.equal(isEquivalentTelemetry(telemetry, cloneDiffBreakdown), false);

    // Bilingual en-US & pt-BR branding, credits, and tool telemetry strings
    for (const [label, dict] of [
      ['en-US', I18N_MESSAGES_EN_US],
      ['pt-BR', I18N_MESSAGES_PT_BR],
    ]) {
      assert.match(dict['capsule.ariaMonitor'], /Session Lens/, `${label} must brand as Session Lens`);
      assert.match(dict['settings.oth.aboutLicense'], /GPL-3\.0/, `${label} must mention GPL-3.0`);
      assert.match(dict['settings.oth.aboutUpstream'], /yuhuan-dev\/antigravity-usage-monitor/, `${label} must credit upstream`);
      assert.match(dict['settings.oth.aboutUpstream'], /INK-Q\/agy-fast/, `${label} must credit agy-fast`);
      assert.ok(dict['stepCol.tools.th'], `${label} missing stepCol.tools.th`);
      assert.ok(dict['steps.allTools'], `${label} missing steps.allTools`);
      assert.ok(dict['steps.toolsTitle'], `${label} missing steps.toolsTitle`);
      assert.ok(dict['cons.topTools'], `${label} missing cons.topTools`);
    }
  } finally {
    stepsView?.destroy();
    consView?.destroy();
    telemetryStore.setState(prevTel);
    uiStore.setState(prevUi);
    env.restore();
  }
});

test('SQLite mcp_only resolves >8 KiB call_mcp_tool payloads (Arguments first) without retaining sensitive Arguments', (t) => {
  const DatabaseSync = getNodeSqliteDatabaseSync();
  if (!DatabaseSync) {
    t.skip('node:sqlite is unavailable in this Node runtime');
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), 'session-lens-sqlite-large-mcp-'));
  const cid = '22222222-2222-4222-8222-222222222222';
  const dbPath = join(dir, `${cid}.db`);
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE trajectory_meta (trajectory_id TEXT, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    db.prepare('INSERT INTO trajectory_meta VALUES (?, ?, 1, 1)').run(cid, cid);

    const largeArgsJson = JSON.stringify({
      Arguments: { body: 'x'.repeat(12_000), privateToken: 'glpat-must-never-leak' },
      ServerName: 'gitlab_gitlab',
      ToolName: 'gitlab_mr',
    });
    assert.ok(Buffer.byteLength(largeArgsJson, 'utf8') > 8192);

    const tcBuf = Buffer.concat([
      encodeFieldBytes(1, 'tc-big'),
      encodeFieldBytes(2, 'default_api:call_mcp_tool'),
      encodeFieldBytes(3, largeArgsJson),
    ]);
    const plannerPayload = encodeFieldBytes(
      20,
      Buffer.concat([encodeFieldBytes(1, 'Posting MR note'), encodeFieldBytes(7, tcBuf)])
    );
    const baseSec = 1794960000;
    const plannerMeta = encodeStepMeta({
      createdSec: baseSec,
      finishedSec: baseSec + 2,
      stepIndex: 0,
      modelEnumInt: 1035,
      inputTokens: 500,
      outputTokens: 100,
    });
    db.prepare('INSERT INTO steps VALUES (0, 15, 3, ?, ?)').run(plannerMeta, plannerPayload);
    db.close();

    const traj = readLocalSqliteTrajectory(dbPath, { isRunning: false });
    assert.ok(traj);
    const tc = traj.steps[0].plannerResponse.toolCalls[0];
    assert.equal(tc.argumentsJson.includes('glpat-must-never-leak'), false);
    assert.equal(tc.argumentsJson.includes('xxxx'), false);

    const extracted = extractModelSteps(traj.steps, traj.generatorMetadata);
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0].tools[0].name, 'mcp:gitlab/gitlab_mr');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extractModelSteps handles out-of-order parallel MCP calls without IDs, usage-less planner boundaries, and standalone toolStageSec', () => {
  // 1. Out-of-order parallel call_mcp_tool without IDs
  const parallelSteps = [
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:00.000Z',
        completedAt: '2026-06-01T10:00:02.000Z',
        modelUsage: { model: 'MODEL_PLACEHOLDER_M35', inputTokens: '100', outputTokens: '50', cacheReadTokens: '0' },
      },
      plannerResponse: {
        toolCalls: [
          { name: 'call_mcp_tool', argumentsJson: JSON.stringify({ ServerName: 'gitlab_gitlab', ToolName: 'gitlab_mr' }) },
          { name: 'call_mcp_tool', argumentsJson: JSON.stringify({ ServerName: 'sonarqube_sonarqube', ToolName: 'issues' }) },
        ],
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_MCP_TOOL',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-06-01T10:00:02.000Z', completedAt: '2026-06-01T10:00:02.400Z', toolCall: { name: 'call_mcp_tool' } },
      mcpTool: { serverName: 'sonarqube_sonarqube', toolName: 'issues' },
    },
    {
      type: 'CORTEX_STEP_TYPE_MCP_TOOL',
      status: 'CORTEX_STEP_STATUS_ERROR',
      metadata: { createdAt: '2026-06-01T10:00:02.000Z', completedAt: '2026-06-01T10:00:04.100Z', toolCall: { name: 'call_mcp_tool' } },
      mcpTool: { serverName: 'gitlab_gitlab', toolName: 'gitlab_mr' },
    },
  ];
  const [mParallel] = extractModelSteps(parallelSteps);
  assert.deepEqual(mParallel.tools, [
    { name: 'mcp:gitlab/gitlab_mr', durationSec: 2.1, status: 'error' },
    { name: 'mcp:sonarqube/issues', durationSec: 0.4, status: 'ok' },
  ]);

  // 2. Usage-less streaming PLANNER_RESPONSE ends intermediate scan and preserves view_file <-> VIEW_FILE duration
  const boundarySteps = [
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:00.000Z',
        completedAt: '2026-06-01T10:00:02.000Z',
        modelUsage: { model: 'MODEL_PLACEHOLDER_M35', inputTokens: '100', outputTokens: '50', cacheReadTokens: '0' },
      },
      plannerResponse: { toolCalls: [{ name: 'view_file' }] },
    },
    {
      type: 'CORTEX_STEP_TYPE_VIEW_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-06-01T10:00:02.000Z', completedAt: '2026-06-01T10:00:02.500Z' },
    },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_GENERATING',
      metadata: { createdAt: '2026-06-01T10:00:03.000Z' },
    },
  ];
  const [mBoundary] = extractModelSteps(boundarySteps);
  assert.deepEqual(mBoundary.tools, [{ name: 'view_file', durationSec: 0.5, status: 'ok' }]);

  // 3. Standalone execution step without plannerResponse.toolCalls still computes toolStageSec
  const standaloneSteps = [
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-06-01T10:00:00.000Z',
        completedAt: '2026-06-01T10:00:02.000Z',
        modelUsage: { model: 'MODEL_PLACEHOLDER_M35', inputTokens: '100', outputTokens: '50', cacheReadTokens: '0' },
      },
      plannerResponse: { response: 'Done' },
    },
    {
      type: 'CORTEX_STEP_TYPE_EDIT_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-06-01T10:00:02.000Z', completedAt: '2026-06-01T10:00:03.200Z' },
    },
  ];
  const [mStandalone] = extractModelSteps(standaloneSteps);
  assert.equal(mStandalone.toolCallCount, 1);
  assert.equal(mStandalone.toolStageSec, 1.2);
});

test('api-actions display stepRevision keeps stepsUnchanged=true on rebuilt identical steps and invalidates when tool status changes', async () => {
  const t1 = '2026-06-01T10:00:05.000Z';
  const t2 = '2026-06-01T10:00:06.000Z';
  const t3 = '2026-06-01T10:00:07.000Z';
  const baseTraj = {
    trajectory: {
      steps: [
        {
          type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
          status: 'CORTEX_STEP_STATUS_DONE',
          metadata: {
            createdAt: '2026-06-01T10:00:00.000Z',
            completedAt: t1,
            generatorModel: 'MODEL_PLACEHOLDER_M35',
            modelUsage: { model: 'MODEL_PLACEHOLDER_M35', inputTokens: '1000', outputTokens: '200', cacheReadTokens: '500' },
          },
          plannerResponse: {
            response: 'ok',
            toolCalls: [{ id: 'tc1', name: 'default_api:read_file' }],
          },
        },
        {
          type: 'CORTEX_STEP_TYPE_VIEW_FILE',
          status: 'CORTEX_STEP_STATUS_DONE',
          metadata: {
            createdAt: '2026-06-01T10:00:05.000Z',
            completedAt: '2026-06-01T10:00:05.300Z',
            toolCall: { id: 'tc1', name: 'default_api:read_file' },
          },
        },
      ],
      generatorMetadata: [{ stepIndices: [0], chatModel: { model: 'MODEL_PLACEHOLDER_M35', timeToFirstToken: '0.5s' } }],
    },
  };
  const h = backendHarness({
    trajectories: { c1: structuredClone(baseTraj) },
    summaries: { c1: { stepCount: 2, lastModifiedTime: t1, status: 'CASCADE_RUN_STATUS_RUNNING' } },
  });
  const first = JSON.parse(
    (await h.executeTelemetryAction({ conversationId: 'c1', stepDetails: 'display', stepRevision: '' })).body
  );
  assert.equal(first.stepsUnchanged, false);

  // Re-poll with bumped lastModifiedTime and cloned trajectory (forces WeakRef miss & haveSameDisplaySteps check)
  h.state.summaries.c1.lastModifiedTime = t2;
  h.state.trajectories.c1 = structuredClone(baseTraj);
  const second = JSON.parse(
    (await h.executeTelemetryAction({ conversationId: 'c1', stepDetails: 'display', stepRevision: first.stepRevision })).body
  );
  assert.equal(second.stepsUnchanged, true);
  assert.equal(second.stepRevision, first.stepRevision);
  assert.equal(second.activeConversation.recentSteps, undefined);

  // Mutate tool status -> toolsSig changes -> must invalidate stepRevision
  const mutated = structuredClone(baseTraj);
  mutated.trajectory.steps[1].status = 'CORTEX_STEP_STATUS_ERROR';
  h.state.summaries.c1.lastModifiedTime = t3;
  h.state.trajectories.c1 = mutated;
  const third = JSON.parse(
    (await h.executeTelemetryAction({ conversationId: 'c1', stepDetails: 'display', stepRevision: first.stepRevision })).body
  );
  assert.equal(third.stepsUnchanged, false);
  assert.notEqual(third.stepRevision, first.stepRevision);
  assert.equal(third.activeConversation.recentSteps[0].tools[0].status, 'error');
});

test('StepsDetailView cross-filter clicks reset conflicting model/tool filters and untimed tools render 0% bar in Time sort', async () => {
  const env = installMockBrowser();
  const prevUi = uiStore.getState();
  const prevTel = telemetryStore.getState();
  let stepsView = null;
  let consView = null;
  const triggerClick = (el) => {
    const ev = { type: 'click', target: el, stopPropagation() {}, preventDefault() {} };
    if (typeof el.onclick === 'function') el.onclick(ev);
    else el.dispatchEvent?.(ev);
  };
  try {
    i18nStore.setState({ locale: 'en-US' });
    uiStore.setState({ ...prevUi, monitorVisible: true, activeView: 'steps', stepsSubTab: 'steps', selectedAgentScope: 'all' });
    stepsView = StepsDetailView();
    consView = ConsumptionView();

    const now = Date.now();
    const recentSteps = [
      {
        stepIndex: 0,
        createdAtMs: now - 3000,
        modelKey: 'M1',
        modelShort: 'ModelA',
        modelLabel: 'ModelA',
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        contextTokens: 150,
        costUsd: 0.01,
        tools: [{ name: 'read_file', durationSec: 0.2, status: 'ok' }],
        toolsSig: 'read_file:0.2:ok',
      },
      {
        stepIndex: 1,
        createdAtMs: now - 2000,
        modelKey: 'M2',
        modelShort: 'ModelB',
        modelLabel: 'ModelB',
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        contextTokens: 150,
        costUsd: 0.01,
        tools: [{ name: 'run_command', durationSec: null, status: 'ok' }],
        toolsSig: 'run_command::ok',
        anomaly: {
          count: 1,
          primaryKind: 'rate_limit',
          severity: 'danger',
          totalDelaySec: 1,
          kinds: { rate_limit: 1 },
          events: [{ attempt: 1, kind: 'rate_limit', delaySec: 1, message: '429' }],
        },
        anomalySig: 'rate_limit:1:danger:1:rate_limit=1',
      },
    ];
    const toolBreakdown = buildScopedToolBreakdown(recentSteps);
    telemetryStore.setState({
      selectedTimeRange: '7d',
      telemetry: {
        activeConversation: {
          cascadeId: 'conv-cross-filter',
          stepCount: 2,
          recentSteps,
          modelBreakdown: [
            { label: 'ModelA', shortName: 'ModelA', calls: 1, inputTokens: 100, cacheReadTokens: 0, outputTokens: 50, totalTokens: 150, costUsd: 0.01 },
            { label: 'ModelB', shortName: 'ModelB', calls: 1, inputTokens: 100, cacheReadTokens: 0, outputTokens: 50, totalTokens: 150, costUsd: 0.01, anomalySteps: 1, anomalyCount: 1, anomalyDangerCount: 1, anomalyTotalDelaySec: 1, anomalyByKind: { rate_limit: 1 } },
          ],
          toolBreakdown,
          agents: [],
        },
        toolBreakdown,
        consumption: { selectedRange: { key: '7d', startMs: now - 86_400_000, endMs: now }, account: { totalTokens: 300, calls: 2 } },
        settings: normalizeFullSettings({}),
      },
    });
    await Promise.resolve();

    // Filter Steps by ModelA, then click run_command (only on ModelB) in Analytics -> must reset model filter & show 1 row
    triggerClick(stepsView.refs.stepsModelSelect.el.querySelector('.select-trigger'));
    const modelAOpt = stepsView.refs.stepsModelSelect.el
      .querySelectorAll('.select-option')
      .find((b) => b.querySelector('.select-option-text')?.textContent === 'ModelA');
    triggerClick(modelAOpt);
    await Promise.resolve();

    uiStore.setState({ stepsSubTab: 'models' });
    await Promise.resolve();
    const runCmdCard = stepsView.refs.toolsListEl
      .querySelectorAll('.stool-card')
      .find((c) => c.querySelector('.stool-name')?.textContent === 'run_command');
    triggerClick(runCmdCard);
    await Promise.resolve();
    const countDataRows = () =>
      stepsView.refs.stepsTbody.children.filter(
        (r) => !r.classList.contains('step-vsizer') && !r.classList.contains('step-vspacer-row')
      ).length;
    assert.equal(countDataRows(), 1);

    // Filter by read_file (ModelA), switch to Analytics, click rate_limit anomaly tag (ModelB) -> must reset tool filter & show 1 row
    uiStore.setState({ stepsSubTab: 'models' });
    await Promise.resolve();
    const readFileCard = stepsView.refs.toolsListEl
      .querySelectorAll('.stool-card')
      .find((c) => c.querySelector('.stool-name')?.textContent === 'read_file');
    triggerClick(readFileCard);
    await Promise.resolve();
    uiStore.setState({ stepsSubTab: 'models' });
    await Promise.resolve();
    triggerClick(stepsView.refs.modelsAnomalyStripEl.querySelector('.step-anomaly-tag'));
    await Promise.resolve();
    assert.equal(countDataRows(), 1);

    // Untimed tool (totalDurationSec === 0) renders 0% bar width in Time sort (StepsDetailView & ConsumptionView)
    uiStore.setState({ stepsSubTab: 'models' });
    await Promise.resolve();
    triggerClick(stepsView.refs.toolsSortSwitch.el.querySelectorAll('.seg-btn')[1]);
    await Promise.resolve();
    const runCmdTimeCard = stepsView.refs.toolsListEl
      .querySelectorAll('.stool-card')
      .find((c) => c.querySelector('.stool-name')?.textContent === 'run_command');
    assert.equal(runCmdTimeCard.querySelector('.stool-bar-fill').style.width, '0%');

    uiStore.setState({ activeView: 'consumption' });
    await Promise.resolve();
    triggerClick(consView.refs.toolsSortSwitch.el.querySelectorAll('.seg-btn')[1]);
    await Promise.resolve();
    const consRunCmdRow = consView.refs.toolsListEl
      .querySelectorAll('.cons-tool-row')
      .find((r) => r.querySelector('.cons-row-title-text')?.textContent === 'run_command');
    assert.equal(consRunCmdRow.querySelector('.stool-bar-fill').style.width, '0%');
  } finally {
    stepsView?.destroy();
    consView?.destroy();
    telemetryStore.setState(prevTel);
    uiStore.setState(prevUi);
    env.restore();
  }
});
