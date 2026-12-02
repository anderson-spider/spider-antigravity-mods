# Claude Agent UI

## Overview

The build root of the Claude Agent MCP App. Vite bundles `app.html` and `./src` into one self-contained `dist/app.html`, with all JS, CSS, and assets inlined.

The server serves that file as the `ui://claude-agent/app.html` resource (see `../server/EGM.md`). `dist/` is a build artifact that ships with the plugin.

## Interface

- `[vite.config.ts:defineConfig]` is the Vite configuration:
  - `root` is this directory.
  - `plugins` are `react()` and `viteSingleFile()`.
  - `build.rollupOptions.input` is `app.html`.
  - `build.outDir` is `dist`.
- `[vite.config.ts:define.__PLUGIN_VERSION__]` is a compile-time constant set to the plugin version. `src/env.d.ts` declares it.
- `[app.html:#root]` is the HTML entry. It has a `<div id="root">` and the single module script `./src/main.tsx`.
- `[tsconfig.json:compilerOptions]` is used for type checking only (`noEmit`). Settings: `jsx: react-jsx`, `moduleResolution: bundler`, `strict`, `noUncheckedIndexedAccess`. It includes `src` and `vite.config.ts`.
- Child contract: [src](./src/EGM.md), the app source: `ServerBridge`, wire types, components, and helpers.

## Invariants

- `[vite.config.ts:pluginVersion]` is the trimmed `version` from `../plugin.json`. It falls back to `'0.0.0'` when the field is missing or blank. A missing or malformed `plugin.json` makes the config fail to load.
- `[vite.config.ts:build]` produces a single-file bundle: `viteSingleFile()`, `cssCodeSplit: false`, and `assetsInlineLimit: 100_000_000`. The build targets `es2022` and is minified.
- `[vite.config.ts:build.emptyOutDir]` is `true`, so `dist/` is cleared on every build.
- After any UI change, rebuild `dist/` with `build:ui`. The server reads `../ui/dist/app.html` at startup (see `../server/EGM.md`).

## Side Effects

- `[vite.config.ts:pluginManifest]` reads `../plugin.json` from disk when the config is evaluated.
- `[vite.config.ts:build.outDir]` clears and rewrites `ui/dist/` during `pnpm --filter claude-agent build:ui`.

## Verification

- Run: `pnpm --filter claude-agent build:ui`
- Run: `pnpm --filter claude-agent typecheck` (runs `tsc -p ui/tsconfig.json` after the server check)
