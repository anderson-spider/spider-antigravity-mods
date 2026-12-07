/**
 * @fileoverview UI navigation and view state store.
 */

import { createReactiveStore } from '../core/reactive.js';
import { t } from '../i18n/index.js';
import { normalizeOverviewModules } from '../../../shared/settings-normalization.mjs';

export function normalizeSurface(rawSurface) {
  return rawSurface === 'aux_pane' ? 'aux_pane' : 'global';
}

function detectInitialSurface() {
  if (typeof window !== 'undefined' && typeof window.mcpBridge?.getSurface === 'function') {
    return normalizeSurface(window.mcpBridge.getSurface());
  }
  return 'global';
}

export function getViewTabs(surface = uiStore.getState().surface) {
  const tabs = [
    { value: 'overview', label: t('nav.overview'), icon: 'pulse' },
    { value: 'consumption', label: t('nav.consumption'), icon: 'chart-bar' },
    { value: 'steps', label: t('nav.steps'), icon: 'table' },
    { value: 'settings', label: t('nav.settings'), icon: 'sliders' },
  ];
  return normalizeSurface(surface) === 'aux_pane'
    ? tabs.filter((tab) => tab.value !== 'consumption')
    : tabs;
}

export function getVisibleOverviewModules(rawModules, surface = uiStore.getState().surface) {
  const normalized = normalizeOverviewModules(rawModules);
  if (normalizeSurface(surface) !== 'aux_pane') {
    return normalized;
  }
  const filtered = normalized.filter((key) => key !== 'live_tasks');
  return filtered.length > 0 ? filtered : ['metrics'];
}

export const uiStore = createReactiveStore({
  surface: detectInitialSurface(),
  activeView: 'overview',
  monitorVisible: true,
  stepsSubTab: 'steps', // 'steps' | 'models'
  settingsSubTab: 'general', // 'general' | 'structure' | 'other'
  settingsStructureTab: 'mount', // 'mount' (CLI Status Bar) | 'overview' | 'steps'
  selectedAgentScope: 'all', // 'all' | 'main' | <subagent cascadeId>
  ctxInspectorAgentId: 'auto', // 'auto' | 'main' | <subagent cascadeId>
});

export function isAuxPaneSurface(state = uiStore.getState()) {
  return normalizeSurface(state?.surface) === 'aux_pane';
}

export function setSurface(nextSurface) {
  const normalized = normalizeSurface(nextSurface);
  const prev = uiStore.getState();
  if (normalized === 'aux_pane' && prev.activeView === 'consumption') {
    uiStore.setState({ surface: normalized, activeView: 'overview' });
    return;
  }
  if (prev.surface !== normalized) {
    uiStore.setState({ surface: normalized });
  }
}

export function getVisibleMonitorView(state = uiStore.getState()) {
  return state.monitorVisible ? state.activeView : null;
}
