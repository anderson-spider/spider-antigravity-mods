/**
 * @fileoverview Root Application Shell (App.js).
 * Combines the compact dual-layer header (TopSessionHeader + TopLongPillNav)
 * and single-viewport functional views.
 */

import { defineComponent } from './core/component.js';
import { h, patchAttr } from './core/domPatch.js';
import { i18nStore } from './i18n/index.js';
import {
  resolveScopedConversation,
  selectConversation,
  telemetryStore,
} from './store/telemetryStore.js';
import { getViewTabs, isAuxPaneSurface, uiStore } from './store/uiStore.js';
import { TopSessionHeader } from './components/layout/TopSessionHeader.js';
import { TopLongPillNav } from './components/ui/TopLongPillNav.js';
import { LiveOverviewView } from './views/LiveOverviewView.js';
import { ConsumptionView } from './views/ConsumptionView.js';
import { StepsDetailView } from './views/StepsDetailView.js';
import { SettingsView } from './views/SettingsView.js';

export const App = defineComponent({
  name: 'App',
  setup({ onCleanup }) {
    const sessionHeader = TopSessionHeader();
    const topPillNav = TopLongPillNav({
      modelValue: uiStore.getState().activeView,
      items: getViewTabs(uiStore.getState().surface),
      onUpdateModelValue: (nextView) => {
        if (nextView === 'consumption' && isAuxPaneSurface()) return;
        uiStore.setState({ activeView: nextView });
      },
    });

    const overviewView = LiveOverviewView();
    const consumptionView = ConsumptionView();
    const stepsView = StepsDetailView();
    const settingsView = SettingsView();

    const viewMap = {
      overview: overviewView.el,
      consumption: consumptionView.el,
      steps: stepsView.el,
      settings: settingsView.el,
    };

    const stageEl = h('div', { className: 'viewport-stage' }, [
      overviewView.el,
      consumptionView.el,
      stepsView.el,
      settingsView.el,
    ]);

    const shellEl = h('main', { className: 'app-shell' }, [
      h('div', { className: 'top-deck' }, [sessionHeader.el, topPillNav.el]),
      stageEl,
    ]);

    function syncStepsBadge() {
      const uiSt = uiStore.getState();
      const scopeForBadge = uiSt.activeView === 'steps' ? uiSt.selectedAgentScope : 'all';
      const { scopedConv } = resolveScopedConversation(
        telemetryStore.getState().telemetry,
        scopeForBadge,
        uiSt.ctxInspectorAgentId
      );
      const stepCount = scopedConv?.stepCount ?? 0;
      topPillNav.setProps({
        items: getViewTabs(uiSt.surface).map((tabItem) =>
          tabItem.value === 'steps'
            ? { ...tabItem, badge: stepCount > 0 ? stepCount : '' }
            : tabItem
        ),
      });
    }

    const unsubUi = uiStore.subscribe(
      (st) => st.activeView,
      (activeView) => {
        topPillNav.setValue(activeView);
        for (const [key, paneEl] of Object.entries(viewMap)) {
          patchAttr(paneEl, 'hidden', key !== activeView);
        }
        if (activeView === 'overview') {
          overviewView.refs?.viewScrollbar?.refresh();
        } else if (activeView === 'consumption') {
          consumptionView.refs?.viewScrollbar?.refresh();
        } else if (activeView === 'steps') {
          stepsView.refs?.refreshStepTableViewport?.();
          stepsView.refs?.stepsScroll?.refresh();
          stepsView.refs?.modelsScroll?.refresh();
        } else if (activeView === 'settings') {
          settingsView.refs?.viewScrollbar?.refresh();
        }
        syncStepsBadge();
      }
    );

    const unsubStepCount = telemetryStore.subscribe(
      (st) => ({
        stepCount: st.telemetry?.activeConversation?.stepCount ?? 0,
        totalStepsAllAgents: st.telemetry?.activeConversation?.totalStepsAllAgents ?? 0,
        subagentCount: st.telemetry?.activeConversation?.subagentCount ?? 0,
      }),
      () => {
        syncStepsBadge();
      }
    );

    const unsubScopeBadge = uiStore.subscribe(
      (st) => st.selectedAgentScope,
      () => syncStepsBadge()
    );

    const unsubSurface = uiStore.subscribe(
      (st) => st.surface,
      () => syncStepsBadge()
    );

    const unsubI18n = i18nStore.subscribe(
      (st) => st.locale,
      () => {
        syncStepsBadge();
      }
    );

    const VALID_NAV_TABS = new Set(['overview', 'consumption', 'steps', 'settings']);
    const unsubToolNav =
      typeof window !== 'undefined' && typeof window.mcpBridge?.onToolNavigation === 'function'
        ? window.mcpBridge.onToolNavigation((nav) => {
            if (!nav || typeof nav !== 'object') return;
            if (typeof nav.tab === 'string' && VALID_NAV_TABS.has(nav.tab)) {
              const targetTab = nav.tab === 'consumption' && isAuxPaneSurface() ? 'overview' : nav.tab;
              uiStore.setState({ activeView: targetTab });
            }
            if (typeof nav.conversationId === 'string' && nav.conversationId.trim()) {
              void selectConversation(nav.conversationId.trim());
            }
          })
        : null;

    onCleanup(() => {
      unsubToolNav?.();
      unsubUi();
      unsubStepCount();
      unsubScopeBadge();
      unsubSurface();
      unsubI18n();
      sessionHeader.destroy();
      topPillNav.destroy();
      overviewView.destroy();
      consumptionView.destroy();
      stepsView.destroy();
      settingsView.destroy();
    });

    return {
      el: shellEl,
      refs: {
        sessionHeader,
        topPillNav,
        overviewView,
        consumptionView,
        stepsView,
        settingsView,
      },
    };
  },
});
