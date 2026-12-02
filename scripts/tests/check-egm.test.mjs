import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkEgmContracts, citationSymbolParts, findContractFiles } from '../check-egm.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../check-egm.mjs');
const tempDirs = [];

function makeRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'egm-check-'));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function createValidTree(root) {
  writeFile(join(root, 'pkg/server/api.ts'), 'export class Api {\n  call() {}\n}\nexport const LIMIT = 5\n');
  writeFile(join(root, 'pkg/server/EGM.md'), '# Server\n\n## Interface\n\n- `Api.call` [api.ts:Api.call]\n');
  writeFile(
    join(root, 'pkg/EGM.md'),
    [
      '# pkg',
      '',
      '- server: [./server/EGM.md](./server/EGM.md)',
      '- Root-relative citation [pkg/server/api.ts:LIMIT] and file-only citation [server/api.ts].',
      '- Glob citations are skipped [*/package.json:scripts].',
      '- Links inside code spans are ignored: `[label](http(s)://...)`.',
      '- External links are ignored: [docs](https://example.com/docs).',
      '',
      '```text',
      '[missing.ts:nothing] [broken](./nowhere.md)',
      '```',
      '',
    ].join('\n')
  );
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe('check-egm.mjs', () => {
  it('passes a valid tree and skips fences, code spans, globs, and external links', () => {
    const root = makeRoot();
    createValidTree(root);
    const result = checkEgmContracts({ rootDir: root });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.equal(result.files, 2);
    assert.equal(result.citations, 3);
  });

  it('reports broken links, missing files, missing symbols, bad titles, and unclosed fences', () => {
    const root = makeRoot();
    createValidTree(root);
    writeFile(
      join(root, 'pkg/server/EGM.md'),
      [
        '## Server',
        '',
        '- [gone](./gone/EGM.md)',
        '- [api.ts:Api.remove] [nope.ts:Thing]',
        '```',
        'never closed',
      ].join('\n')
    );
    const result = checkEgmContracts({ rootDir: root });
    assert.equal(result.ok, false);
    const messages = result.errors.join('\n');
    assert.match(messages, /pkg\/server\/EGM\.md:1: the first heading must be a single "# " title/);
    assert.match(messages, /pkg\/server\/EGM\.md:3: broken link "\.\/gone\/EGM\.md"/);
    assert.match(messages, /pkg\/server\/EGM\.md:4: "remove" not found in cited file "api\.ts"/);
    assert.match(messages, /pkg\/server\/EGM\.md:4: cited file "nope\.ts" does not exist/);
    assert.match(messages, /pkg\/server\/EGM\.md:5: unclosed fenced code block/);
  });

  it('skips hidden, dependency, and build-output folders when finding contracts', () => {
    const root = makeRoot();
    createValidTree(root);
    for (const skipped of ['.git', 'node_modules/x', 'pkg/ui/dist', '_site']) {
      writeFile(join(root, skipped, 'EGM.md'), 'no title [missing.ts:x]\n');
    }
    const files = findContractFiles(root).map((f) => f.slice(root.length + 1));
    assert.deepEqual(files, ['pkg/EGM.md', 'pkg/server/EGM.md']);
  });

  it('splits citation symbols on member, id, and path separators', () => {
    assert.deepEqual(citationSymbolParts('ServerBridge.callTool'), ['ServerBridge', 'callTool']);
    assert.deepEqual(citationSymbolParts('App/onAppCreated'), ['App', 'onAppCreated']);
    assert.deepEqual(citationSymbolParts('#root'), ['root']);
    assert.deepEqual(citationSymbolParts('run(deps)'), ['run']);
    assert.deepEqual(citationSymbolParts('build:ui'), ['build:ui']);
  });

  it('exits 0 or 1 from the CLI with a summary', () => {
    const root = makeRoot();
    createValidTree(root);
    const ok = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /EGM contract check passed \(2 contracts, 3 citations\)/);

    const inline = spawnSync(process.execPath, [SCRIPT, `--root=${root}`], { encoding: 'utf8' });
    assert.equal(inline.status, 0, inline.stderr);
    assert.match(inline.stdout, /EGM contract check passed \(2 contracts, 3 citations\)/);

    const unknown = spawnSync(process.execPath, [SCRIPT, '--rooot', root], { encoding: 'utf8' });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown argument: --rooot/);

    writeFile(join(root, 'pkg/EGM.md'), '# pkg\n\n[x](./missing/EGM.md)\n');
    const bad = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /broken link "\.\/missing\/EGM\.md"/);
  });
});
