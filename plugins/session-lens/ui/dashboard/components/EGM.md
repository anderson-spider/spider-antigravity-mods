# Dashboard Components

## Overview

Reusable dashboard building blocks, grouped by role. Most components are `defineComponent` factories (`../core/component.js`). Charts are plain factories that return `{ el, update, destroy }`. `ui/FourSegmentBar.js` (`createFourSegmentBar`) is a plain factory that returns only `{ el, update }`. Telemetry flows one way: views and registries push it in through props or `refs.update(...)`. Only `layout/TopSessionHeader.js` subscribes to stores directly. A few widgets also write back: `widgets/LiveActivityWidget.js` writes `uiStore` and calls `selectConversation` on a title click, and `widgets/ContextWindowWidget.js` writes `uiStore.ctxInspectorAgentId` when no `setCtxAgentId` prop is given.

## Subdirectories & Boundaries

- charts: [./charts/EGM.md](./charts/EGM.md). SVG step charts (line, and LOESS/OLS fit with a confidence band) and the consumption trend area/heatmap chart.
- layout: [./layout/EGM.md](./layout/EGM.md). Top session header with the conversation selector, sync status and forced refresh. It writes to stores and calls `selectConversation` and `fetchTelemetry`.
- settings: [./settings/EGM.md](./settings/EGM.md). Collapsible section, drag-sortable slot list, accent picker, and the mock telemetry for structure previews.
- ui: [./ui/EGM.md](./ui/EGM.md). Input and navigation primitives (select, segmented control, pill nav, number and date-time inputs) that emit `update:modelValue`, plus a custom scrollbar and display-only segment bars that do not emit.
- widgets: [./widgets/EGM.md](./widgets/EGM.md). Overview panels (metrics, context window, quotas, live activity, session health), the capsule bar preview and the virtualized step table. `LiveActivityWidget` and `ContextWindowWidget` can write to `uiStore`, and `LiveActivityWidget` can call `selectConversation`.
