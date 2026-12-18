import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DASHBOARD_MIME,
  DASHBOARD_URI,
  HEALTH_CARD_URI,
  SERVER_VERSION,
  createCachedHtmlReader,
  createMcpServer,
  formatDashboardSummary,
  formatSessionHealthSummary,
} from '../mcp/server.mjs';
import {
  DEFAULT_MAX_FRAME_BYTES,
  ENCODING_GZIP_BASE64,
  ENCODING_UTF8,
  MCP_CHUNK_PATH,
  resolveMcpApiToolResult,
} from '../shared/mcp-transport.mjs';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = dirname(TEST_DIR);
const MCP_DIR = join(PLUGIN_DIR, 'mcp');

async function sendRpc(server, messages, msg) {
  const before = messages.length;
  await server.receive(JSON.stringify(msg));
  // Async tool/resource handlers resolve on microtasks; flush once.
  for (let i = 0; i < 10 && messages.length === before; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return messages.slice(before).map((line) => JSON.parse(line));
}

describe('Session Lens MCP App server', () => {
  it('completes initialize and ping handshakes matching plugin.json version', async () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
    const out = [];
    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: '{}' }),
      readDashboardHtml: async () => '<html></html>',
      readHealthCardHtml: async () => '<html></html>',
    });

    assert.equal(SERVER_VERSION, manifest.version);
    assert.match(SERVER_VERSION, /^\d+\.\d+\.\d+/);

    const [init] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} },
    });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: {}, resources: {} });
    assert.deepEqual(init.result.serverInfo, {
      name: 'session-lens',
      version: SERVER_VERSION,
    });

    const [pong] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 2,
      method: 'ping',
    });
    assert.deepEqual(pong.result, {});
  });

  it('exposes dual aux_pane+global entrypoints on dashboard, inline-only session_health, and app-only api with /api/session-health', async () => {
    const out = [];
    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: '{}' }),
      readDashboardHtml: async () => '<html></html>',
      readHealthCardHtml: async () => '<html></html>',
    });

    const [listed] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const tools = listed.result.tools;
    assert.equal(tools.length, 3);

    const dashboard = tools.find((t) => t.name === 'session_lens_dashboard');
    assert.ok(dashboard);
    assert.deepEqual(dashboard.inputSchema.required, []);
    assert.equal(dashboard.inputSchema.properties.conversationId.type, 'string');
    assert.deepEqual(dashboard.inputSchema.properties.tab.enum, [
      'overview',
      'consumption',
      'steps',
      'settings',
    ]);
    assert.equal(dashboard._meta.ui.resourceUri, DASHBOARD_URI);
    assert.deepEqual(dashboard._meta['com.google.antigravity/ui'].entrypoints, [
      { type: 'aux_pane', title: 'Session Lens' },
      { type: 'global', title: 'Session Lens' },
    ]);

    const health = tools.find((t) => t.name === 'session_lens_session_health');
    assert.ok(health);
    assert.deepEqual(health.inputSchema.required, []);
    assert.equal(health.inputSchema.properties.conversationId.type, 'string');
    assert.equal(health._meta.ui.resourceUri, HEALTH_CARD_URI);
    assert.equal(health._meta['com.google.antigravity/ui'], undefined);

    const api = tools.find((t) => t.name === 'session_lens_api');
    assert.ok(api);
    assert.deepEqual(api._meta.ui.visibility, ['app']);
    assert.ok(api.inputSchema.properties.path.enum.includes('/api/session-health'));
    assert.equal(api.inputSchema.properties.path.enum.includes('/api/context-window'), false);
  });

  it('lists and serves both ui:// dashboard and health-card resources with proper prefersBorder metadata', async () => {
    const out = [];
    const fakeDash = '<!DOCTYPE html><html data-mcp-app="true"><body>dash</body></html>';
    const fakeHealth = '<!DOCTYPE html><html data-mcp-app="true"><body>health</body></html>';
    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: '{}' }),
      readDashboardHtml: async () => fakeDash,
      readHealthCardHtml: async () => fakeHealth,
    });

    const [listed] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 1,
      method: 'resources/list',
    });
    assert.equal(listed.result.resources.length, 2);

    const dashRes = listed.result.resources.find((r) => r.uri === DASHBOARD_URI);
    const healthRes = listed.result.resources.find((r) => r.uri === HEALTH_CARD_URI);
    assert.ok(dashRes);
    assert.ok(healthRes);
    assert.equal(dashRes.mimeType, DASHBOARD_MIME);
    assert.equal(dashRes._meta.ui.prefersBorder, false);
    assert.equal(healthRes.mimeType, DASHBOARD_MIME);
    assert.equal(healthRes._meta.ui.prefersBorder, true);

    const [readDash] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: DASHBOARD_URI },
    });
    assert.equal(readDash.result.contents[0].uri, DASHBOARD_URI);
    assert.equal(readDash.result.contents[0].mimeType, DASHBOARD_MIME);
    assert.equal(readDash.result.contents[0].text, fakeDash);
    assert.equal(readDash.result.contents[0]._meta.ui.prefersBorder, false);

    const [readHealth] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: HEALTH_CARD_URI },
    });
    assert.equal(readHealth.result.contents[0].uri, HEALTH_CARD_URI);
    assert.equal(readHealth.result.contents[0].mimeType, DASHBOARD_MIME);
    assert.equal(readHealth.result.contents[0].text, fakeHealth);
    assert.equal(readHealth.result.contents[0]._meta.ui.prefersBorder, true);
  });

  it('keeps conversationId: null on {} launch and forwards explicit conversationId + tab when provided', async () => {
    const out = [];
    const calls = [];
    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async (pathname, method, data) => {
        calls.push({ pathname, method, data });
        return {
          status: 200,
          body: JSON.stringify({
            activeConversation: {
              cascadeId: 'conv-latest-1',
              title: 'Refactor sidebar',
              totalTokens: 48200,
              stepCount: 6,
              sessionCostUsd: 0.12,
              latestTokPerSec: 84.5,
              latestTtftSec: 0.72,
              context: { totalTokens: 64000, compactionLimitTokens: 256000 },
            },
            quotas: {
              pools: [{ label: 'Gemini', remainingPct: 76 }],
            },
          }),
        };
      },
      readDashboardHtml: async () => '<html></html>',
      readHealthCardHtml: async () => '<html></html>',
    });

    // Empty {} entrypoint launch must preserve auto-follow-latest mode (conversationId: null)
    const [replyEmpty] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'session_lens_dashboard', arguments: {} },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, '/api/telemetry');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].data.conversationId, undefined);
    assert.deepEqual(replyEmpty.result.structuredContent, {
      conversationId: null,
      tab: null,
    });
    const text = replyEmpty.result.content[0].text;
    assert.match(text, /Refactor sidebar/);
    assert.match(text, /48\.2k tokens/);
    assert.match(text, /\$0\.12/);
    assert.match(text, /84\.5 tok\/s/);
    assert.match(text, /context 25\.0%/);
    assert.match(text, /Gemini: 76% left/);

    // Explicit conversationId + tab navigation
    const [replyNav] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'session_lens_dashboard',
        arguments: { conversationId: 'conv-pin-9', tab: 'steps' },
      },
    });
    assert.equal(calls[1].data.conversationId, 'conv-pin-9');
    assert.deepEqual(replyNav.result.structuredContent, {
      conversationId: 'conv-pin-9',
      tab: 'steps',
    });

    // Invalid tab is sanitized to null
    const [replyBadTab] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'session_lens_dashboard',
        arguments: { tab: 'nonexistent' },
      },
    });
    assert.deepEqual(replyBadTab.result.structuredContent, {
      conversationId: null,
      tab: null,
    });
  });

  it('answers session_lens_session_health with structuredContent and concise plain-text summary', async () => {
    const out = [];
    const calls = [];
    const sampleHealthPayload = {
      generatedAtMs: 1_760_000_000_000,
      conversation: {
        cascadeId: 'conv-health-1',
        title: 'Debug cache collapse',
        status: 'IDLE',
        isRunning: false,
        stepCount: 18,
        totalStepsAllAgents: 18,
        subagentCount: 0,
        activeModelShort: 'carbon-4-high',
        activeModelLabel: 'Gemini 4 Carbon (High)',
      },
      context: {
        totalTokens: 162000,
        limitTokens: 256000,
        usedPct: 63.3,
        latestCacheHitPct: 24.0,
        sessionCacheHitPct: 48.5,
      },
      sessionHealth: {
        status: 'degraded',
        evaluatedSteps: 18,
        cacheHitPct: 48.5,
        cacheMissAttribution: {
          total: 7,
          eligibleTransitions: 15,
          planModeSwitch: 1,
          modelSwitch: 0,
          errorRetry: 1,
          idleOrWaitGap: 1,
          activeSlowGap: 2,
          asyncWakeupFast: 0,
          prefixInvalidation: 1,
          replicaMiss: 1,
          compactionResets: 0,
          contextDilutionTurns: 1,
          sustainedCollapse: { runs: 1, turns: 4, maxStreak: 4, activeStreak: 3 },
        },
        timing: {
          llmTimeSec: 84.2,
          toolExecTimeSec: 45.8,
          activeTimeSec: 130.0,
          llmSharePct: 64.8,
          toolSharePct: 35.2,
          totalOutputTokens: 15600,
          effectiveTps: 120.0,
          activeGapsTotal: 10,
          gapsOver60s: 3,
          over60sGapPct: 30.0,
          hasToolTimingTelemetry: true,
        },
        hygiene: {
          over150kTurns: 6,
          over150kRatioPct: 33.3,
          mediaTurns: 1,
          multimodalHighCtxTurns: 2,
          multimodalOver180kTurns: 0,
          toolTurns: 8,
          totalToolCalls: 10,
          singleToolTurns: 6,
          singleToolTurnPct: 75.0,
          avgToolsPerToolTurn: 1.3,
          hasToolBatchTelemetry: true,
        },
        findings: [
          {
            code: 'sustained_cache_collapse',
            severity: 'degraded',
            params: { runs: 1, turns: 4, maxStreak: 4, activeStreak: 3 },
          },
          {
            code: 'active_slow_gaps',
            severity: 'degraded',
            params: { gapsOver60s: 3, activeGapsTotal: 10, over60sGapPct: 30 },
          },
        ],
      },
    };

    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async (pathname, method, data) => {
        calls.push({ pathname, method, data });
        return { status: 200, body: JSON.stringify(sampleHealthPayload) };
      },
      readDashboardHtml: async () => '<html></html>',
      readHealthCardHtml: async () => '<html></html>',
    });

    const [reply] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'session_lens_session_health',
        arguments: { conversationId: 'conv-health-1' },
      },
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      pathname: '/api/session-health',
      method: 'GET',
      data: { conversationId: 'conv-health-1' },
    });
    assert.deepEqual(reply.result.structuredContent, sampleHealthPayload);
    const summaryText = reply.result.content[0].text;
    assert.match(summaryText, /Session Health: DEGRADED/);
    assert.match(summaryText, /Debug cache collapse/);
    assert.match(summaryText, /48\.5% hit/);
    assert.match(summaryText, /prefix_invalidation=1/);
    assert.match(summaryText, /replica_miss=1/);
    assert.match(summaryText, /active collapse 3x/);
    assert.match(summaryText, /Eff\. 120\.0 tok\/s/);
    assert.match(summaryText, /Gaps >60s: 3\/10/);
    assert.match(summaryText, /sustained_cache_collapse/);
    assert.match(formatSessionHealthSummary(null), /unavailable/i);

    const shortSummary = formatSessionHealthSummary({
      ...sampleHealthPayload,
      modelDisplayMode: 'short',
    });
    assert.match(shortSummary, /\(carbon-4-high, 18 steps\)/);

    const labelSummary = formatSessionHealthSummary({
      ...sampleHealthPayload,
      modelDisplayMode: 'label',
    });
    assert.match(labelSummary, /\(Gemini 4 Carbon \(High\), 18 steps\)/);
    assert.doesNotMatch(labelSummary, /carbon-4-high/);
  });

  it('dispatches session_lens_api routes including /api/session-health and rejects unsupported routes', async () => {
    const out = [];
    const calls = [];
    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async (pathname, method, data) => {
        calls.push({ pathname, method, data });
        return { status: 200, body: JSON.stringify({ saved: true, echo: data }) };
      },
      readDashboardHtml: async () => '<html></html>',
      readHealthCardHtml: async () => '<html></html>',
    });

    const [getRes] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/telemetry',
          method: 'GET',
          query: { range: '7d', stepDetails: 'display' },
        },
      },
    });
    assert.equal(getRes.result.structuredContent.status, 200);
    assert.equal(getRes.result.structuredContent.ok, true);
    assert.deepEqual(calls[0], {
      pathname: '/api/telemetry',
      method: 'GET',
      data: { range: '7d', stepDetails: 'display' },
    });

    const [healthApiRes] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/session-health',
          method: 'GET',
          query: { conversationId: 'conv-42' },
        },
      },
    });
    assert.equal(healthApiRes.result.structuredContent.status, 200);
    assert.equal(healthApiRes.result.structuredContent.ok, true);
    assert.deepEqual(calls[1], {
      pathname: '/api/session-health',
      method: 'GET',
      data: { conversationId: 'conv-42' },
    });

    const [postRes] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/settings',
          method: 'POST',
          body: { language: 'pt-BR' },
        },
      },
    });
    assert.equal(postRes.result.structuredContent.status, 200);
    assert.deepEqual(calls[2], {
      pathname: '/api/settings',
      method: 'POST',
      data: { language: 'pt-BR' },
    });

    const [badRes] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: { path: '/api/evil', method: 'GET' },
      },
    });
    assert.equal(badRes.result.isError, true);
    assert.equal(badRes.result.structuredContent.status, 404);
  });

  it('formats empty telemetry gracefully', () => {
    assert.match(formatDashboardSummary(null), /unavailable/i);
    assert.match(formatDashboardSummary({}), /No active session telemetry/i);
  });

  it('formats poolLabel, 5h, weekly-only, and unavailable pools accurately', () => {
    const summary = formatDashboardSummary({
      quotas: {
        pools: [
          { poolKey: 'Gemini', poolLabel: 'Gemini', remainingPct: 93.1, weeklyRemainingPct: 83.9 },
          { poolKey: 'Argon', poolLabel: 'Gemini 4 Argon', remainingPct: null, weeklyRemainingPct: 42 },
          { poolKey: 'Claude & GPT', poolLabel: 'Claude & GPT', remainingPct: null, weeklyRemainingPct: null },
        ],
      },
    });
    assert.match(summary, /Gemini: 93% left \(5h\) · 84% left \(weekly\)/);
    assert.match(summary, /Gemini 4 Argon: 42% left \(weekly\)/);
    assert.match(summary, /Claude & GPT: unavailable/);
  });

  it('awaits async tools/call and resources/read promises from receive() so stdio EOF drains cleanly', async () => {
    const out = [];
    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => {
        await new Promise((r) => setTimeout(r, 15));
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
      readDashboardHtml: async () => {
        await new Promise((r) => setTimeout(r, 15));
        return '<html>dash</html>';
      },
      readHealthCardHtml: async () => '<html>health</html>',
    });

    await srv.receive(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 100,
        method: 'tools/call',
        params: { name: 'session_lens_api', arguments: { path: '/api/telemetry', method: 'GET' } },
      })
    );
    await srv.receive(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 101,
        method: 'resources/read',
        params: { uri: DASHBOARD_URI },
      })
    );
    assert.equal(out.length, 2, 'receive() must settle only after async responses are written');
    assert.equal(JSON.parse(out[0]).id, 100);
    assert.equal(JSON.parse(out[1]).id, 101);
  });

  it('compresses oversized session_lens_api payloads into a single gzip+base64 frame when it fits maxFrameBytes', async () => {
    const out = [];
    const maxFrameBytes = 8192;
    const largePayload = {
      activeConversation: {
        cascadeId: 'conv-compress-single',
        agents: Array.from({ length: 40 }, (_, i) => ({
          agentId: `agent-${i}`,
          recentSteps: Array.from({ length: 8 }, (_, s) => ({
            stepIndex: s,
            turnPrompt: 'Repeated prompt text that compresses very well under gzip '.repeat(4),
            outputTokens: 100 + s,
          })),
        })),
      },
    };
    const rawBody = JSON.stringify(largePayload);
    assert.ok(Buffer.byteLength(rawBody, 'utf8') > maxFrameBytes * 4);

    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: rawBody }),
      readDashboardHtml: async () => '<html></html>',
      maxFrameBytes,
    });

    const [reply] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: 201,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/telemetry',
          method: 'GET',
          transport: { encoding: ENCODING_GZIP_BASE64 },
        },
      },
    });

    assert.equal(out.length, 1);
    assert.ok(
      Buffer.byteLength(out[0], 'utf8') <= maxFrameBytes,
      `Frame exceeded maxFrameBytes (${Buffer.byteLength(out[0], 'utf8')} > ${maxFrameBytes})`
    );
    assert.equal(reply.result.structuredContent.encoded.encoding, ENCODING_GZIP_BASE64);

    let chunkCalls = 0;
    const resolved = await resolveMcpApiToolResult(reply.result, async () => {
      chunkCalls += 1;
      throw new Error('Should not request chunks for single encoded frame');
    });
    assert.equal(chunkCalls, 0);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.status, 200);
    assert.deepEqual(resolved.data, largePayload);
  });

  it('chunks multi-frame gzip+base64 payloads strictly within maxFrameBytes and cleans up transfer state', async () => {
    const out = [];
    const maxFrameBytes = 4096;
    // Generate pseudo-random high-entropy strings so gzip output still spans multiple 4 KiB frames
    let seed = 0x12345678;
    const nextHex = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed.toString(16).padStart(8, '0');
    };
    const largePayload = {
      activeConversation: {
        cascadeId: 'conv-gzip-chunked',
        entries: Array.from({ length: 450 }, (_, i) => ({
          i,
          token: `${nextHex()}${nextHex()}${nextHex()}${nextHex()}`,
          note: `🚀 sessão #${i} "quoted" \\ path`,
        })),
      },
    };
    const rawBody = JSON.stringify(largePayload);

    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: rawBody }),
      readDashboardHtml: async () => '<html></html>',
      maxFrameBytes,
    });

    let rpcId = 300;
    const [initialReply] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/telemetry',
          method: 'GET',
          transport: { encoding: ENCODING_GZIP_BASE64 },
        },
      },
    });

    const firstChunk = initialReply.result.structuredContent.chunked;
    assert.ok(firstChunk, 'Expected multi-chunk transfer');
    assert.equal(firstChunk.encoding, ENCODING_GZIP_BASE64);
    assert.equal(firstChunk.chunkIndex, 0);
    assert.ok(firstChunk.totalChunks >= 3, `Expected >=3 chunks, got ${firstChunk.totalChunks}`);

    let fetchedChunks = 0;
    const resolved = await resolveMcpApiToolResult(initialReply.result, async (query) => {
      fetchedChunks += 1;
      const [chunkReply] = await sendRpc(srv, out, {
        jsonrpc: '2.0',
        id: ++rpcId,
        method: 'tools/call',
        params: {
          name: 'session_lens_api',
          arguments: {
            path: MCP_CHUNK_PATH,
            method: 'GET',
            query,
          },
        },
      });
      return chunkReply.result;
    });

    assert.equal(fetchedChunks, firstChunk.totalChunks - 1);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.status, 200);
    assert.deepEqual(resolved.data, largePayload);

    for (const line of out) {
      const bytes = Buffer.byteLength(line, 'utf8');
      assert.ok(
        bytes <= maxFrameBytes,
        `Every emitted stdio line must stay <= ${maxFrameBytes} bytes (got ${bytes})`
      );
    }

    // Completed transfer must be freed immediately; re-fetching returns 410
    const [expiredReply] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: MCP_CHUNK_PATH,
          method: 'GET',
          query: { transferId: firstChunk.transferId, chunkIndex: 1 },
        },
      },
    });
    assert.equal(expiredReply.result.isError, true);
    assert.equal(expiredReply.result.structuredContent.status, 410);
  });

  it('chunks UTF-8 fallback payloads safely across surrogate pairs and JSON-escaped characters without exceeding maxFrameBytes', async () => {
    const out = [];
    const maxFrameBytes = 4096;
    const trickyPayload = {
      items: Array.from({ length: 140 }, (_, i) => ({
        idx: i,
        text: `Line ${i}: "quoted \\\\ slash" 🚀🧪🎉 café ação 日本語`,
      })),
    };
    const rawBody = JSON.stringify(trickyPayload);

    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: rawBody }),
      readDashboardHtml: async () => '<html></html>',
      maxFrameBytes,
    });

    let rpcId = 400;
    const [initialReply] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/telemetry',
          method: 'GET',
          transport: { encoding: ENCODING_UTF8 },
        },
      },
    });

    assert.equal(initialReply.result.structuredContent.chunked.encoding, ENCODING_UTF8);
    assert.ok(initialReply.result.structuredContent.chunked.totalChunks >= 3);

    const resolved = await resolveMcpApiToolResult(initialReply.result, async (query) => {
      const [chunkReply] = await sendRpc(srv, out, {
        jsonrpc: '2.0',
        id: ++rpcId,
        method: 'tools/call',
        params: {
          name: 'session_lens_api',
          arguments: {
            path: MCP_CHUNK_PATH,
            method: 'GET',
            query,
          },
        },
      });
      return chunkReply.result;
    });

    assert.deepEqual(resolved.data, trickyPayload);
    for (const line of out) {
      const bytes = Buffer.byteLength(line, 'utf8');
      assert.ok(
        bytes <= maxFrameBytes,
        `UTF-8 chunk line exceeded maxFrameBytes (${bytes} > ${maxFrameBytes})`
      );
    }
  });

  it('aborts chunked reassembly cleanly when AbortSignal triggers mid-transfer', async () => {
    const controller = new AbortController();
    let chunkFetches = 0;
    const fakeInitial = {
      structuredContent: {
        status: 200,
        ok: true,
        chunked: {
          transferId: 'tx-abort-1',
          encoding: ENCODING_UTF8,
          chunkIndex: 0,
          totalChunks: 4,
          chunk: '{"a":',
        },
      },
    };

    await assert.rejects(
      () =>
        resolveMcpApiToolResult(
          fakeInitial,
          async ({ chunkIndex }) => {
            chunkFetches += 1;
            controller.abort();
            return {
              structuredContent: {
                status: 200,
                ok: true,
                chunked: {
                  transferId: 'tx-abort-1',
                  encoding: ENCODING_UTF8,
                  chunkIndex,
                  totalChunks: 4,
                  chunk: '1}',
                },
              },
            };
          },
          controller.signal
        ),
      (err) => err?.name === 'AbortError'
    );
    assert.equal(chunkFetches, 1);
  });

  it('keeps multi-megabyte multi-agent payloads strictly under the default 512 KiB stdio frame budget', async () => {
    const out = [];
    const hugePayload = {
      activeConversation: {
        cascadeId: 'conv-huge-200-agents',
        agents: Array.from({ length: 120 }, (_, a) => ({
          agentId: `sub-${a}`,
          recentSteps: Array.from({ length: 40 }, (_, s) => ({
            stepIndex: s,
            createdAtMs: 1_795_800_000_000 + a * 1000 + s,
            modelKey: 'MODEL_PLACEHOLDER_M532',
            tokPerSec: 82.4,
            turnPrompt: `Subagent ${a} prompt iteration ${s} with context detail `.repeat(3),
            turnPromptClean: `Subagent ${a} prompt iteration ${s} with context detail `.repeat(3),
          })),
        })),
      },
    };
    const rawBody = JSON.stringify(hugePayload);
    assert.ok(Buffer.byteLength(rawBody, 'utf8') > 2 * 1024 * 1024);

    const srv = createMcpServer({
      write: (line) => out.push(line),
      dispatchApi: async () => ({ status: 200, body: rawBody }),
      readDashboardHtml: async () => '<html></html>',
    });

    let rpcId = 500;
    const [initialReply] = await sendRpc(srv, out, {
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: {
        name: 'session_lens_api',
        arguments: {
          path: '/api/telemetry',
          method: 'GET',
          transport: { encoding: ENCODING_GZIP_BASE64 },
        },
      },
    });

    const resolved = await resolveMcpApiToolResult(initialReply.result, async (query) => {
      const [chunkReply] = await sendRpc(srv, out, {
        jsonrpc: '2.0',
        id: ++rpcId,
        method: 'tools/call',
        params: {
          name: 'session_lens_api',
          arguments: {
            path: MCP_CHUNK_PATH,
            method: 'GET',
            query,
          },
        },
      });
      return chunkReply.result;
    });

    assert.equal(resolved.status, 200);
    assert.equal(resolved.data.activeConversation.agents.length, 120);
    assert.equal(resolved.data.activeConversation.agents[119].recentSteps.length, 40);
    for (const line of out) {
      const bytes = Buffer.byteLength(line, 'utf8');
      assert.ok(
        bytes <= DEFAULT_MAX_FRAME_BYTES,
        `Frame exceeded DEFAULT_MAX_FRAME_BYTES (${bytes} > ${DEFAULT_MAX_FRAME_BYTES})`
      );
    }
  });

  it('ships portable mcp_config.json and self-contained dashboard.html + health-card.html under 10 MiB', () => {
    const mcpConfigPath = join(PLUGIN_DIR, 'mcp_config.json');
    const mcpConfig = JSON.parse(readFileSync(mcpConfigPath, 'utf8'));
    const entry = mcpConfig.mcpServers['session-lens'];
    assert.equal(entry.command, 'node');
    assert.deepEqual(entry.args, ['${PLUGIN_ROOT}/mcp/main.mjs']);
    assert.equal(entry.env.SESSION_LENS_PLUGIN_DATA, '${PLUGIN_DATA}');

    for (const [fileName, minBytes] of [
      ['dashboard.html', 10_000],
      ['health-card.html', 4_000],
    ]) {
      const htmlPath = join(MCP_DIR, 'dist', fileName);
      assert.ok(existsSync(htmlPath), `mcp/dist/${fileName} must exist (run build)`);
      const html = readFileSync(htmlPath, 'utf8');
      const bytes = Buffer.byteLength(html, 'utf8');
      assert.ok(bytes > minBytes, `${fileName} should contain bundled UI (${bytes} bytes)`);
      assert.ok(bytes < 10 * 1024 * 1024, `${fileName} must stay under 10 MiB`);
      assert.match(html, /data-mcp-app="true"/);
      assert.doesNotMatch(html, /<script[^>]+src=/i);
      assert.doesNotMatch(html, /<link[^>]+rel=["']stylesheet["']/i);
    }
  });

  it('aligns SERVER_VERSION and built MCP App bundles with plugin.json without stale hardcoded versions', () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
    assert.equal(SERVER_VERSION, manifest.version);

    for (const [fileName, appName] of [
      ['dashboard.html', 'Session Lens'],
      ['health-card.html', 'Session Lens Health Card'],
    ]) {
      const html = readFileSync(join(MCP_DIR, 'dist', fileName), 'utf8');
      assert.ok(
        html.includes(manifest.version),
        `${fileName} must embed plugin.json version ${manifest.version}`
      );
      assert.equal(
        html.includes('0.0.0-dev'),
        false,
        `${fileName} must not fall back to 0.0.0-dev in Vite bundle`
      );
      const appInitPattern = new RegExp(
        `new\\s+[\\w$]+\\(\\{name:(?:\\\`|["'])${appName}(?:\\\`|["']),version:([\\w$]+|"[^"]+"|'[^']+'|\\\`[^\\\`]+\\\`)\\}`
      );
      const match = html.match(appInitPattern);
      assert.ok(match, `${fileName} must contain App initialization for ${appName}`);
      const versionExpr = match[1];
      if (/^[`"']/.test(versionExpr)) {
        assert.equal(versionExpr.slice(1, -1), manifest.version);
      } else {
        const escapedVar = versionExpr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const assignMatch = html.match(
          new RegExp(`\\b${escapedVar}=(?:\`|["'])([^\\\`"']+)(?:\`|["'])`)
        );
        assert.ok(assignMatch, `${fileName} must define ${versionExpr} for App version`);
        assert.equal(assignMatch[1], manifest.version);
        assert.notEqual(assignMatch[1], '2.0.1');
      }
    }
  });

  it('createCachedHtmlReader serves cached startup promise and falls back only when startup read failed', async () => {
    let diskContent = '<html>v2</html>';
    const cachedReader = createCachedHtmlReader(
      Promise.resolve('<html>v1-startup</html>'),
      async () => diskContent
    );
    diskContent = '<html>v2-overwritten</html>';
    assert.equal(await cachedReader(), '<html>v1-startup</html>');

    const fallbackReader = createCachedHtmlReader(
      Promise.reject(new Error('ENOENT')).catch(() => undefined),
      async () => '<html>recovered-from-disk</html>'
    );
    assert.equal(await fallbackReader(), '<html>recovered-from-disk</html>');
  });

  it('mcp/main.mjs caches bundled HTML at startup across on-disk overwrites', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'session-lens-mcp-cache-'));
    const tempMcpDir = join(tempRoot, 'mcp');
    const tempDistDir = join(tempMcpDir, 'dist');
    const tempDataDir = join(tempRoot, 'data');
    const tempGeminiDir = join(tempRoot, 'gemini');
    mkdirSync(tempDistDir, { recursive: true });
    mkdirSync(tempDataDir, { recursive: true });
    mkdirSync(tempGeminiDir, { recursive: true });

    try {
      cpSync(join(MCP_DIR, 'main.mjs'), join(tempMcpDir, 'main.mjs'));
      symlinkSync(join(MCP_DIR, 'server.mjs'), join(tempMcpDir, 'server.mjs'));
      for (const rel of ['backend', 'cli', 'shared', 'plugin.json', 'pricing-catalog.json']) {
        symlinkSync(join(PLUGIN_DIR, rel), join(tempRoot, rel));
      }

      const initialDash = '<!DOCTYPE html><html><body>dashboard-v2.0.2-startup</body></html>';
      const initialHealth = '<!DOCTYPE html><html><body>health-v2.0.2-startup</body></html>';
      writeFileSync(join(tempDistDir, 'dashboard.html'), initialDash, 'utf8');
      writeFileSync(join(tempDistDir, 'health-card.html'), initialHealth, 'utf8');

      const child = spawn(process.execPath, [join(tempMcpDir, 'main.mjs')], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          USAGE_MONITOR_RUNTIME_MODE: 'test',
          USAGE_MONITOR_DATA_DIR: tempDataDir,
          ANTIGRAVITY_GEMINI_DIR: tempGeminiDir,
        },
      });

      const pendingReplies = new Map();
      let stdoutBuf = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          const resolver = pendingReplies.get(msg.id);
          if (resolver) {
            pendingReplies.delete(msg.id);
            resolver(msg);
          }
        }
      });

      const rpc = (id, method, params = {}) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Timed out waiting for ${method} (id=${id})`)),
            5000
          );
          pendingReplies.set(id, (msg) => {
            clearTimeout(timer);
            resolve(msg);
          });
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });

      try {
        const initReply = await rpc(1, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
        });
        assert.equal(initReply.result.serverInfo.version, SERVER_VERSION);

        // Simulate an in-place plugin update overwriting dist HTML on disk while MCP is running.
        writeFileSync(
          join(tempDistDir, 'dashboard.html'),
          '<!DOCTYPE html><html><body>dashboard-v2.0.3-overwritten</body></html>',
          'utf8'
        );
        writeFileSync(
          join(tempDistDir, 'health-card.html'),
          '<!DOCTYPE html><html><body>health-v2.0.3-overwritten</body></html>',
          'utf8'
        );

        const dashReply = await rpc(2, 'resources/read', { uri: DASHBOARD_URI });
        const healthReply = await rpc(3, 'resources/read', { uri: HEALTH_CARD_URI });
        assert.equal(dashReply.result.contents[0].text, initialDash);
        assert.equal(healthReply.result.contents[0].text, initialHealth);
      } finally {
        child.stdin.end();
        await new Promise((resolve) => {
          const killTimer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 2000);
          child.once('exit', () => {
            clearTimeout(killTimer);
            resolve();
          });
        });
      }
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
