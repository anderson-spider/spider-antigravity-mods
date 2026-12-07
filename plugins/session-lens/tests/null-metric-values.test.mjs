import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveCapsuleQuotaSlotPct } from '../shared/telemetry-display-rules.mjs';
import { createMockDom } from './mock-dom.mjs';

// The backend sends `null` for a quota window it has no live data for and for the cost of an
// unpriced step. `Number(null)` is 0, so a bare `Number.isFinite(Number(x))` check reads both as 0.

describe('quota_auto with missing quota windows', () => {
  const pool = (remainingPct, weeklyRemainingPct) => ({ poolLabel: 'Gemini', remainingPct, weeklyRemainingPct });

  it('ignores a null window instead of reading it as 0% left', async () => {
    const { resolveQuotaCapsuleSummary } = await import('../ui/dashboard/registries/metricRegistry.js');

    const weeklyOnly = { activePool: pool(null, 52) };
    assert.equal(resolveCapsuleQuotaSlotPct(weeklyOnly, 'quota_auto'), 52);
    assert.equal(resolveQuotaCapsuleSummary(weeklyOnly).roundedPct, 52);

    const fiveHourOnly = { activePool: pool(37, null) };
    assert.equal(resolveCapsuleQuotaSlotPct(fiveHourOnly, 'quota_auto'), 37);
    assert.equal(resolveQuotaCapsuleSummary(fiveHourOnly).roundedPct, 37);
  });

  it('falls back to weekly, then to the pools, when the active pool has no value', async () => {
    const { resolveQuotaCapsuleSummary } = await import('../ui/dashboard/registries/metricRegistry.js');

    const viaWeekly = { activePool: pool(null, null), weekly: { remainingPct: 40 } };
    assert.equal(resolveCapsuleQuotaSlotPct(viaWeekly, 'quota_auto'), 40);
    assert.equal(resolveQuotaCapsuleSummary(viaWeekly).roundedPct, 40);

    const viaPools = {
      activePool: pool(null, null),
      weekly: { remainingPct: null },
      pools: [pool(null, 30), pool(null, null)],
    };
    assert.equal(resolveCapsuleQuotaSlotPct(viaPools, 'quota_auto'), 30);
    assert.equal(resolveQuotaCapsuleSummary(viaPools).roundedPct, 30);
  });

  it('returns null when no window has a value, and keeps a real 0', async () => {
    const { resolveQuotaCapsuleSummary } = await import('../ui/dashboard/registries/metricRegistry.js');

    const nothing = { activePool: pool(null, null), weekly: { remainingPct: null }, pools: [pool(null, null)] };
    assert.equal(resolveCapsuleQuotaSlotPct(nothing, 'quota_auto'), null);
    assert.equal(resolveQuotaCapsuleSummary(nothing), null);

    const exhausted = { activePool: pool(0, 80) };
    assert.equal(resolveCapsuleQuotaSlotPct(exhausted, 'quota_auto'), 0);
    assert.equal(resolveQuotaCapsuleSummary(exhausted).roundedPct, 0);
  });
});

describe('cost charts with unpriced steps', () => {
  it('treats a null costUsd as no sample instead of $0', async () => {
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const { document: mockDoc } = createMockDom();
    globalThis.document = mockDoc;
    globalThis.window = {
      innerWidth: 1280,
      innerHeight: 800,
      devicePixelRatio: 1,
      document: mockDoc,
      addEventListener() {},
      removeEventListener() {},
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    };

    try {
      const { createModelFitChart, createSessionLineChart } = await import(
        '../ui/dashboard/components/charts/SessionStepCharts.js'
      );
      const steps = Array.from({ length: 6 }, (_, i) => ({
        stepIndex: i + 1,
        baseModelLabel: 'Gemini 4 Carbon',
        baseModelShort: 'carbon-4',
        tokPerSec: 70,
        ttftSec: 1.1,
        cacheHitPct: 88,
        inputTokens: 1000,
        cacheReadTokens: 8000,
        outputTokens: 300,
        contextTokens: 12000,
        costUsd: i < 2 ? null : 0.01 * (i + 1),
      }));

      const fitChart = createModelFitChart();
      assert.equal(fitChart.update({ steps, metric: 'cost' }).sampleCount, 4);
      fitChart.destroy();

      const lineChart = createSessionLineChart();
      lineChart.update({ steps, metric: 'cost' });
      assert.equal(lineChart.el.querySelectorAll('.is-skipped').length, 2);
      lineChart.destroy();
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });
});
