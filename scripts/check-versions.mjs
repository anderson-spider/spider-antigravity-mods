#!/usr/bin/env node
/**
 * Verifies version consistency across plugin manifests, changelogs,
 * root README.md plugin table, and any hardcoded version literals in
 * server/UI runtime source files.
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEMVER_REGEX = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const SOURCE_FILES_TO_SCAN = [
  'server/mcp.ts',
  'mcp/server.mjs',
  'ui/src/components/App.tsx',
  'mcp/ui-bridge-entry.mjs',
  'ui/health-card/main.js',
  'server/session-manager.ts',
];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripCommentsPreservingLines(source) {
  // Replace comments with spaces/newlines so line numbers remain exact.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/^\s*\/\/.*$/gm, '');
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Extracts the top/latest level-2 version heading from CHANGELOG.md.
 * Supports `## X.Y.Z` and `## [X.Y.Z]` (with optional date or link suffix).
 */
export function extractTopChangelogVersion(changelogContent) {
  const lines = changelogContent.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const headingMatch = line.match(/^\s*##\s+(.+?)\s*$/);
    if (!headingMatch) continue;
    const rawHeading = headingMatch[1];
    const tokenMatch = rawHeading.match(/^\[?([^\]\s(]+)\]?(?:\s|\(|$)/);
    return tokenMatch ? tokenMatch[1] : rawHeading;
  }
  return null;
}

/**
 * Parses plugin -> version entries from the root README.md markdown table.
 */
export function parseReadmePluginVersions(readmeContent) {
  const versions = new Map();
  const lines = readmeContent.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());

    if (cells.length < 2) continue;
    if (/^:?-{2,}:?$/.test(cells[0]) || /^plugin$/i.test(cells[0])) continue;

    const pluginCell = cells[0];
    const versionCell = cells[1];

    const pathMatch = pluginCell.match(/(?:\.\/)?plugins\/([a-z0-9][a-z0-9-]*)/i);
    const codeMatch = pluginCell.match(/`([a-z0-9][a-z0-9-]*)`/i);
    const pluginName = pathMatch?.[1] ?? codeMatch?.[1];
    if (!pluginName) continue;

    const versionMatch = versionCell.match(/^`([^`]+)`$/);
    versions.set(pluginName, {
      rawVersionCell: versionCell,
      version: versionMatch ? versionMatch[1] : null,
    });
  }

  return versions;
}

/**
 * Scans a source file for hardcoded version string literals.
 * Dynamic reads from plugin.json or __PLUGIN_VERSION__ are ignored.
 */
export function findHardcodedVersionLiterals(sourceContent) {
  const cleaned = stripCommentsPreservingLines(sourceContent);
  const findings = [];

  const patterns = [
    {
      label: 'version constant',
      regex: /(?:^|[;\n])\s*(?:export\s+)?(?:const|let|var)\s+(SERVER_VERSION|MCP_APP_VERSION|APP_VERSION)\s*(?::\s*[^=]+)?=\s*(['"])([^'"]+)\2/gm,
      nameGroup: 1,
      valueGroup: 3,
    },
    {
      label: 'metadata version',
      regex: /\b(appInfo|clientInfo|serverInfo)\s*:\s*\{[^}]*?\bversion\s*:\s*(['"])([^'"]+)\2/g,
      nameGroup: 1,
      valueGroup: 3,
    },
    {
      label: 'App constructor version',
      regex: /\bnew\s+(App)\s*\(\s*\{[^}]*?\bversion\s*:\s*(['"])([^'"]+)\2/g,
      nameGroup: 1,
      valueGroup: 3,
    },
  ];

  for (const { label, regex, nameGroup, valueGroup } of patterns) {
    let match;
    while ((match = regex.exec(cleaned)) !== null) {
      findings.push({
        label,
        identifier: match[nameGroup],
        version: match[valueGroup],
        line: lineNumberAt(cleaned, match.index),
      });
    }
  }

  return findings;
}

/**
 * Checks all plugins under `<rootDir>/plugins/*`.
 */
export function checkVersions({ rootDir = DEFAULT_ROOT } = {}) {
  const resolvedRoot = resolve(rootDir);
  const pluginsDir = join(resolvedRoot, 'plugins');
  const readmePath = join(resolvedRoot, 'README.md');
  const errors = [];
  const checkedPlugins = [];

  if (!existsSync(pluginsDir)) {
    return {
      ok: false,
      rootDir: resolvedRoot,
      plugins: checkedPlugins,
      errors: [`Missing plugins directory: ${pluginsDir}`],
    };
  }

  const pluginDirs = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (pluginDirs.length === 0) {
    errors.push(`No plugin directories found in ${pluginsDir}`);
  }

  let readmeVersions = new Map();
  let readmeLoaded = false;
  if (!existsSync(readmePath)) {
    errors.push(`Missing root README.md at ${readmePath}`);
  } else {
    const readmeContent = readFileSync(readmePath, 'utf8');
    readmeVersions = parseReadmePluginVersions(readmeContent);
    readmeLoaded = true;
  }

  for (const dirName of pluginDirs) {
    const pluginPath = join(pluginsDir, dirName);
    const manifestPath = join(pluginPath, 'plugin.json');

    if (!existsSync(manifestPath)) {
      errors.push(`[${dirName}] Missing plugin.json (${manifestPath})`);
      continue;
    }

    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      errors.push(
        `[${dirName}] Failed to parse plugin.json: ${error instanceof Error ? error.message : String(error)}`
      );
      continue;
    }

    if (!manifest || typeof manifest !== 'object') {
      errors.push(`[${dirName}] plugin.json must be a JSON object`);
      continue;
    }

    if (typeof manifest.name !== 'string' || manifest.name !== dirName) {
      errors.push(
        `[${dirName}] plugin.json "name" (${JSON.stringify(manifest.name)}) must match directory "${dirName}"`
      );
    }

    const version = manifest.version;
    if (typeof version !== 'string' || !SEMVER_REGEX.test(version)) {
      errors.push(
        `[${dirName}] plugin.json "version" (${JSON.stringify(version)}) is not valid strict SemVer`
      );
      continue;
    }

    checkedPlugins.push({ name: dirName, version });

    // Check CHANGELOG.md top heading
    const changelogPath = join(pluginPath, 'CHANGELOG.md');
    if (!existsSync(changelogPath)) {
      errors.push(`[${dirName}] Missing CHANGELOG.md`);
    } else {
      const changelogContent = readFileSync(changelogPath, 'utf8');
      const topVersion = extractTopChangelogVersion(changelogContent);
      if (topVersion !== version) {
        errors.push(
          `[${dirName}] CHANGELOG.md top heading version (${topVersion ?? 'none'}) does not match plugin.json (${version})`
        );
      }
    }

    // Check root README.md plugin table
    if (readmeLoaded) {
      const readmeEntry = readmeVersions.get(dirName);
      if (!readmeEntry) {
        errors.push(`[${dirName}] Missing entry in root README.md plugins table`);
      } else if (readmeEntry.version !== version) {
        errors.push(
          `[${dirName}] root README.md table has ${readmeEntry.rawVersionCell}, expected \`${version}\``
        );
      }
    }

    // Scan known server/UI source files for stale hardcoded literals
    for (const relFile of SOURCE_FILES_TO_SCAN) {
      const absFile = join(pluginPath, relFile);
      if (!existsSync(absFile)) continue;
      const content = readFileSync(absFile, 'utf8');
      const literals = findHardcodedVersionLiterals(content);
      for (const literal of literals) {
        if (literal.version !== version) {
          errors.push(
            `[${dirName}] ${relFile}:${literal.line} has hardcoded ${literal.identifier}="${literal.version}", expected "${version}" or dynamic plugin.json/__PLUGIN_VERSION__ read`
          );
        }
      }
    }
  }

  // Also ensure README.md doesn't list an unknown plugin row
  if (readmeLoaded) {
    const dirSet = new Set(pluginDirs);
    for (const name of readmeVersions.keys()) {
      if (!dirSet.has(name) && !new RegExp(`^${escapeRegex(name)}$`).test('Plugin')) {
        errors.push(`[${name}] Listed in root README.md plugins table but plugins/${name} does not exist`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    rootDir: resolvedRoot,
    plugins: checkedPlugins,
    errors,
  };
}

function parseArgs(argv) {
  let rootDir = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { help: true, rootDir };
    }
    if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --root');
      }
      rootDir = resolve(next);
      i += 1;
      continue;
    }
    if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) throw new Error('Missing value for --root');
      rootDir = resolve(value);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return { help: false, rootDir };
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
      console.log('Usage: node scripts/check-versions.mjs [--root <dir>]');
      process.exit(0);
    }
    const result = checkVersions({ rootDir });
    if (!result.ok) {
      console.error(`Version check failed (${result.errors.length} issue(s)):`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      process.exit(1);
    }
    const summary = result.plugins.map((p) => `${p.name}@${p.version}`).join(', ');
    console.log(`Version check passed (${result.plugins.length} plugins: ${summary}).`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
