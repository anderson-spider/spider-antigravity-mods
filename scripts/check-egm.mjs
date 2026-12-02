#!/usr/bin/env node
/**
 * Validates the Elephant-Goldfish Model (EGM) architecture contracts: every
 * `EGM.md` file in the repository. For each contract it checks that:
 *   - the first heading is a single `# ` title;
 *   - fenced code blocks are balanced;
 *   - every relative Markdown link points to an existing file or folder;
 *   - every `[file:symbol]` citation names an existing file (relative to the
 *     contract's folder or the repository root) whose text contains the symbol.
 * Citations whose path contains `*` are skipped. Text inside fenced code blocks
 * is ignored, and inline code spans are ignored for link checks.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONTRACT_FILENAME = 'EGM.md';
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '_site']);

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;
const CITATION_RE =
  /\[([A-Za-z0-9_.\/*-]+\.(?:ts|tsx|js|mjs|cjs|json|html|css|yml|yaml|md))(?::([^\]\s]+))?\](?!\()/g;
const CODE_SPAN_RE = /(`+)[^`]*?\1/g;
const FENCE_RE = /^\s*(```|~~~)/;

/** Recursively lists contract files, skipping hidden, build-output, and dependency folders. */
export function findContractFiles(rootDir) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name === CONTRACT_FILENAME) {
        found.push(join(dir, entry.name));
      }
    }
  };
  walk(rootDir);
  return found.sort();
}

function isExternalTarget(target) {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#');
}

/** Splits a citation symbol such as `Class.method`, `App/onAppCreated`, or `#root` into the names to look for. */
export function citationSymbolParts(symbol) {
  const core = symbol.split(/[ (]/)[0];
  return core.split(/[.#/]/).filter(Boolean);
}

function resolveCitedFile(citedPath, contractDir, rootDir) {
  for (const candidate of [resolve(contractDir, citedPath), resolve(rootDir, citedPath)]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/** Checks one contract file. Returns `{ citations, errors }`; each error is `path:line: message`. */
export function checkContractFile(filePath, { rootDir = DEFAULT_ROOT } = {}) {
  const errors = [];
  const contractDir = dirname(filePath);
  const label = relative(rootDir, filePath).split(sep).join('/');
  const sourceCache = new Map();
  let citations = 0;
  let inFence = false;
  let fenceLine = 0;
  let sawHeading = false;

  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      fenceLine = lineNo;
      return;
    }
    if (inFence) return;

    if (!sawHeading && /^#{1,6}\s/.test(line)) {
      sawHeading = true;
      if (!/^# \S/.test(line)) errors.push(`${label}:${lineNo}: the first heading must be a single "# " title`);
    }

    const withoutCode = line.replace(CODE_SPAN_RE, '');
    for (const match of withoutCode.matchAll(LINK_RE)) {
      const target = match[1].replace(/^<|>$/g, '');
      if (isExternalTarget(target)) continue;
      const targetPath = decodeURIComponent(target.split('#')[0]);
      if (!targetPath) continue;
      if (!existsSync(resolve(contractDir, targetPath))) {
        errors.push(`${label}:${lineNo}: broken link "${target}"`);
      }
    }

    for (const match of line.matchAll(CITATION_RE)) {
      const [, citedPath, symbol] = match;
      if (citedPath.includes('*')) continue;
      citations += 1;
      const sourcePath = resolveCitedFile(citedPath, contractDir, rootDir);
      if (!sourcePath) {
        errors.push(`${label}:${lineNo}: cited file "${citedPath}" does not exist`);
        continue;
      }
      if (!symbol) continue;
      if (!sourceCache.has(sourcePath)) sourceCache.set(sourcePath, readFileSync(sourcePath, 'utf8'));
      const source = sourceCache.get(sourcePath);
      const missing = citationSymbolParts(symbol).filter((part) => !source.includes(part));
      if (missing.length > 0) {
        errors.push(`${label}:${lineNo}: "${missing.join('", "')}" not found in cited file "${citedPath}"`);
      }
    }
  });

  if (inFence) errors.push(`${label}:${fenceLine}: unclosed fenced code block`);
  if (!sawHeading) errors.push(`${label}:1: missing "# " title`);
  return { citations, errors };
}

/** Checks every contract under `rootDir`. */
export function checkEgmContracts({ rootDir = DEFAULT_ROOT } = {}) {
  const resolvedRoot = resolve(rootDir);
  const files = findContractFiles(resolvedRoot);
  const errors = [];
  let citations = 0;
  for (const file of files) {
    const result = checkContractFile(file, { rootDir: resolvedRoot });
    citations += result.citations;
    errors.push(...result.errors);
  }
  return { ok: errors.length === 0, files: files.length, citations, errors };
}

function parseArgs(argv) {
  const args = { help: false, rootDir: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--root' || arg.startsWith('--root=')) {
      const inline = arg !== '--root';
      const value = inline ? arg.slice('--root='.length) : argv[i + 1];
      if (!value) throw new Error('--root requires a directory');
      args.rootDir = resolve(value);
      if (!inline) i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const { help, rootDir } = parseArgs(process.argv.slice(2));
    if (help) {
      console.log('Usage: node scripts/check-egm.mjs [--root <dir> | --root=<dir>]');
      process.exit(0);
    }
    const result = checkEgmContracts({ rootDir });
    if (!result.ok) {
      console.error(`EGM contract check failed (${result.errors.length} issue(s)):`);
      for (const err of result.errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    console.log(`EGM contract check passed (${result.files} contracts, ${result.citations} citations).`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
