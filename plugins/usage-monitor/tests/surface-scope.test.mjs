import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockDom } from './mock-dom.mjs';
import { App } from '../ui/dashboard/App.js';
import { setHostLocaleHint, setI18nLanguage } from '../ui/dashboard/i18n/index.js';
import {
  prefetchConsumptionPresets,
  stopAsyncTelemetryLoop,
  telemetryStore,
} from '../ui/dashboard/store/telemetryStore.js';
import {
  getViewTabs,
  getVisibleOverviewModules,
  setSurface,
  uiStore,
} from '../ui/dashboard/store/uiStore.js';

function buildMockTelemetry() {
  return {
    activeConversation: {
      cascadeId: 'conv-current-1',
      title: 'Current Chat Session',
      stepCount: 4,
      totalTokens: 12000,
      modelLabel: 'Gemini 4',
      context: { totalTokens: 12000, limitTokens: 256000 },
      recentSteps: [],
      agents: [],
    },
    conversations: [
      {
        cascadeId: 'conv-current-1',
        title: 'Current Chat Session',
        stepCount: 4,
        totalTokens: 12000,
      },
      {
        cascadeId: 'conv-other-2',
        title: 'Other Background Chat',
        stepCount: 8,
        totalTokens: 24000,
      },
    ],
    runningConversations: [
      {
        cascadeId: 'conv-other-2',
        title: 'Other Background Chat',
        isRunning: true,
      },
    ],
    quotas: { pools: [], meta: {} },
    settings: {
      overviewModules: ['metrics', 'session_health', 'context', 'quotas', 'live_tasks'],
    },
  };
}

test('getViewTabs and getVisibleOverviewModules scope aux_pane to current session without mutating global', () => {
  const globalTabs = getViewTabs('global').map((tab) => tab.value);
  const auxTabs = getViewTabs('aux_pane').map((tab) => tab.value);
  assert.deepEqual(globalTabs, ['overview', 'consumption', 'steps', 'settings']);
  assert.deepEqual(auxTabs, ['overview', 'steps', 'settings']);

  const allModules = ['metrics', 'session_health', 'context', 'quotas', 'live_tasks'];
  assert.deepEqual(getVisibleOverviewModules(allModules, 'global'), allModules);
  assert.deepEqual(getVisibleOverviewModules(allModules, 'aux_pane'), [
    'metrics',
    'session_health',
    'context',
    'quotas',
  ]);
  assert.deepEqual(getVisibleOverviewModules(['live_tasks'], 'aux_pane'), ['metrics']);
});

test('setSurface redirects consumption tab to overview when switching to aux_pane', (t) => {
  const prevUiState = { ...uiStore.getState() };
  t.after(() => {
    uiStore.setState(prevUiState, { sync: true });
  });

  uiStore.setState({ surface: 'global', activeView: 'consumption' }, { sync: true });
  setSurface('aux_pane');
  uiStore.flushSync?.();

  assert.equal(uiStore.getState().surface, 'aux_pane');
  assert.equal(uiStore.getState().activeView, 'overview');
});

test('App reacts to surface transitions between global and aux_pane', async (t) => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevUiState = { ...uiStore.getState() };
  const prevTelState = { ...telemetryStore.getState() };

  const { document } = createMockDom();
  let currentSurface = 'global';
  let navCallback = null;
  const surfaceCallbacks = new Set();

  const window = {
    location: { pathname: '/' },
    mcpBridge: {
      getSurface: () => currentSurface,
      onSurfaceChange: (cb) => {
        surfaceCallbacks.add(cb);
        cb(currentSurface);
        return () => surfaceCallbacks.delete(cb);
      },
      onToolNavigation: (cb) => {
        navCallback = cb;
        return () => {
          if (navCallback === cb) navCallback = null;
        };
      },
      onHostLocaleChange: () => () => {},
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const unsubSurfaceBridge = window.mcpBridge.onSurfaceChange((surface) => {
    setSurface(surface);
  });

  globalThis.document = document;
  globalThis.window = window;

  let appInst = null;
  t.after(() => {
    unsubSurfaceBridge();
    stopAsyncTelemetryLoop();
    appInst?.destroy();
    setHostLocaleHint('');
    setI18nLanguage('auto');
    uiStore.setState({ ...prevUiState, surface: 'global', activeView: 'overview' }, { sync: true });
    telemetryStore.setState(prevTelState, { sync: true });
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  });

  setI18nLanguage('en-US');
  uiStore.setState({ surface: 'global', activeView: 'consumption', monitorVisible: true }, { sync: true });
  telemetryStore.setState(
    {
      selectedConversationId: '',
      hostRouteConversationId: '',
      syncState: 'idle',
      telemetry: buildMockTelemetry(),
    },
    { sync: true }
  );

  appInst = App();
  document.body.appendChild(appInst.el);
  await Promise.resolve();

  const convSelectEl = appInst.el.querySelector('.custom-select');
  const titleEl = appInst.el.querySelector('.session-current-title');
  assert.ok(convSelectEl);
  assert.ok(titleEl);

  // Initially on global: conversation dropdown visible, all 4 tabs, live_tasks mounted
  assert.equal(convSelectEl.hasAttribute('hidden'), false);
  assert.equal(titleEl.hasAttribute('hidden'), true);
  assert.deepEqual(
    appInst.el.querySelectorAll('.pill-tab').map((el) => el.dataset.pillValue),
    ['overview', 'consumption', 'steps', 'settings']
  );
  assert.ok(appInst.refs.overviewView.refs.widgetHost.getInstance('live_tasks'));

  // Transition to aux_pane (mimics async app.connect() surface resolution)
  currentSurface = 'aux_pane';
  for (const cb of surfaceCallbacks) cb('aux_pane');
  uiStore.flushSync?.();
  await Promise.resolve();

  assert.equal(uiStore.getState().surface, 'aux_pane');
  assert.equal(uiStore.getState().activeView, 'overview');
  assert.equal(convSelectEl.hasAttribute('hidden'), true);
  assert.equal(titleEl.hasAttribute('hidden'), false);
  assert.equal(titleEl.textContent, 'Current Chat Session');
  assert.deepEqual(
    appInst.el.querySelectorAll('.pill-tab').map((el) => el.dataset.pillValue),
    ['overview', 'steps', 'settings']
  );
  assert.equal(appInst.refs.overviewView.refs.widgetHost.getInstance('live_tasks'), null);
  assert.ok(appInst.refs.overviewView.refs.widgetHost.getInstance('metrics'));

  // Tool navigation to consumption on aux_pane coerces to overview
  assert.equal(typeof navCallback, 'function');
  navCallback({ conversationId: null, tab: 'consumption' });
  uiStore.flushSync?.();
  assert.equal(uiStore.getState().activeView, 'overview');

  // Consumption preset prefetch is a no-op on aux_pane
  assert.equal(await prefetchConsumptionPresets(), false);

  // Transition back to global restores dropdown, 4 tabs, and live_tasks
  currentSurface = 'global';
  for (const cb of surfaceCallbacks) cb('global');
  uiStore.flushSync?.();
  await Promise.resolve();

  assert.equal(convSelectEl.hasAttribute('hidden'), false);
  assert.equal(titleEl.hasAttribute('hidden'), true);
  assert.deepEqual(
    appInst.el.querySelectorAll('.pill-tab').map((el) => el.dataset.pillValue),
    ['overview', 'consumption', 'steps', 'settings']
  );
  assert.ok(appInst.refs.overviewView.refs.widgetHost.getInstance('live_tasks'));
});
