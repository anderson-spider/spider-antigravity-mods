import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../backend/atomic-file.mjs';

function withTempDir(run) {
  const directory = mkdtempSync(join(tmpdir(), 'usage-monitor-atomic-'));
  try {
    return run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('writeFileAtomicSync replaces the target through a rename and leaves no temporary file', () => {
  withTempDir((directory) => {
    const file = join(directory, 'settings.json');
    writeFileSync(file, '{"old":true}');
    const before = statSync(file);

    writeFileAtomicSync(file, '{"new":true}');

    assert.equal(readFileSync(file, 'utf8'), '{"new":true}');
    if (process.platform !== 'win32') {
      assert.notEqual(statSync(file).ino, before.ino, 'target must be a new inode, not an in-place write');
    }
    assert.deepEqual(readdirSync(directory), ['settings.json']);
  });
});

test('writeFileAtomicSync removes the temporary file and rethrows when the rename fails', () => {
  withTempDir((directory) => {
    const target = join(directory, 'settings.json');
    mkdirSync(join(target, 'occupied'), { recursive: true });

    assert.throws(() => writeFileAtomicSync(target, '{}'));

    assert.deepEqual(readdirSync(directory), ['settings.json']);
    assert.ok(statSync(target).isDirectory());
  });
});

test('saveJson writes settings and CLI status snapshots atomically under DATA_DIR', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'usage-monitor-data-'));
  const previous = process.env.USAGE_MONITOR_DATA_DIR;
  process.env.USAGE_MONITOR_DATA_DIR = directory;
  try {
    const config = await import('../backend/config.mjs');
    assert.equal(config.DATA_DIR, directory);

    for (const file of [config.SETTINGS_FILE, config.CLI_STATUS_SNAPSHOT_FILE]) {
      writeFileSync(file, '{}');
      const before = statSync(file);
      assert.equal(config.saveJson(file, { updatedAtMs: 1 }), true);
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { updatedAtMs: 1 });
      if (process.platform !== 'win32') assert.notEqual(statSync(file).ino, before.ino);
    }
    assert.deepEqual(readdirSync(directory).sort(), ['cli-status-snapshot.json', 'settings.json']);
  } finally {
    if (previous === undefined) delete process.env.USAGE_MONITOR_DATA_DIR;
    else process.env.USAGE_MONITOR_DATA_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
