/**
 * @fileoverview Atomic text file replacement for files under `DATA_DIR`.
 *
 * `settings.json` and `cli-status-snapshot.json` are rewritten by the MCP server
 * while the CLI `statusLine` process reads them every few hundred milliseconds.
 * Writing the target in place lets a reader (or a crash mid-write) observe a
 * truncated file, which `loadJson` then silently replaces with defaults.
 */

import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

/**
 * Writes `text` to a unique sibling `<filePath>.<uuid>.tmp` and renames it over
 * `filePath`, so readers only ever see the previous or the new complete file.
 * The temporary file is removed and the error rethrown when any step fails.
 *
 * @param {string} filePath Absolute target path (its directory must exist)
 * @param {string} text UTF-8 file contents
 */
export function writeFileAtomicSync(filePath, text) {
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, text, { encoding: 'utf8', flag: 'wx' });
    renameSync(temporaryPath, filePath);
  } catch (err) {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // The temporary file was never created.
    }
    throw err;
  }
}
