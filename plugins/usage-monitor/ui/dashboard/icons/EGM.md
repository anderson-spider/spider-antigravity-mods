# Dashboard Icons

## Overview

Inline SVG icon registry and the helpers that build icons and swap their shapes. No external icon assets are used, which keeps the single-file MCP App bundle self-contained.

## Interface

- `[SvgIcon.js:SVG_NS]` The SVG namespace URI. Charts also use it to call `createElementNS`.
- `[SvgIcon.js:createSvgIcon]` `createSvgIcon(name, { size = 14, className = '' }) -> SVGElement` with the class `svg-icon`.
- `[SvgIcon.js:patchSvgIcon]` `patchSvgIcon(svgEl, name) -> boolean`. Replaces the icon's shapes. Returns `false` when nothing changed.
- `[svgRegistry.js:SVG_ICON_DEFS]` A frozen map from icon name to `[{ tag: 'path'|'circle'|'rect', attrs }]` on a 16x16 grid. Names:
  - `pulse`, `shield`, `bolt`, `refresh`, `check`, `warning`
  - `chevron-down`, `chevron-up`, `chevron-right`, `chevron-left`
  - `layers`, `chart-bar`, `table`, `sliders`, `calendar`, `clock`
  - `plus`, `minus`, `dot`, `arrow-down`, `arrow-up`
  - `dock`, `close`, `copy`, `grip`

## Invariants

- `[SvgIcon.js:createSvgIcon]` Every icon uses `viewBox="0 0 16 16"`, `stroke="currentColor"`, `fill="none"` and `aria-hidden="true"`.
- `[SvgIcon.js:patchSvgIcon]` Does nothing when `svgEl.dataset.iconName === name`. Unknown names fall back to the `dot` icon.
- `[svgRegistry.js:SVG_ICON_DEFS]` Only the top-level map is frozen. The shape arrays inside it can still be mutated, so do not mutate them.

## Side Effects

- `[SvgIcon.js:patchSvgIcon]` Sets `svgEl.dataset.iconName` and replaces the element's children.
- `[svgRegistry.js:SVG_ICON_DEFS]` None: the module exports static data only.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Syntax and bundle: `pnpm --filter usage-monitor typecheck` and `pnpm --filter usage-monitor build:ui`
