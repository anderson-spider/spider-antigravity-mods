import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

const CONFIG_URL = new URL('../backend/config.mjs', import.meta.url).href;
const tempDirs = [];

function makeGeminiDir() {
  const dir = mkdtempSync(join(tmpdir(), 'usage-monitor-datadir-'));
  tempDirs.push(dir);
  return dir;
}

/**
 * Resolves `DATA_DIR` in a fresh production-mode process, the way the MCP server
 * (`pluginData` set) or the CLI statusLine (`pluginData` unset) would.
 */
function resolveDataDir(geminiDir, pluginData) {
  const env = { ...process.env };
  for (const key of [
    'USAGE_MONITOR_DATA_DIR',
    'ANTIGRAVITY_EXECUTABLE_DATA_DIR',
    'USAGE_MONITOR_PLUGIN_DATA',
    'ANTIGRAVITY_LS_ADDRESS',
  ]) {
    delete env[key];
  }
  env.USAGE_MONITOR_RUNTIME_MODE = 'production';
  env.ANTIGRAVITY_GEMINI_DIR = geminiDir;
  if (pluginData !== undefined) env.USAGE_MONITOR_PLUGIN_DATA = pluginData;
  return execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const c = await import(${JSON.stringify(CONFIG_URL)}); process.stdout.write(c.DATA_DIR);`,
    ],
    { env, encoding: 'utf8' }
  );
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe('DATA_DIR resolution', () => {
  it('gives the MCP server and the CLI statusLine the same folder on a fresh CLI-only host', () => {
    const gemini = makeGeminiDir();
    mkdirSync(join(gemini, 'antigravity-cli'));
    const expected = join(gemini, 'antigravity-cli', 'sidecar_data', 'usage-monitor', 'panel', 'data');
    assert.equal(resolveDataDir(gemini, join(gemini, 'plugin-data')), expected);
    assert.equal(resolveDataDir(gemini, undefined), expected);
  });

  it('prefers the desktop panel folder whenever the antigravity root exists', () => {
    const gemini = makeGeminiDir();
    mkdirSync(join(gemini, 'antigravity'));
    mkdirSync(join(gemini, 'antigravity-cli'));
    const expected = join(gemini, 'antigravity', 'sidecar_data', 'usage-monitor', 'panel', 'data');
    assert.equal(resolveDataDir(gemini, join(gemini, 'plugin-data')), expected);
    assert.equal(resolveDataDir(gemini, undefined), expected);
  });

  it('keeps an existing CLI panel folder even when the antigravity root appears later', () => {
    const gemini = makeGeminiDir();
    const cliPanel = join(gemini, 'antigravity-cli', 'sidecar_data', 'usage-monitor', 'panel', 'data');
    mkdirSync(cliPanel, { recursive: true });
    mkdirSync(join(gemini, 'antigravity'));
    assert.equal(resolveDataDir(gemini, join(gemini, 'plugin-data')), cliPanel);
  });

  it('uses ${PLUGIN_DATA} only when no Antigravity root exists, and never an unexpanded value', () => {
    const gemini = makeGeminiDir();
    const pluginData = join(gemini, 'plugin-data');
    assert.equal(resolveDataDir(gemini, pluginData), pluginData);
    assert.notEqual(resolveDataDir(gemini, '${PLUGIN_DATA}'), '${PLUGIN_DATA}');
  });
});
