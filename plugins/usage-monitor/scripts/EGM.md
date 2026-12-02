# usage-monitor/scripts

## Overview

Developer tooling for the plugin. `check-syntax.mjs` backs the plugin's
`typecheck` script in `../package.json`. It runs a syntax-only check with
`node --check`. It does not type-check anything.

## Interface
- `node scripts/check-syntax.mjs` (or `pnpm --filter usage-monitor typecheck`): takes no arguments or environment variables. It collects every `.mjs` and `.js` file under `backend`, `shared`, `cli`, `mcp`, `scripts`, `tests`, and `ui`, then runs `node --check` on each one. It exits 0 when every file passes and non-zero at the first failure. [check-syntax.mjs:collectJsFiles] [check-syntax.mjs:PLUGIN_DIR] [../package.json:scripts.typecheck]

## Invariants
- `PLUGIN_DIR` is resolved from `import.meta.url` (the parent of `scripts/`), so the result does not depend on the working directory. [check-syntax.mjs:PLUGIN_DIR]
- The script skips directories named `dist` or `node_modules` at any depth, and silently skips missing top-level directories. [check-syntax.mjs:collectJsFiles]
- Only files that match `/\.(?:mjs|js)$/` are checked. Entries are sorted with `localeCompare`, so the check order is deterministic. Symlinks are neither followed nor checked, because the script uses `Dirent.isDirectory()`/`isFile()`. [check-syntax.mjs:collectJsFiles]
- The child process uses `process.execPath` rather than a PATH lookup. The run stops at the first failure because the error from `execFileSync` is not caught. [check-syntax.mjs:files]

## Side Effects
- Reads directory listings with `existsSync` and recursive `readdirSync`. It writes no files. [check-syntax.mjs:collectJsFiles]
- Spawns `<process.execPath> --check <file>` once per file, one after another, with `stdio: 'inherit'`. Child output goes straight to the terminal. [check-syntax.mjs:files]

## Verification
- Run: `pnpm --filter usage-monitor typecheck`
