import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createMockDom } from './mock-dom.mjs';

// The compare legend names each model the way the model display setting asks. Changing that setting
// changes only the names: the steps, the colours and the fitted values stay the same.

describe('fit chart compare legend', () => {
  it('renames the models when only the model display mode changes', async () => {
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
      const { createModelFitChart } = await import('../ui/dashboard/components/charts/SessionStepCharts.js');
      const models = [
        { baseModelLabel: 'Gemini 4 Carbon', baseModelShort: 'carbon-4', baseModelUpstream: 'gemini-4-carbon-001' },
        { baseModelLabel: 'Gemini 4 Argon', baseModelShort: 'argon-4', baseModelUpstream: 'gemini-4-argon-001' },
      ];
      const steps = Array.from({ length: 12 }, (_, i) => ({
        stepIndex: i + 1,
        ...models[i % 2],
        tokPerSec: 60 + i,
        ttftSec: 1.1,
        cacheHitPct: 88,
        costUsd: 0.01,
      }));
      const params = {
        steps,
        metric: 'tps',
        modelGroupKeys: models.map((m) => m.baseModelLabel),
      };
      const legendText = (chart) =>
        chart.el.querySelectorAll('.sstep-legend-item').map((el) => el.textContent).join(' | ');

      const chart = createModelFitChart();
      chart.update({ ...params, displaySettings: { modelDisplayMode: 'short' } });
      const shortLegend = legendText(chart);
      assert.match(shortLegend, /carbon-4/);
      assert.match(shortLegend, /argon-4/);

      chart.update({ ...params, displaySettings: { modelDisplayMode: 'upstream' } });
      const upstreamLegend = legendText(chart);
      assert.match(upstreamLegend, /gemini-4-carbon-001/);
      assert.match(upstreamLegend, /gemini-4-argon-001/);
      chart.destroy();
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });
});
