import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  compareSemver,
  extractChangelogSection,
  parseReleaseTag,
  parseSha256File,
  splitChangelogSections,
} from '../release-utils.mjs';
import {
  buildReleaseNotes,
  collectLatestReleases,
  releaseCandidates,
  resolveReleaseTarget,
  verifyPublishedCatalog,
} from '../release-workflow.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../release-workflow.mjs');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'B'.repeat(64);
const tempDirs = [];

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'release-workflow-'));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function makeRepo() {
  const root = makeDir();
  writeFile(join(root, 'plugins/alpha/plugin.json'), JSON.stringify({ name: 'alpha', version: '1.2.3' }));
  writeFile(join(root, 'plugins/alpha/package.json'), JSON.stringify({ scripts: { 'build:ui': 'vite build' } }));
  writeFile(join(root, 'plugins/beta/plugin.json'), JSON.stringify({ name: 'beta', version: '0.1.0-rc.1' }));
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe('release-utils.mjs', () => {
  it('parses release tags', () => {
    assert.deepEqual(parseReleaseTag('session-lens-v3.0.0'), { plugin: 'session-lens', version: '3.0.0' });
    assert.deepEqual(parseReleaseTag('beta-v0.1.0-rc.1'), { plugin: 'beta', version: '0.1.0-rc.1' });
    assert.equal(parseReleaseTag('v1.0.0'), null);
    assert.equal(parseReleaseTag('alpha-v1.0'), null);
    assert.equal(parseReleaseTag('Alpha-v1.0.0'), null);
    assert.equal(parseReleaseTag(undefined), null);
  });

  it('orders versions with releases above their prereleases', () => {
    const sorted = ['1.0.0', '1.10.0', '1.2.0', '1.2.0-rc.1', '0.9.9'].sort(compareSemver);
    assert.deepEqual(sorted, ['0.9.9', '1.0.0', '1.2.0-rc.1', '1.2.0', '1.10.0']);
    assert.equal(compareSemver('2.0.0', '2.0.0'), 0);
  });

  it('reads sha256 assets with or without a file name', () => {
    assert.equal(parseSha256File(`${SHA_B}  beta-0.1.0.zip\n`), 'b'.repeat(64));
    assert.equal(parseSha256File(`${SHA_A}\n`), SHA_A);
    assert.equal(parseSha256File('not-a-digest'), null);
    assert.equal(parseSha256File(`${SHA_A}x`), null);
    assert.equal(parseSha256File(''), null);
  });

  it('extracts only the exact CHANGELOG section, as Markdown, ignoring fenced headings', () => {
    const changelog = [
      '# Changelog',
      '',
      '## [2.0.0] - 2026-02-01',
      '',
      '### Fixed',
      '',
      '- **Bold** fix.',
      '```md',
      '## 9.9.9 is not a heading here',
      '```',
      '',
      '## 1.0.0 (2026-01-01)',
      '',
      '- First.',
      '',
    ].join('\n');
    assert.deepEqual(
      splitChangelogSections(changelog).map((s) => s.version),
      ['2.0.0', '1.0.0']
    );
    assert.equal(
      extractChangelogSection(changelog, '2.0.0'),
      '### Fixed\n\n- **Bold** fix.\n```md\n## 9.9.9 is not a heading here\n```'
    );
    assert.equal(extractChangelogSection(changelog, '1.0.0'), '- First.');
    assert.equal(extractChangelogSection(changelog, '3.0.0'), '');
  });
});

describe('release-workflow.mjs', () => {
  it('resolves a tag push and checks the tag against plugin.json', () => {
    const root = makeRepo();
    assert.deepEqual(resolveReleaseTarget({ eventName: 'push', refName: 'alpha-v1.2.3', rootDir: root }), {
      plugin: 'alpha',
      version: '1.2.3',
      tag: 'alpha-v1.2.3',
      hasBuildUi: true,
    });
    assert.throws(
      () => resolveReleaseTarget({ eventName: 'push', refName: 'alpha-1.2.3', rootDir: root }),
      /does not match "<plugin>-v<semver>"/
    );
    assert.throws(
      () => resolveReleaseTarget({ eventName: 'push', refName: 'alpha-v1.2.4', rootDir: root }),
      /Tag version "1\.2\.4" does not match plugins\/alpha\/plugin\.json version "1\.2\.3"/
    );
    assert.throws(
      () => resolveReleaseTarget({ eventName: 'push', refName: 'gamma-v1.0.0', rootDir: root }),
      /Unknown plugin "gamma": missing plugins\/gamma\/plugin\.json/
    );
  });

  it('resolves a manual dispatch from the plugin input', () => {
    const root = makeRepo();
    assert.deepEqual(
      resolveReleaseTarget({ eventName: 'workflow_dispatch', inputPlugin: ' beta ', rootDir: root }),
      { plugin: 'beta', version: '0.1.0-rc.1', tag: 'beta-v0.1.0-rc.1', hasBuildUi: false }
    );
    for (const inputPlugin of ['', '../alpha', 'Alpha']) {
      assert.throws(
        () => resolveReleaseTarget({ eventName: 'workflow_dispatch', inputPlugin, rootDir: root }),
        /Provide a valid "plugin" input/
      );
    }
  });

  it('builds release notes from the matching section or a placeholder', () => {
    const changelog = '# Changelog\n\n## 1.2.3\n\n- Fix **it**.\n\n## 1.2.2\n\n- Older.\n';
    assert.equal(
      buildReleaseNotes({ changelogContent: changelog, plugin: 'alpha', version: '1.2.3', tag: 'alpha-v1.2.3', sha256: SHA_A }),
      `- Fix **it**.\n\n---\nSHA-256 (\`alpha-1.2.3.zip\`): \`${SHA_A}\``
    );
    assert.equal(
      buildReleaseNotes({ changelogContent: changelog, plugin: 'alpha', version: '1.2.4', tag: 'alpha-v1.2.4', sha256: SHA_A }),
      `Release \`alpha-v1.2.4\`.\n\n---\nSHA-256 (\`alpha-1.2.4.zip\`): \`${SHA_A}\``
    );
  });

  it('lists a plugin release candidates newest first, ignoring other plugins and bad versions', () => {
    const releases = [
      { tagName: 'alpha-v1.0.0' },
      { tagName: 'alpha-v1.10.0' },
      { tagName: 'alpha-v1.2.0' },
      { tagName: 'alpha-vnext' },
      { tagName: 'alpha-ui-v9.0.0' },
      { tagName: 'beta-v3.0.0' },
      {},
    ];
    assert.deepEqual(
      releaseCandidates('alpha', releases).map((c) => c.tag),
      ['alpha-v1.10.0', 'alpha-v1.2.0', 'alpha-v1.0.0']
    );
  });

  it('collects the newest release that has both assets, with its digest', () => {
    const hashDir = makeDir();
    const assets = {
      'alpha-v1.1.0': [{ name: 'alpha-1.1.0.zip', url: 'https://example.com/a110.zip' }],
      'alpha-v1.0.0': [
        { name: 'alpha-1.0.0.zip', url: 'https://example.com/a100.zip' },
        { name: 'alpha-1.0.0.zip.sha256', url: 'https://example.com/a100.sha' },
      ],
    };
    const calls = [];
    const gh = (args) => {
      calls.push(args.slice(0, 2).join(' '));
      if (args[1] === 'list') return JSON.stringify([{ tagName: 'alpha-v1.0.0' }, { tagName: 'alpha-v1.1.0' }]);
      if (args[1] === 'view') {
        return JSON.stringify({ tagName: args[2], url: `https://example.com/${args[2]}`, assets: assets[args[2]] });
      }
      if (args[1] === 'download') {
        const dir = args[args.indexOf('--dir') + 1];
        const pattern = args[args.indexOf('--pattern') + 1];
        writeFile(join(dir, pattern), `${SHA_B}  alpha-1.0.0.zip\n`);
        return '';
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    };
    const logs = [];
    const entries = collectLatestReleases({ pluginNames: ['alpha', 'beta'], hashDir, gh, log: (m) => logs.push(m) });
    assert.deepEqual(entries, [
      {
        name: 'alpha',
        version: '1.0.0',
        tag: 'alpha-v1.0.0',
        downloadUrl: 'https://example.com/a100.zip',
        releaseUrl: 'https://example.com/alpha-v1.0.0',
        sha256: 'b'.repeat(64),
      },
    ]);
    assert.deepEqual(calls, ['release list', 'release view', 'release view', 'release download']);
    assert.match(logs.join('\n'), /alpha-v1\.1\.0 is missing alpha-1\.1\.0\.zip or alpha-1\.1\.0\.zip\.sha256/);
    assert.match(logs.join('\n'), /No published release found for beta/);
  });

  it('fails on a sha256 asset without a digest', () => {
    const hashDir = makeDir();
    const gh = (args) => {
      if (args[1] === 'list') return JSON.stringify([{ tagName: 'alpha-v1.0.0' }]);
      if (args[1] === 'view') {
        return JSON.stringify({
          url: 'u',
          assets: [{ name: 'alpha-1.0.0.zip', url: 'z' }, { name: 'alpha-1.0.0.zip.sha256', url: 's' }],
        });
      }
      writeFile(join(args[args.indexOf('--dir') + 1], 'alpha-1.0.0.zip.sha256'), 'garbage\n');
      return '';
    };
    assert.throws(
      () => collectLatestReleases({ pluginNames: ['alpha'], hashDir, gh, log: () => {} }),
      /Invalid sha256 asset content in alpha-v1\.0\.0\/alpha-1\.0\.0\.zip\.sha256/
    );
  });

  it('writes step outputs and release notes from the CLI', () => {
    const root = makeRepo();
    writeFile(join(root, 'plugins/alpha/CHANGELOG.md'), '# Changelog\n\n## 1.2.3\n\n- Shipped.\n');
    const outputs = join(makeDir(), 'github-output');
    const env = { ...process.env, EVENT_NAME: 'push', REF_NAME: 'alpha-v1.2.3', INPUT_PLUGIN: '', GITHUB_OUTPUT: outputs };

    const target = spawnSync(process.execPath, [SCRIPT, 'resolve-target', '--root', root], { encoding: 'utf8', env });
    assert.equal(target.status, 0, target.stderr);
    assert.equal(readFileSync(outputs, 'utf8'), 'plugin=alpha\nversion=1.2.3\ntag=alpha-v1.2.3\nhas_build_ui=true\n');

    const notesPath = join(makeDir(), 'notes.md');
    const notes = spawnSync(
      process.execPath,
      [SCRIPT, 'release-notes', '--root', root, '--plugin', 'alpha', '--version', '1.2.3', '--tag', 'alpha-v1.2.3', '--sha256', SHA_A, '--out', notesPath],
      { encoding: 'utf8' }
    );
    assert.equal(notes.status, 0, notes.stderr);
    assert.equal(readFileSync(notesPath, 'utf8'), `- Shipped.\n\n---\nSHA-256 (\`alpha-1.2.3.zip\`): \`${SHA_A}\`\n`);

    const bad = spawnSync(process.execPath, [SCRIPT, 'resolve-target', '--root', root], {
      encoding: 'utf8',
      env: { ...env, REF_NAME: 'alpha-v9.9.9' },
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /does not match plugins\/alpha\/plugin\.json version/);
  });

  it('rejects unknown commands, unknown or misplaced options, and missing values from the CLI', () => {
    const root = makeRepo();
    const env = { ...process.env, EVENT_NAME: 'workflow_dispatch', INPUT_PLUGIN: 'alpha', GITHUB_OUTPUT: '' };
    const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });

    const cases = [
      [['resolve-target', '--root', root, '--bogus', '1'], /Unknown option --bogus for resolve-target/],
      [['resolve-target', `--root=${root}`, '--bogus=1'], /Unknown option --bogus for resolve-target/],
      [['release-notes', '--root', root, '--meta', 'x.json'], /Unknown option --meta for release-notes/],
      [['package-outputs', '--hash-dir', 'x'], /Unknown option --hash-dir for package-outputs/],
      [['publish', '--root', root], /Unknown command "publish"/],
      [['resolve-target', 'extra'], /Unknown argument: extra/],
      [['collect-releases', '--out'], /Missing value for --out/],
      [['package-outputs', '--root', root], /Missing required option --meta/],
    ];
    for (const [args, expected] of cases) {
      const result = run(...args);
      assert.equal(result.status, 1, `${args.join(' ')}: ${result.stdout}`);
      assert.match(result.stderr, expected, args.join(' '));
    }

    const ok = run('resolve-target', `--root=${root}`);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, 'plugin=alpha\nversion=1.2.3\ntag=alpha-v1.2.3\nhas_build_ui=true\n');
  });

  // GitHub Pages can report a deployment as successful and keep serving the previous one.
  describe('verify-pages', () => {
    const built = '{"plugins":[{"name":"alpha","version":"1.2.3"}]}\n';
    const stale = '{"plugins":[{"name":"alpha","version":"1.2.2"}]}\n';
    const sha256 = createHash('sha256').update(built).digest('hex');
    const answer = (body, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    });
    /** A fake `fetch` that answers with `bodies` in order and records the URLs it was asked for. */
    const fakeFetch = (bodies) => {
      const urls = [];
      const fetchImpl = async (url) => {
        urls.push(String(url));
        const next = bodies[Math.min(urls.length - 1, bodies.length - 1)];
        if (next instanceof Error) throw next;
        return next;
      };
      return { urls, fetchImpl };
    };
    const quiet = { sleep: async () => {}, log: () => {} };

    it('passes once the site serves the catalog that was built', async () => {
      const { urls, fetchImpl } = fakeFetch([answer(stale), new Error('socket hang up'), answer('', 503), answer(built)]);
      const result = await verifyPublishedCatalog({
        siteUrl: 'https://example.github.io/mods/',
        sha256: sha256.toUpperCase(),
        attempts: 5,
        fetchImpl,
        ...quiet,
      });

      assert.equal(result.attempt, 4);
      assert.equal(urls.length, 4);
      // Every attempt asks for `marketplace.json` under its own cache key, so a CDN copy cannot answer.
      for (const url of urls) assert.match(url, /^https:\/\/example\.github\.io\/mods\/marketplace\.json\?verify=/);
      assert.equal(new Set(urls).size, 4);
    });

    it('accepts a site URL without the trailing slash', async () => {
      const { urls, fetchImpl } = fakeFetch([answer(built)]);
      await verifyPublishedCatalog({ siteUrl: 'https://example.github.io/mods', sha256, fetchImpl, ...quiet });
      assert.match(urls[0], /^https:\/\/example\.github\.io\/mods\/marketplace\.json\?verify=/);
    });

    it('fails, naming what was served, when the site keeps the previous catalog', async () => {
      const { urls, fetchImpl } = fakeFetch([answer(stale)]);
      const staleSha = createHash('sha256').update(stale).digest('hex');
      await assert.rejects(
        verifyPublishedCatalog({ siteUrl: 'https://example.github.io/mods/', sha256, attempts: 3, fetchImpl, ...quiet }),
        (error) => {
          assert.match(error.message, /marketplace\.json does not match the catalog that was just deployed/);
          assert.match(error.message, new RegExp(`expected sha256 ${sha256}`));
          assert.match(error.message, new RegExp(`sha256 ${staleSha}`));
          assert.match(error.message, /rebuild_pages_only/);
          return true;
        }
      );
      assert.equal(urls.length, 3);
    });

    it('hashes the built catalog and rejects a bad digest from the CLI', () => {
      const dir = makeDir();
      const catalog = join(dir, 'marketplace.json');
      writeFileSync(catalog, built);
      const outputs = join(dir, 'github-output');
      const env = { ...process.env, GITHUB_OUTPUT: outputs };

      const hashed = spawnSync(process.execPath, [SCRIPT, 'catalog-hash', '--file', catalog], { encoding: 'utf8', env });
      assert.equal(hashed.status, 0, hashed.stderr);
      assert.equal(readFileSync(outputs, 'utf8'), `catalog_sha256=${sha256}\n`);

      const bad = spawnSync(
        process.execPath,
        [SCRIPT, 'verify-pages', '--site-url', 'https://example.github.io/mods/', '--sha256', 'not-a-digest'],
        { encoding: 'utf8', env }
      );
      assert.equal(bad.status, 1);
      assert.match(bad.stderr, /--sha256 must be a 64-character hex digest/);
    });
  });

  it('dispatches Pages rebuilds via workflow_dispatch on tag pushes (actions/deploy-pages#383)', () => {
    const workflow = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../.github/workflows/release.yml'),
      'utf8'
    );
    assert.match(workflow, /^\s*dispatch-pages:\s*$/m);
    assert.match(workflow, /if:\s*github\.event_name == 'push' && needs\.release\.result == 'success'/);
    assert.match(workflow, /-f rebuild_pages_only=true/);
    assert.match(workflow, /build-pages:[\s\S]*?if:.*github\.event_name == 'workflow_dispatch'/);
  });
});
