import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildCatalog, extractReleaseNotes } from '../build-catalog.mjs';
import { buildSite, extractScreenshotsFromReadme, readPngDimensions } from '../build-site.mjs';
import { checkVersions } from '../check-versions.mjs';
import { packagePlugin, rewriteReadmeScreenshotLinks } from '../package-plugin.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPTS_DIR = join(REPO_ROOT, 'scripts');

const tempDirs = [];

function makeTempDir(prefix = 'release-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function hasBinary(cmd, args = ['--version']) {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  return !res.error && res.status === 0;
}

function listZipEntries(zipPath) {
  const out = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function readZipEntryText(zipPath, entryPath) {
  return execFileSync('unzip', ['-p', zipPath, entryPath], { encoding: 'utf8' });
}

function createValidRepoFixture(rootDir) {
  writeFile(
    join(rootDir, 'README.md'),
    [
      '# Test Repo',
      '',
      '| Plugin | Version | Description |',
      '| :--- | :--- | :--- |',
      '| [`alpha-plugin`](./plugins/alpha-plugin) | `0.1.3` | Alpha plugin |',
      '| [`claude-agent`](./plugins/claude-agent) | `0.6.1` | Claude Agent |',
      '| [`usage-monitor`](./plugins/usage-monitor) | `2.0.2` | Usage Monitor |',
      '',
    ].join('\n')
  );

  // 1. alpha-plugin fixture (dynamic SERVER_VERSION)
  writeFile(
    join(rootDir, 'plugins/alpha-plugin/plugin.json'),
    JSON.stringify({ name: 'alpha-plugin', version: '0.1.3', description: 'Alpha plugin desc' })
  );
  writeFile(
    join(rootDir, 'plugins/alpha-plugin/CHANGELOG.md'),
    '# Changelog\n\n## 0.1.3 - 2026-11-30\n\n- Dynamic version.\n'
  );
  writeFile(
    join(rootDir, 'plugins/alpha-plugin/server/mcp.ts'),
    "import { readFileSync } from 'node:fs';\nexport const SERVER_VERSION = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')).version ?? '0.0.0';\n"
  );

  // 2. claude-agent fixture (bracketed changelog + dynamic UI/clientInfo)
  writeFile(
    join(rootDir, 'plugins/claude-agent/plugin.json'),
    JSON.stringify({ name: 'claude-agent', version: '0.6.1', description: 'Claude agent desc' })
  );
  writeFile(
    join(rootDir, 'plugins/claude-agent/CHANGELOG.md'),
    '# Changelog\n\n## [0.6.1] - 2026-11-30\n\n### Fixed\n\n- Startup cache.\n'
  );
  writeFile(
    join(rootDir, 'plugins/claude-agent/README.md'),
    [
      '# Claude Agent',
      '![Logo](assets/logo.svg)',
      '![Shot 1](./assets/screenshots/session-monitor.png)',
      '![Shot 2](assets/screenshots/permission-approval.png)',
      '![External](https://example.com/assets/screenshots/external.png)',
    ].join('\n')
  );
  writeFile(join(rootDir, 'plugins/claude-agent/assets/logo.svg'), '<svg/>');
  writeFile(join(rootDir, 'plugins/claude-agent/assets/screenshots/session-monitor.png'), 'png1');
  writeFile(join(rootDir, 'plugins/claude-agent/assets/screenshots/permission-approval.png'), 'png2');
  writeFile(join(rootDir, 'plugins/claude-agent/package.json'), '{"name":"claude-agent"}');
  writeFile(join(rootDir, 'plugins/claude-agent/tsconfig.json'), '{}');
  writeFile(join(rootDir, 'plugins/claude-agent/.DS_Store'), 'junk');
  writeFile(join(rootDir, 'plugins/claude-agent/EGM.md'), '# claude-agent contract\n');
  writeFile(join(rootDir, 'plugins/claude-agent/server/EGM.md'), '# server contract\n');
  writeFile(join(rootDir, 'plugins/claude-agent/node_modules/pkg/index.js'), '');
  writeFile(join(rootDir, 'plugins/claude-agent/tests/mcp.test.ts'), '');
  writeFile(join(rootDir, 'plugins/claude-agent/server/helper.test.ts'), '');
  writeFile(
    join(rootDir, 'plugins/claude-agent/server/mcp.ts'),
    "export const SERVER_VERSION = readPluginVersion();\n"
  );
  writeFile(
    join(rootDir, 'plugins/claude-agent/server/session-manager.ts'),
    "const x = { clientInfo: { name: 'antigravity-claude-agent', version: SERVER_VERSION } };\n"
  );
  writeFile(
    join(rootDir, 'plugins/claude-agent/ui/src/components/App.tsx'),
    "const opts = { appInfo: { name: 'claude-agent-ui', version: typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev' } };\n"
  );
  writeFile(join(rootDir, 'plugins/claude-agent/ui/app.html'), '<html></html>');
  writeFile(join(rootDir, 'plugins/claude-agent/ui/tsconfig.json'), '{}');
  writeFile(join(rootDir, 'plugins/claude-agent/ui/vite.config.ts'), 'export default {};');
  writeFile(join(rootDir, 'plugins/claude-agent/ui/dist/app.html'), '<html>dist</html>');

  // 3. usage-monitor fixture
  writeFile(
    join(rootDir, 'plugins/usage-monitor/plugin.json'),
    JSON.stringify({ name: 'usage-monitor', version: '2.0.2', description: 'Usage monitor desc' })
  );
  writeFile(
    join(rootDir, 'plugins/usage-monitor/CHANGELOG.md'),
    '# Changelog\n\n## 2.0.2 - 2026-11-30\n\n- Dynamic `plugin.json` version and **startup** [cache](https://example.com).\n'
  );
  writeFile(
    join(rootDir, 'plugins/usage-monitor/README.md'),
    '![Dash](./assets/screenshots/dashboard-overview.png)\n![Logo](./assets/logo.svg)\n'
  );
  writeFile(join(rootDir, 'plugins/usage-monitor/LICENSE'), 'GPL-3.0');
  writeFile(join(rootDir, 'plugins/usage-monitor/pricing-catalog.json'), '{}');
  writeFile(join(rootDir, 'plugins/usage-monitor/assets/logo.svg'), '<svg/>');
  writeFile(join(rootDir, 'plugins/usage-monitor/assets/screenshots/dashboard-overview.png'), 'png');
  writeFile(join(rootDir, 'plugins/usage-monitor/package.json'), '{"name":"usage-monitor"}');
  writeFile(join(rootDir, 'plugins/usage-monitor/tests/backend.test.mjs'), '');
  writeFile(join(rootDir, 'plugins/usage-monitor/scripts/check-syntax.mjs'), '');
  writeFile(join(rootDir, 'plugins/usage-monitor/ui/dashboard/App.js'), '');
  writeFile(
    join(rootDir, 'plugins/usage-monitor/ui/health-card/main.js'),
    "const APP_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';\nconst app = new App({ name: 'Health', version: APP_VERSION }, {});\n"
  );
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp/build-mcp-app.mjs'), '');
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp/dashboard-entry.mjs'), '');
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp/health-card-entry.mjs'), '');
  writeFile(
    join(rootDir, 'plugins/usage-monitor/mcp/ui-bridge-entry.mjs'),
    "const MCP_APP_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';\n"
  );
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp/main.mjs'), '// runtime main\n');
  writeFile(
    join(rootDir, 'plugins/usage-monitor/mcp/server.mjs'),
    "export const SERVER_VERSION = (() => '2.0.2')();\n"
  );
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp/dist/dashboard.html'), '<html>dash</html>');
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp/dist/health-card.html'), '<html>card</html>');
  writeFile(join(rootDir, 'plugins/usage-monitor/backend/config.mjs'), '// backend\n');
  writeFile(join(rootDir, 'plugins/usage-monitor/cli/statusline.mjs'), '// cli\n');
  writeFile(join(rootDir, 'plugins/usage-monitor/shared/api-protocol.mjs'), '// shared\n');
  writeFile(join(rootDir, 'plugins/usage-monitor/mcp_config.json'), '{}');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('package-plugin.mjs', () => {
  it('rewrites relative screenshot links while keeping logo.svg local', () => {
    const input = [
      '![Logo](./assets/logo.svg)',
      '![A](./assets/screenshots/a.png)',
      '![B](assets/screenshots/b.png)',
      '![Ext](https://cdn.example.com/assets/screenshots/c.png)',
    ].join('\n');

    const output = rewriteReadmeScreenshotLinks(input, {
      repo: 'owner/repo',
      tag: 'gitlab-v0.6.1',
      pluginName: 'gitlab',
    });

    assert.equal(
      output,
      [
        '![Logo](./assets/logo.svg)',
        '![A](https://raw.githubusercontent.com/owner/repo/gitlab-v0.6.1/plugins/gitlab/assets/screenshots/a.png)',
        '![B](https://raw.githubusercontent.com/owner/repo/gitlab-v0.6.1/plugins/gitlab/assets/screenshots/b.png)',
        '![Ext](https://cdn.example.com/assets/screenshots/c.png)',
      ].join('\n')
    );
  });

  it('strips React UI build/test files while keeping runtime files and plugin.json at zip root', () => {
    const rootDir = makeTempDir('pkg-fixture-');
    const outDir = makeTempDir('pkg-out-');
    createValidRepoFixture(rootDir);

    const res = packagePlugin({
      pluginName: 'claude-agent',
      rootDir,
      outDir,
      repo: 'anderson-spider/spider-antigravity-mods',
    });

    assert.equal(res.name, 'claude-agent');
    assert.equal(res.version, '0.6.1');
    assert.equal(res.tag, 'claude-agent-v0.6.1');
    assert.ok(existsSync(res.zipPath));
    assert.ok(existsSync(res.sha256Path));

    const entries = listZipEntries(res.zipPath);
    assert.ok(entries.includes('plugin.json'), 'plugin.json must be at zip root');
    assert.ok(entries.includes('ui/dist/app.html'));
    assert.ok(entries.includes('assets/logo.svg'));
    assert.ok(entries.includes('server/mcp.ts'));

    // Excluded files and folders
    for (const forbidden of [
      'package.json',
      'tsconfig.json',
      '.DS_Store',
      'EGM.md',
      'server/EGM.md',
      'ui/app.html',
      'ui/tsconfig.json',
      'ui/vite.config.ts',
    ]) {
      assert.ok(!entries.includes(forbidden), `unexpected file in zip: ${forbidden}`);
    }
    assert.ok(!entries.some((e) => e.startsWith('tests/')));
    assert.ok(!entries.some((e) => e.startsWith('assets/screenshots/')));
    assert.ok(!entries.some((e) => e.startsWith('node_modules/')));
    assert.ok(!entries.some((e) => e.startsWith('ui/src/')));
    assert.ok(!entries.some((e) => e.includes('.test.')));

    // Verify README rewrite inside zip
    const zippedReadme = readZipEntryText(res.zipPath, 'README.md');
    assert.ok(zippedReadme.includes('![Logo](assets/logo.svg)'));
    assert.ok(
      zippedReadme.includes(
        'https://raw.githubusercontent.com/anderson-spider/spider-antigravity-mods/claude-agent-v0.6.1/plugins/claude-agent/assets/screenshots/session-monitor.png'
      )
    );
    assert.ok(
      zippedReadme.includes(
        'https://raw.githubusercontent.com/anderson-spider/spider-antigravity-mods/claude-agent-v0.6.1/plugins/claude-agent/assets/screenshots/permission-approval.png'
      )
    );

    // Verify SHA-256 file format and digest
    const actualSha = createHash('sha256').update(readFileSync(res.zipPath)).digest('hex');
    assert.equal(res.sha256, actualSha);
    assert.equal(
      readFileSync(res.sha256Path, 'utf8'),
      `${actualSha}  claude-agent-0.6.1.zip\n`
    );

    // Verify determinism across second run
    const res2 = packagePlugin({
      pluginName: 'claude-agent',
      rootDir,
      outDir,
      repo: 'anderson-spider/spider-antigravity-mods',
    });
    assert.equal(res2.sha256, res.sha256);
  });

  it('strips usage-monitor source UI and build scripts while keeping runtime files', () => {
    const rootDir = makeTempDir('pkg-um-fixture-');
    const outDir = makeTempDir('pkg-um-out-');
    createValidRepoFixture(rootDir);

    const res = packagePlugin({
      pluginName: 'usage-monitor',
      rootDir,
      outDir,
    });

    const entries = listZipEntries(res.zipPath);
    for (const required of [
      'plugin.json',
      'mcp_config.json',
      'README.md',
      'CHANGELOG.md',
      'LICENSE',
      'pricing-catalog.json',
      'assets/logo.svg',
      'backend/config.mjs',
      'cli/statusline.mjs',
      'shared/api-protocol.mjs',
      'mcp/main.mjs',
      'mcp/server.mjs',
      'mcp/dist/dashboard.html',
      'mcp/dist/health-card.html',
    ]) {
      assert.ok(entries.includes(required), `missing runtime file: ${required}`);
    }

    for (const forbidden of [
      'package.json',
      'scripts/check-syntax.mjs',
      'mcp/build-mcp-app.mjs',
      'mcp/dashboard-entry.mjs',
      'mcp/health-card-entry.mjs',
      'mcp/ui-bridge-entry.mjs',
    ]) {
      assert.ok(!entries.includes(forbidden), `unexpected dev file in zip: ${forbidden}`);
    }
    assert.ok(!entries.some((e) => e.startsWith('ui/')));
    assert.ok(!entries.some((e) => e.startsWith('tests/')));
    assert.ok(!entries.some((e) => e.startsWith('assets/screenshots/')));
  });

  it('prints valid JSON via CLI --json and passes agy plugin validate --strict when installed', () => {
    const outDir = makeTempDir('pkg-cli-out-');
    const stdout = execFileSync(
      process.execPath,
      [join(SCRIPTS_DIR, 'package-plugin.mjs'), 'gitlab', '--out-dir', outDir, '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    const meta = JSON.parse(stdout);
    assert.equal(meta.name, 'gitlab');
    assert.ok(existsSync(meta.zipPath));
    assert.ok(existsSync(meta.sha256Path));
    assert.ok(meta.bytes > 0);

    if (hasBinary('agy', ['--version'])) {
      execFileSync('agy', ['plugin', 'validate', '--strict', meta.zipPath], {
        encoding: 'utf8',
      });
    }
  });
});

describe('build-catalog.mjs', () => {
  it('synthesizes sorted marketplace.json and updates.json from --artifacts-dir', () => {
    const rootDir = makeTempDir('cat-fixture-');
    const pkgsDir = makeTempDir('cat-pkgs-');
    const outDir = makeTempDir('cat-out-');
    createValidRepoFixture(rootDir);

    // Package in reverse alphabetical order to verify sorting
    for (const name of ['usage-monitor', 'claude-agent', 'alpha-plugin']) {
      packagePlugin({ pluginName: name, rootDir, outDir: pkgsDir });
    }

    const res = buildCatalog({
      artifactsDir: pkgsDir,
      outDir,
      pluginsDir: join(rootDir, 'plugins'),
      repo: 'anderson-spider/spider-antigravity-mods',
      updatedAt: '2026-11-30T12:00:00.000Z',
    });

    const marketplace = JSON.parse(readFileSync(res.marketplacePath, 'utf8'));
    assert.equal(marketplace.name, 'spider-antigravity-mods');
    assert.deepEqual(marketplace.owner, {
      name: 'anderson-spider',
      url: 'https://github.com/anderson-spider',
    });
    assert.deepEqual(
      marketplace.plugins.map((p) => p.name),
      ['alpha-plugin', 'claude-agent', 'usage-monitor']
    );
    assert.equal(marketplace.plugins[0].version, '0.1.3');
    assert.equal(marketplace.plugins[0].description, 'Alpha plugin desc');
    assert.equal(
      marketplace.plugins[0].source.url,
      'https://github.com/anderson-spider/spider-antigravity-mods/releases/download/alpha-plugin-v0.1.3/alpha-plugin-0.1.3.zip'
    );
    assert.match(marketplace.plugins[0].source.sha256, /^[0-9a-f]{64}$/);

    const updates = JSON.parse(readFileSync(res.updatesPath, 'utf8'));
    assert.equal(updates.schemaVersion, 1);
    assert.equal(updates.updatedAt, '2026-11-30T12:00:00.000Z');
    assert.equal(updates.repository, 'anderson-spider/spider-antigravity-mods');
    assert.equal(updates.plugins['usage-monitor'].version, '2.0.2');
    assert.equal(updates.plugins['usage-monitor'].tag, 'usage-monitor-v2.0.2');
    assert.equal(
      updates.plugins['usage-monitor'].releaseUrl,
      'https://github.com/anderson-spider/spider-antigravity-mods/releases/tag/usage-monitor-v2.0.2'
    );
    assert.equal(
      updates.plugins['usage-monitor'].releaseNotes,
      '- Dynamic plugin.json version and startup cache.'
    );
  });

  it('reads --input JSON, sorts plugins alphabetically, and truncates long releaseNotes safely', () => {
    const rootDir = makeTempDir('cat-input-fixture-');
    const outDir = makeTempDir('cat-input-out-');
    const inputPath = join(rootDir, 'releases.json');
    createValidRepoFixture(rootDir);

    const longBullet = `- ${'word '.repeat(260)}🚀`;
    writeFile(
      join(rootDir, 'plugins/alpha-plugin/CHANGELOG.md'),
      `# Changelog\n\n## 0.1.3 - 2026-11-30\n\n${longBullet}\n\n## 0.1.2\n\n- Old.\n`
    );

    writeFile(
      inputPath,
      JSON.stringify([
        {
          name: 'claude-agent',
          version: '0.6.1',
          tag: 'claude-agent-v0.6.1',
          downloadUrl: 'https://example.com/claude-agent-0.6.1.zip',
          releaseUrl: 'https://example.com/releases/claude-agent-v0.6.1',
          sha256: 'a'.repeat(64),
        },
        {
          name: 'alpha-plugin',
          version: '0.1.3',
          tag: 'alpha-plugin-v0.1.3',
          downloadUrl: 'https://example.com/alpha-plugin-0.1.3.zip',
          releaseUrl: 'https://example.com/releases/alpha-plugin-v0.1.3',
          sha256: 'b'.repeat(64),
        },
      ])
    );

    execFileSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'build-catalog.mjs'),
        '--input',
        inputPath,
        '--out-dir',
        outDir,
        '--plugins-dir',
        join(rootDir, 'plugins'),
      ],
      { encoding: 'utf8' }
    );

    const marketplace = JSON.parse(readFileSync(join(outDir, 'marketplace.json'), 'utf8'));
    assert.deepEqual(
      marketplace.plugins.map((p) => p.name),
      ['alpha-plugin', 'claude-agent']
    );

    const updates = JSON.parse(readFileSync(join(outDir, 'updates.json'), 'utf8'));
    const notes = updates.plugins['alpha-plugin'].releaseNotes;
    assert.ok(notes.length <= 1000);
    assert.ok(notes.endsWith('...'));

    // Also test extractReleaseNotes with surrogate boundary
    const boundary = extractReleaseNotes(`## 1.0.0\n\n${'a'.repeat(996)}🚀tail`, '1.0.0');
    assert.ok(boundary.length <= 1000);
    assert.ok(boundary.endsWith('...'));
    assert.ok(!/[\uD800-\uDBFF]$/.test(boundary.slice(0, -3)));
  });
});

describe('check-versions.mjs', () => {
  it('passes when manifests, changelogs, README table, and dynamic version reads align', () => {
    const rootDir = makeTempDir('cv-pass-');
    createValidRepoFixture(rootDir);

    const res = checkVersions({ rootDir });
    assert.equal(res.ok, true, res.errors.join('\n'));
    assert.equal(res.plugins.length, 3);

    const cli = spawnSync(
      process.execPath,
      [join(SCRIPTS_DIR, 'check-versions.mjs'), '--root', rootDir],
      { encoding: 'utf8' }
    );
    assert.equal(cli.status, 0, cli.stderr);
  });

  it('reports all mismatches across manifest, changelog, README, and hardcoded literals', () => {
    const rootDir = makeTempDir('cv-fail-');
    createValidRepoFixture(rootDir);

    // Introduce multiple distinct mismatches
    writeFile(
      join(rootDir, 'plugins/alpha-plugin/CHANGELOG.md'),
      '# Changelog\n\n## 0.1.2 - 2026-11-28\n\n- Old top heading.\n\n## 0.1.3\n\n- Buried.\n'
    );
    writeFile(
      join(rootDir, 'README.md'),
      [
        '| Plugin | Version | Description |',
        '| :--- | :--- | :--- |',
        '| [`alpha-plugin`](./plugins/alpha-plugin) | `0.1.2` | Alpha plugin |',
        '| [`claude-agent`](./plugins/claude-agent) | `0.6.1` | Claude Agent |',
        '| [`usage-monitor`](./plugins/usage-monitor) | `2.0.2` | Usage Monitor |',
      ].join('\n')
    );
    writeFile(
      join(rootDir, 'plugins/claude-agent/server/mcp.ts'),
      "export const SERVER_VERSION = '0.6.0';\n"
    );
    writeFile(
      join(rootDir, 'plugins/claude-agent/server/session-manager.ts'),
      "const x = { clientInfo: { name: 'antigravity-claude-agent', version: '0.6.0' } };\n"
    );
    writeFile(
      join(rootDir, 'plugins/claude-agent/ui/src/components/App.tsx'),
      "const opts = {\n  appInfo: { name: 'claude-agent-ui', version: '0.6.0' },\n};\n"
    );
    writeFile(
      join(rootDir, 'plugins/usage-monitor/mcp/ui-bridge-entry.mjs'),
      "const MCP_APP_VERSION = '2.0.1';\n"
    );
    writeFile(
      join(rootDir, 'plugins/usage-monitor/ui/health-card/main.js'),
      "const APP_VERSION = '2.0.1';\n"
    );

    const res = checkVersions({ rootDir });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('[alpha-plugin] CHANGELOG.md')));
    assert.ok(res.errors.some((e) => e.includes('[alpha-plugin] root README.md')));
    assert.ok(res.errors.some((e) => e.includes('[claude-agent] server/mcp.ts')));
    assert.ok(res.errors.some((e) => e.includes('[claude-agent] server/session-manager.ts')));
    assert.ok(res.errors.some((e) => e.includes('[claude-agent] ui/src/components/App.tsx')));
    assert.ok(res.errors.some((e) => e.includes('[usage-monitor] mcp/ui-bridge-entry.mjs')));
    assert.ok(res.errors.some((e) => e.includes('[usage-monitor] ui/health-card/main.js')));

    const cli = spawnSync(
      process.execPath,
      [join(SCRIPTS_DIR, 'check-versions.mjs'), '--root', rootDir],
      { encoding: 'utf8' }
    );
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /Version check failed/);
  });

  it('rejects non-semver version strings in plugin.json', () => {
    const rootDir = makeTempDir('cv-semver-');
    createValidRepoFixture(rootDir);
    writeFile(
      join(rootDir, 'plugins/alpha-plugin/plugin.json'),
      JSON.stringify({ name: 'alpha-plugin', version: 'v0.1.3', description: 'Bad' })
    );

    const res = checkVersions({ rootDir });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('not valid strict SemVer')));
  });
});

function createSyntheticPng(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe('build-site.mjs', () => {
  it('reads PNG dimensions from IHDR and extracts README screenshots with captions', () => {
    const dir = makeTempDir('site-png-');
    const pngPath = join(dir, 'sample.png');
    writeFileSync(pngPath, createSyntheticPng(1440, 900));
    assert.deepEqual(readPngDimensions(pngPath), { width: 1440, height: 900 });

    const readme = [
      '# Demo',
      '![Overview UI](./assets/screenshots/overview.png)',
      '*Live **overview** with `metrics`.*',
      '',
      '![Second](assets/screenshots/second.png)',
    ].join('\n');

    assert.deepEqual(extractScreenshotsFromReadme(readme), [
      {
        file: 'overview.png',
        alt: 'Overview UI',
        caption: 'Live overview with metrics.',
      },
      {
        file: 'second.png',
        alt: 'Second',
        caption: '',
      },
    ]);
  });

  it('builds index.html, static assets, logos, screenshots, and escapes XSS safely', () => {
    const rootDir = makeTempDir('site-fixture-');
    const pkgsDir = makeTempDir('site-pkgs-');
    const outDir = makeTempDir('site-out-');
    createValidRepoFixture(rootDir);

    // Replace dummy png strings with valid PNG IHDR headers and test XSS escaping in description
    writeFileSync(join(rootDir, 'plugins/usage-monitor/assets/screenshots/dashboard-overview.png'), createSyntheticPng(2560, 1760));
    writeFileSync(join(rootDir, 'plugins/claude-agent/assets/screenshots/session-monitor.png'), createSyntheticPng(2560, 1600));
    writeFileSync(join(rootDir, 'plugins/claude-agent/assets/screenshots/permission-approval.png'), createSyntheticPng(2560, 1600));
    writeFileSync(
      join(rootDir, 'plugins/alpha-plugin/plugin.json'),
      JSON.stringify({
        name: 'alpha-plugin',
        version: '0.1.3',
        description: 'Safe <script>alert(1)</script> description',
      })
    );

    for (const name of ['usage-monitor', 'claude-agent', 'alpha-plugin']) {
      packagePlugin({ pluginName: name, rootDir, outDir: pkgsDir });
    }
    buildCatalog({
      artifactsDir: pkgsDir,
      outDir,
      pluginsDir: join(rootDir, 'plugins'),
      repo: 'anderson-spider/spider-antigravity-mods',
      updatedAt: '2026-12-01T12:00:00.000Z',
    });

    const res = buildSite({
      outDir,
      pluginsDir: join(rootDir, 'plugins'),
      siteDir: join(REPO_ROOT, 'site'),
      repo: 'anderson-spider/spider-antigravity-mods',
    });

    assert.equal(res.pluginsCount, 3);
    assert.ok(existsSync(join(outDir, 'index.html')));
    assert.ok(existsSync(join(outDir, 'styles.css')));
    assert.ok(existsSync(join(outDir, 'app.js')));
    assert.ok(existsSync(join(outDir, 'favicon.svg')));
    assert.ok(existsSync(join(outDir, 'assets/logos/usage-monitor.svg')));
    assert.ok(existsSync(join(outDir, 'assets/screenshots/usage-monitor/dashboard-overview.png')));

    const html = readFileSync(res.indexPath, 'utf8');
    assert.ok(!html.includes('—'), 'Generated HTML must not contain em-dashes');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Descriptions must be HTML-escaped');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('width="2560" height="1760"'));
    assert.equal((html.match(/fetchpriority="high"/g) || []).length, 1);
    assert.ok(html.includes('./marketplace.json'));
    assert.ok(html.includes('./updates.json'));
    assert.ok(html.includes('agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/usage-monitor-v2.0.2/plugins/usage-monitor'));
    assert.ok(html.includes('https://github.com/yuhuan-dev/antigravity-usage-monitor'));
    assert.ok(html.includes('yuhuan-dev/antigravity-usage-monitor'));
    assert.ok(html.includes('https://github.com/INK-Q/agy-fast'));
    assert.ok(html.includes('id="catalog-search"'));
    assert.ok(html.includes('name="plugin-filter"'));
    assert.ok(html.includes('data-plugin-sheet="usage-monitor"'));
    assert.ok(html.includes('id="install-plugin-select"'));
    assert.ok(html.includes('id="catalog-install-data"'));
  });

  it('supports --local mode and empty plugin catalogs gracefully', () => {
    const outLocal = makeTempDir('site-local-');
    const localRes = buildSite({
      outDir: outLocal,
      pluginsDir: join(REPO_ROOT, 'plugins'),
      siteDir: join(REPO_ROOT, 'site'),
      local: true,
    });
    assert.equal(localRes.pluginsCount, 5);
    assert.ok(existsSync(join(outLocal, 'marketplace.json')));
    assert.ok(existsSync(join(outLocal, 'updates.json')));
    const localHtml = readFileSync(localRes.indexPath, 'utf8');
    assert.ok(!localHtml.includes('—'), 'Local generated HTML must not contain em-dashes');
    assert.ok(localHtml.includes('https://github.com/pingdotgg/t3code'));
    assert.ok(localHtml.includes('T3 Code (pingdotgg/t3code)'));
    assert.ok(localHtml.includes('Try asking Antigravity'));
    assert.ok(localHtml.includes('data-kind="ui"'));
    assert.ok(localHtml.includes('data-kind="mcp"'));
    assert.ok(localHtml.includes('is-lead'));

    const emptyOut = makeTempDir('site-empty-');
    writeFileSync(
      join(emptyOut, 'marketplace.json'),
      JSON.stringify({ name: 'empty-repo', owner: { name: 'owner', url: 'https://github.com/owner' }, plugins: [] })
    );
    writeFileSync(
      join(emptyOut, 'updates.json'),
      JSON.stringify({ schemaVersion: 1, updatedAt: '2026-12-01T00:00:00.000Z', repository: 'owner/empty-repo', plugins: {} })
    );
    const emptyRes = buildSite({
      outDir: emptyOut,
      pluginsDir: join(REPO_ROOT, 'plugins'),
      siteDir: join(REPO_ROOT, 'site'),
    });
    assert.equal(emptyRes.pluginsCount, 0);
    const emptyHtml = readFileSync(emptyRes.indexPath, 'utf8');
    assert.ok(emptyHtml.includes('No plugin releases published yet.'));
  });
});
