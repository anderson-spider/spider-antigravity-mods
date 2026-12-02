#!/usr/bin/env node
/**
 * Builds a clean, deterministic runtime .zip archive and .sha256 checksum
 * for a single plugin under plugins/<name>/.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REPO = 'anderson-spider/spider-antigravity-mods';
const SEMVER_REGEX = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const DETERMINISTIC_MTIME = new Date('2026-01-01T00:00:00.000Z');

const COMMON_EXCLUDED_DIRS = new Set(['tests', 'node_modules', '.git', '.data']);
// EGM.md files are repository-only architecture contracts (Elephant-Goldfish Model) for contributors and agents.
const COMMON_EXCLUDED_FILES = new Set(['package.json', 'tsconfig.json', '.DS_Store', 'EGM.md']);

const REACT_UI_PLUGINS = new Set(['claude-agent', 'gitlab']);
const REACT_UI_EXCLUDED_PATHS = new Set([
  'ui/app.html',
  'ui/tsconfig.json',
  'ui/vite.config.ts',
]);

const USAGE_MONITOR_EXCLUDED_PATHS = new Set([
  'scripts/check-syntax.mjs',
  'mcp/build-mcp-app.mjs',
  'mcp/dashboard-entry.mjs',
  'mcp/health-card-entry.mjs',
  'mcp/ui-bridge-entry.mjs',
]);

/**
 * Rewrites relative markdown screenshot links (`./assets/screenshots/...` or
 * `assets/screenshots/...`) to raw GitHub URLs pinned to the release tag,
 * leaving `assets/logo.svg` and already-absolute URLs untouched.
 */
export function rewriteReadmeScreenshotLinks(readmeContent, { repo, tag, pluginName }) {
  const baseUrl = `https://raw.githubusercontent.com/${repo}/${tag}/plugins/${pluginName}/assets/screenshots/`;
  return readmeContent.replace(
    /(\[[^\]]*\]\(\s*<?)(?:\.\/)?assets\/screenshots\/([^\s)>]+)/g,
    `$1${baseUrl}$2`
  );
}

/**
 * Determines whether a relative POSIX path inside a plugin should be excluded
 * from the packaged runtime archive.
 */
export function shouldExcludePluginPath(relPosixPath, pluginName, { isReactUi = false } = {}) {
  const segments = relPosixPath.split('/');
  const fileName = segments[segments.length - 1];

  if (segments.some((seg) => COMMON_EXCLUDED_DIRS.has(seg))) return true;
  if (relPosixPath === 'assets/screenshots' || relPosixPath.startsWith('assets/screenshots/')) {
    return true;
  }
  if (COMMON_EXCLUDED_FILES.has(fileName)) return true;
  if (/\.test\.[^/]+$/.test(fileName) || fileName.endsWith('.tsbuildinfo')) return true;

  if (isReactUi || REACT_UI_PLUGINS.has(pluginName)) {
    if (relPosixPath === 'ui/src' || relPosixPath.startsWith('ui/src/')) return true;
    if (REACT_UI_EXCLUDED_PATHS.has(relPosixPath)) return true;
  }

  if (pluginName === 'usage-monitor') {
    if (relPosixPath === 'ui' || relPosixPath.startsWith('ui/')) return true;
    if (USAGE_MONITOR_EXCLUDED_PATHS.has(relPosixPath)) return true;
  }

  return false;
}

function collectRuntimeFiles(pluginDir, pluginName, isReactUi) {
  const files = [];

  function walk(currentDir, relPrefix) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );

    for (const entry of entries) {
      const relPosix = relPrefix ? posix.join(relPrefix, entry.name) : entry.name;
      if (shouldExcludePluginPath(relPosix, pluginName, { isReactUi })) {
        continue;
      }

      const fullPath = join(currentDir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to package symlink inside plugin: ${relPosix}`);
      }
      if (stat.isDirectory()) {
        walk(fullPath, relPosix);
      } else if (stat.isFile()) {
        files.push(relPosix);
      }
    }
  }

  walk(pluginDir, '');
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Packages `plugins/<pluginName>` into `<outDir>/<pluginName>-<version>.zip`
 * and `<outDir>/<pluginName>-<version>.zip.sha256`.
 */
export function packagePlugin({
  pluginName,
  rootDir = DEFAULT_ROOT,
  outDir = resolve(DEFAULT_ROOT, 'dist'),
  tag,
  repo = DEFAULT_REPO,
} = {}) {
  if (typeof pluginName !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(pluginName)) {
    throw new Error(`Invalid plugin name: ${JSON.stringify(pluginName)}`);
  }
  if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`Invalid repository slug (expected owner/repo): ${JSON.stringify(repo)}`);
  }

  const resolvedRoot = resolve(rootDir);
  const pluginDir = join(resolvedRoot, 'plugins', pluginName);
  const manifestPath = join(pluginDir, 'plugin.json');

  if (!existsSync(manifestPath)) {
    throw new Error(`Plugin manifest not found: ${manifestPath}`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`Invalid plugin.json object in ${manifestPath}`);
  }
  if (manifest.name !== pluginName) {
    throw new Error(
      `plugin.json "name" (${JSON.stringify(manifest.name)}) does not match "${pluginName}"`
    );
  }
  const version = manifest.version;
  if (typeof version !== 'string' || !SEMVER_REGEX.test(version)) {
    throw new Error(
      `Invalid SemVer "version" in ${manifestPath}: ${JSON.stringify(version)}`
    );
  }

  const resolvedTag = tag || `${pluginName}-v${version}`;
  const isReactUi =
    REACT_UI_PLUGINS.has(pluginName) || existsSync(join(pluginDir, 'ui', 'vite.config.ts'));
  const runtimeFiles = collectRuntimeFiles(pluginDir, pluginName, isReactUi);

  if (!runtimeFiles.includes('plugin.json')) {
    throw new Error(`Staged file list is missing plugin.json for ${pluginName}`);
  }

  const resolvedOutDir = resolve(outDir);
  mkdirSync(resolvedOutDir, { recursive: true });

  const zipFileName = `${pluginName}-${version}.zip`;
  const zipPath = join(resolvedOutDir, zipFileName);
  const sha256Path = `${zipPath}.sha256`;

  const stagingDir = mkdtempSync(join(tmpdir(), `pkg-${pluginName}-`));
  try {
    for (const relPosix of runtimeFiles) {
      const srcPath = join(pluginDir, ...relPosix.split('/'));
      const destPath = join(stagingDir, ...relPosix.split('/'));
      mkdirSync(dirname(destPath), { recursive: true });

      if (relPosix === 'README.md') {
        const originalReadme = readFileSync(srcPath, 'utf8');
        const rewrittenReadme = rewriteReadmeScreenshotLinks(originalReadme, {
          repo,
          tag: resolvedTag,
          pluginName,
        });
        writeFileSync(destPath, rewrittenReadme, 'utf8');
      } else {
        copyFileSync(srcPath, destPath);
        const mode = statSync(srcPath).mode;
        chmodSync(destPath, mode);
      }
      utimesSync(destPath, DETERMINISTIC_MTIME, DETERMINISTIC_MTIME);
    }

    if (existsSync(zipPath)) {
      unlinkSync(zipPath);
    }

    const zipResult = spawnSync('zip', ['-rX', '-q', zipPath, '-@'], {
      cwd: stagingDir,
      input: `${runtimeFiles.join('\n')}\n`,
      encoding: 'utf8',
      env: { ...process.env, TZ: 'UTC' },
    });

    if (zipResult.error) {
      throw new Error(`Failed to execute zip CLI: ${zipResult.error.message}`);
    }
    if (zipResult.status !== 0) {
      throw new Error(
        `zip CLI exited with status ${zipResult.status}: ${zipResult.stderr || zipResult.stdout}`
      );
    }

    const zipBuffer = readFileSync(zipPath);
    const sha256 = createHash('sha256').update(zipBuffer).digest('hex');
    const bytes = zipBuffer.length;

    writeFileSync(sha256Path, `${sha256}  ${basename(zipPath)}\n`, 'utf8');

    return {
      name: pluginName,
      version,
      tag: resolvedTag,
      zipPath,
      sha256Path,
      sha256,
      bytes,
    };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  let pluginName = null;
  let outDir = resolve(DEFAULT_ROOT, 'dist');
  let tag;
  let repo = DEFAULT_REPO;
  let rootDir = DEFAULT_ROOT;
  let json = false;
  let help = false;

  const takeValue = (flag, index) => {
    const val = argv[index + 1];
    if (!val || val.startsWith('-')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--out-dir') {
      outDir = resolve(takeValue('--out-dir', i));
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      outDir = resolve(arg.slice('--out-dir='.length));
    } else if (arg === '--tag') {
      tag = takeValue('--tag', i);
      i += 1;
    } else if (arg.startsWith('--tag=')) {
      tag = arg.slice('--tag='.length);
    } else if (arg === '--repo') {
      repo = takeValue('--repo', i);
      i += 1;
    } else if (arg.startsWith('--repo=')) {
      repo = arg.slice('--repo='.length);
    } else if (arg === '--root') {
      rootDir = resolve(takeValue('--root', i));
      i += 1;
    } else if (arg.startsWith('--root=')) {
      rootDir = resolve(arg.slice('--root='.length));
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (pluginName === null) {
      pluginName = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return { help, pluginName, outDir, tag, repo, rootDir, json };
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
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(
        'Usage: node scripts/package-plugin.mjs <plugin-name> [--out-dir <dir>] [--tag <tag>] [--repo <owner/repo>] [--root <dir>] [--json]'
      );
      process.exit(0);
    }
    if (!opts.pluginName) {
      throw new Error('Missing required <plugin-name> argument.');
    }
    const result = packagePlugin(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Packaged ${result.name}@${result.version} (${result.bytes} bytes) -> ${result.zipPath} (sha256: ${result.sha256})`
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
