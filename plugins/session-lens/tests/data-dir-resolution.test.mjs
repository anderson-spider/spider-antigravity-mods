import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

const CONFIG_URL = new URL('../backend/config.mjs', import.meta.url).href;
const tempDirs = [];

function makeGeminiDir() {
  const dir = mkdtempSync(join(tmpdir(), 'session-lens-datadir-'));
  tempDirs.push(dir);
  return dir;
}

/**
 * Resolves `DATA_DIR` in a fresh production-mode process, the way the MCP server
 * (`pluginData` set) or the CLI statusLine (`pluginData` unset) would.
 */
function resolveDataDir(geminiDir, pluginData, extraEnv = {}) {
  const env = { ...process.env };
  for (const key of [
    'SESSION_LENS_DATA_DIR',
    'USAGE_MONITOR_DATA_DIR',
    'ANTIGRAVITY_EXECUTABLE_DATA_DIR',
    'SESSION_LENS_PLUGIN_DATA',
    'USAGE_MONITOR_PLUGIN_DATA',
    'SESSION_LENS_RUNTIME_MODE',
    'USAGE_MONITOR_RUNTIME_MODE',
    'ANTIGRAVITY_LS_ADDRESS',
  ]) {
    delete env[key];
  }
  env.SESSION_LENS_RUNTIME_MODE = 'production';
  env.ANTIGRAVITY_GEMINI_DIR = geminiDir;
  if (pluginData !== undefined) env.SESSION_LENS_PLUGIN_DATA = pluginData;
  Object.assign(env, extraEnv);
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

describe('DATA_DIR resolution & legacy migration', () => {
  it('gives the MCP server and the CLI statusLine the same folder on a fresh CLI-only host', () => {
    const gemini = makeGeminiDir();
    mkdirSync(join(gemini, 'antigravity-cli'));
    const expected = join(gemini, 'antigravity-cli', 'sidecar_data', 'session-lens', 'panel', 'data');
    assert.equal(resolveDataDir(gemini, join(gemini, 'plugin-data')), expected);
    assert.equal(resolveDataDir(gemini, undefined), expected);
  });

  it('prefers the desktop panel folder whenever the antigravity root exists', () => {
    const gemini = makeGeminiDir();
    mkdirSync(join(gemini, 'antigravity'));
    mkdirSync(join(gemini, 'antigravity-cli'));
    const expected = join(gemini, 'antigravity', 'sidecar_data', 'session-lens', 'panel', 'data');
    assert.equal(resolveDataDir(gemini, join(gemini, 'plugin-data')), expected);
    assert.equal(resolveDataDir(gemini, undefined), expected);
  });

  it('keeps an existing CLI panel folder even when the antigravity root appears later', () => {
    const gemini = makeGeminiDir();
    const cliPanel = join(gemini, 'antigravity-cli', 'sidecar_data', 'session-lens', 'panel', 'data');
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

  it('supports SESSION_LENS_* env vars with fallback to legacy USAGE_MONITOR_* env vars', () => {
    const gemini = makeGeminiDir();
    const legacyDir = join(gemini, 'legacy-custom-dir');
    const newDir = join(gemini, 'new-custom-dir');
    assert.equal(
      resolveDataDir(gemini, undefined, { USAGE_MONITOR_DATA_DIR: legacyDir }),
      legacyDir
    );
    assert.equal(
      resolveDataDir(gemini, undefined, {
        USAGE_MONITOR_DATA_DIR: legacyDir,
        SESSION_LENS_DATA_DIR: newDir,
      }),
      newDir
    );
    const legacyPluginData = join(gemini, 'legacy-plugin-data');
    assert.equal(
      resolveDataDir(gemini, undefined, { USAGE_MONITOR_PLUGIN_DATA: legacyPluginData }),
      legacyPluginData
    );
  });

  it('copies legacy usage-monitor settings.json on first run without deleting the old directory or overwriting existing settings', () => {
    const gemini = makeGeminiDir();
    const legacyDir = join(gemini, 'antigravity', 'sidecar_data', 'usage-monitor', 'panel', 'data');
    mkdirSync(legacyDir, { recursive: true });
    const legacySettings = JSON.stringify({ language: 'pt-BR', themeAccent: 'emerald', settingsSchemaVersion: 2 });
    writeFileSync(join(legacyDir, 'settings.json'), legacySettings, 'utf8');
    writeFileSync(join(legacyDir, 'usage_cache.json'), '{"legacy":true}', 'utf8');

    const resolved = resolveDataDir(gemini, undefined);
    const expected = join(gemini, 'antigravity', 'sidecar_data', 'session-lens', 'panel', 'data');
    assert.equal(resolved, expected);
    assert.equal(existsSync(join(expected, 'settings.json')), true);
    assert.equal(readFileSync(join(expected, 'settings.json'), 'utf8'), legacySettings);
    // Legacy directory and files must remain intact.
    assert.equal(existsSync(join(legacyDir, 'settings.json')), true);
    assert.equal(existsSync(join(legacyDir, 'usage_cache.json')), true);
    // Cache is NOT copied (re-extracted fresh under v11-tool-telemetry).
    assert.equal(existsSync(join(expected, 'usage_cache.json')), false);

    // Subsequent runs must NOT overwrite user-modified session-lens settings.json.
    const updatedSettings = JSON.stringify({ language: 'en-US', themeAccent: 'host', settingsSchemaVersion: 3 });
    writeFileSync(join(expected, 'settings.json'), updatedSettings, 'utf8');
    assert.equal(resolveDataDir(gemini, undefined), expected);
    assert.equal(readFileSync(join(expected, 'settings.json'), 'utf8'), updatedSettings);
  });
});
