# ui

## Overview

Build setup for the GitLab MR Dashboard MCP App. Vite bundles `app.html` and `src/` into one self-contained HTML file, `dist/app.html`. The server serves that file as the MCP resource `ui://gitlab/mr-dashboard.html` (see `../server/main.ts`). `dist/` is committed build output, and it must be rebuilt whenever `src/` changes.

## Interface

- Build entry: the Rollup input is `app.html`, with the Vite root set to this directory. `app.html` provides `<div id="root">` and loads `./src/main.tsx` [vite.config.ts:rootDir] [app.html:#root].
- Output: a single HTML file in `dist/`. The plugins are `react()` then `viteSingleFile()`, which inline all JS and CSS [vite.config.ts:defineConfig].
- `__PLUGIN_VERSION__` is defined as `JSON.stringify(pluginVersion)`. The value comes from the `version` field of `../plugin.json` [vite.config.ts:pluginVersion] [vite.config.ts:pluginManifest].
- The build runs through the `build:ui` script (`vite build --config ui/vite.config.ts`). The type check runs through the `typecheck` script (`tsc && tsc -p ui/tsconfig.json`) [../package.json:build:ui] [../package.json:typecheck].
- Subdirectories:
  - [src](./src/EGM.md): the React app. The entry point is `main.tsx`; `ServerBridge` in `bridge.ts` wraps the host API (tool calls capped at 4 in flight, `sendMessage`, `updateModelContext`, `openLink`); `types.ts` holds the wire types; `components/` and `lib/` are documented in their own contracts.

## Invariants

- `pluginVersion` is the trimmed manifest `version` when it is a non-empty string, otherwise `'0.0.0'`. A missing or malformed `../plugin.json` makes the config throw at load time [vite.config.ts:pluginVersion] [vite.config.ts:pluginManifest].
- Build settings: `cssCodeSplit: false`, `assetsInlineLimit: 100_000_000` (effectively every asset is inlined), `target: 'es2022'`, `minify: true`, and `emptyOutDir: true` [vite.config.ts:defineConfig].
- The UI TypeScript config uses `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `noEmit`, `jsx: 'react-jsx'`, and `moduleResolution: 'bundler'`. It includes `src` and `vite.config.ts` [tsconfig.json:compilerOptions] [tsconfig.json:include].

## Side Effects

- When Vite loads the config, it reads `../plugin.json` synchronously [vite.config.ts:pluginManifest].
- `build:ui` empties `dist/` and then writes `dist/app.html` [vite.config.ts:defineConfig].

## Verification

- Run: `pnpm --filter gitlab build:ui`
- Run: `pnpm --filter gitlab typecheck`
- Run: `pnpm --filter gitlab test`
