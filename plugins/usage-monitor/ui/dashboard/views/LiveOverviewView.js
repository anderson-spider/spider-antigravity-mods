/**
 * @fileoverview View 1: Decoupled `LiveOverviewView.js` (实时监控视图).
 * Acts as a lightweight host container delegating all telemetry cards
 * (`metrics`, `context`, `quotas`, `live_tasks`) to `widgetRegistry.js` (`a` calls `b`),
 * allowing users to freely reorder or remove any module down to 1 item.
 */

import {
  defineComponent } from '../core/component.js';
import { h } from '../core/domPatch.js';
import { i18nStore } from '../i18n/index.js';
import { createDynamicWidgetHost } from '../registries/widgetRegistry.js';
import { telemetryStore } from '../store/telemetryStore.js';
import {
  DEFAULT_OVERVIEW_MODULES,
  normalizeOverviewModules,
} from '../../../shared/settings-normalization.mjs';
import { getVisibleMonitorView, getVisibleOverviewModules, uiStore } from '../store/uiStore.js';
import { CustomScrollbar } from '../components/ui/CustomScrollbar.js';

export { CTX_CHANNEL_DEFS } from '../components/widgets/ContextWindowWidget.js';
export {
  QUOTA_WINDOW_5H_MS,
  QUOTA_WINDOW_WEEKLY_MS,
  buildQuotaPoolItems,
  computeQuotaPace,
  createPoolQuotaRow,
  formatQuotaPaceSummary,
  formatQuotaSummaryFooter,
  quotaPoolRowSig,
  syncPoolQuotaRow,
} from '../components/widgets/QuotaPoolsWidget.js';

export const LiveOverviewView = defineComponent({
  name: 'LiveOverviewView',
  setup({ onCleanup }) {
    const overviewInner = h('div', {
      className: 'overview-modules-host',
    });

    const widgetHost = createDynamicWidgetHost({
      containerEl: overviewInner,
      mode: 'overview',
      isVisibleFn: () => getVisibleMonitorView() === 'overview',
      initialModuleKeys: getVisibleOverviewModules(
        DEFAULT_OVERVIEW_MODULES,
        uiStore.getState().surface
      ),
    });

    const viewScrollbar = CustomScrollbar({
      contentEl: overviewInner,
      className: 'view-pane',
    });

    let latestData = null;
    let isDirty = false;
    let countdownTickTimer = null;

    function stopCountdownTicker() {
      if (countdownTickTimer) {
        clearInterval(countdownTickTimer);
        countdownTickTimer = null;
      }
    }

    function ensureCountdownTicker() {
      if (getVisibleMonitorView() !== 'overview') {
        stopCountdownTicker();
        return;
      }
      if (!countdownTickTimer) {
        countdownTickTimer = setInterval(() => {
          if (getVisibleMonitorView() === 'overview' && latestData) {
            renderData(latestData);
          }
        }, 30_000);
      }
    }

    function renderData(data) {
      if (!data) return;
      const moduleKeys = getVisibleOverviewModules(
        data.settings?.overviewModules,
        uiStore.getState().surface
      );
      const minuteTick = Math.floor(Date.now() / 30000);
      widgetHost.update({
        moduleKeys,
        data,
        minuteTick,
      });
      ensureCountdownTicker();
      viewScrollbar.refresh();
    }

    const unsubTelemetry = telemetryStore.subscribe(
      (st) => ({ telemetry: st.telemetry, minuteTick: st.minuteTick }),
      ({ telemetry: data }) => {
        latestData = data;
        if (getVisibleMonitorView() !== 'overview') {
          const stillRunning =
            (Array.isArray(data?.runningConversations) && data.runningConversations.length > 0) ||
            Boolean(
              data?.activeConversation?.isRunning ||
                data?.activeConversation?.aggregated?.isRunning
            );
          if (!stillRunning) {
            widgetHost.pauseTickers();
          }
          isDirty = true;
          return;
        }
        isDirty = false;
        renderData(data);
      }
    );

    let prevCtxTarget = uiStore.getState().ctxInspectorAgentId;
    let prevSurface = uiStore.getState().surface;

    const unsubView = uiStore.subscribe(
      (st) => ({
        activeView: getVisibleMonitorView(st),
        ctxInspectorAgentId: st.ctxInspectorAgentId,
        surface: st.surface,
      }),
      (slice) => {
        const scopeChanged = slice.ctxInspectorAgentId !== prevCtxTarget;
        const surfaceChanged = slice.surface !== prevSurface;
        prevCtxTarget = slice.ctxInspectorAgentId;
        prevSurface = slice.surface;

        if (slice.activeView !== 'overview') {
          widgetHost.pauseTickers();
          stopCountdownTicker();
          if (scopeChanged || surfaceChanged) isDirty = true;
          return;
        }
        ensureCountdownTicker();
        if (isDirty || scopeChanged || surfaceChanged) {
          isDirty = false;
          if (latestData) {
            renderData(latestData);
          } else {
            widgetHost.update({
              moduleKeys: getVisibleOverviewModules(DEFAULT_OVERVIEW_MODULES, slice.surface),
              data: null,
            });
          }
        } else {
          widgetHost.resumeTickers();
        }
      }
    );

    const unsubI18n = i18nStore.subscribe(
      (st) => st.locale,
      () => {
        if (getVisibleMonitorView() !== 'overview') {
          isDirty = true;
          // Refresh initial skeleton labels even before telemetry arrives
          if (!latestData) {
            widgetHost.update({
              moduleKeys: getVisibleOverviewModules(
                DEFAULT_OVERVIEW_MODULES,
                uiStore.getState().surface
              ),
              data: null,
            });
          }
          return;
        }
        if (latestData) {
          renderData(latestData);
        } else {
          widgetHost.update({
            moduleKeys: getVisibleOverviewModules(
              DEFAULT_OVERVIEW_MODULES,
              uiStore.getState().surface
            ),
            data: null,
          });
        }
      }
    );

    onCleanup(() => {
      stopCountdownTicker();
      unsubTelemetry();
      unsubView();
      unsubI18n();
      widgetHost.destroy();
      viewScrollbar.destroy();
    });

    return {
      el: viewScrollbar.el,
      refs: { viewScrollbar, widgetHost },
    };
  },
});
