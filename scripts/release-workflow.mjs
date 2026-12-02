#!/usr/bin/env node
/**
 * Steps of `.github/workflows/release.yml` that used to be inline Node heredocs.
 *
 *   resolve-target     Resolve and validate the plugin, version, and tag to release.
 *                      Reads EVENT_NAME, REF_NAME, and INPUT_PLUGIN from the environment.
 *   package-outputs    Turn `package-plugin.mjs --json` metadata into step outputs.
 *   release-notes      Write the GitHub Release body from the plugin's CHANGELOG.
 *   collect-releases   List the latest published release of every plugin, with its
 *                      verified SHA-256, as the input of `build-catalog.mjs --input`.
 *   catalog-hash       Output the SHA-256 of the built `marketplace.json`.
 *   verify-pages       Wait until the deployed site serves that same `marketplace.json`.
 *
 * Step outputs go to `$GITHUB_OUTPUT` when it is set, otherwise to stdout.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PLUGIN_NAME_REGEX,
  compareSemver,
  extractChangelogSection,
  isReleaseVersion,
  parseReleaseTag,
  parseSha256File,
} from './release-utils.mjs';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readManifest(rootDir, plugin) {
  const manifestPath = join('plugins', plugin, 'plugin.json');
  const absolute = join(rootDir, manifestPath);
  if (!existsSync(absolute)) {
    throw new Error(`Unknown plugin "${plugin}": missing ${manifestPath}`);
  }
  return { manifestPath, manifest: JSON.parse(readFileSync(absolute, 'utf8')) };
}

/**
 * Resolves what to release. A tag push must be `<plugin>-v<version>` with the version
 * equal to `plugins/<plugin>/plugin.json`; a manual dispatch names the plugin and
 * releases its current manifest version.
 *
 * @returns {{ plugin: string, version: string, tag: string, hasBuildUi: boolean }}
 */
export function resolveReleaseTarget({ eventName, refName = '', inputPlugin = '', rootDir = DEFAULT_ROOT }) {
  let plugin;
  let tag;

  if (eventName === 'push') {
    const parsed = parseReleaseTag(refName);
    if (!parsed) {
      throw new Error(`Tag "${refName}" does not match "<plugin>-v<semver>"`);
    }
    plugin = parsed.plugin;
    const { manifestPath, manifest } = readManifest(rootDir, plugin);
    if (manifest.version !== parsed.version) {
      throw new Error(
        `Tag version "${parsed.version}" does not match ${manifestPath} version "${manifest.version}"`
      );
    }
    tag = refName;
  } else {
    const name = String(inputPlugin ?? '').trim();
    if (!name || !PLUGIN_NAME_REGEX.test(name)) {
      throw new Error('Provide a valid "plugin" input when rebuild_pages_only is false');
    }
    plugin = name;
    const { manifest } = readManifest(rootDir, plugin);
    tag = `${plugin}-v${manifest.version}`;
  }

  const { manifest } = readManifest(rootDir, plugin);
  const pkgJsonPath = join(rootDir, 'plugins', plugin, 'package.json');
  const pkgJson = existsSync(pkgJsonPath) ? JSON.parse(readFileSync(pkgJsonPath, 'utf8')) : {};

  return {
    plugin,
    version: manifest.version,
    tag,
    hasBuildUi: Boolean(pkgJson?.scripts?.['build:ui']),
  };
}

/**
 * The GitHub Release body: the CHANGELOG section of exactly `version` as Markdown
 * (or a one-line placeholder when there is none), then the archive's SHA-256.
 */
export function buildReleaseNotes({ changelogContent = '', plugin, version, tag, sha256 }) {
  const body = extractChangelogSection(changelogContent, version);
  return [body || `Release \`${tag}\`.`, '', '---', `SHA-256 (\`${plugin}-${version}.zip\`): \`${sha256}\``].join(
    '\n'
  );
}

/**
 * The releases of `pluginName` among `releases` (`[{ tagName }]`), newest first.
 * Tags of other plugins and tags with an invalid version are ignored.
 *
 * @returns {{ tag: string, version: string }[]}
 */
export function releaseCandidates(pluginName, releases) {
  const prefix = `${pluginName}-v`;
  const matching = [];
  for (const rel of releases) {
    if (typeof rel?.tagName !== 'string' || !rel.tagName.startsWith(prefix)) continue;
    const version = rel.tagName.slice(prefix.length);
    if (isReleaseVersion(version)) matching.push({ tag: rel.tagName, version });
  }
  return matching.sort((a, b) => compareSemver(b.version, a.version));
}

function defaultGh(args) {
  return execFileSync('gh', args, { encoding: 'utf8' });
}

/**
 * For every plugin, picks the newest published release that carries both
 * `<plugin>-<version>.zip` and its `.sha256` asset, and reads the digest.
 * `gh(args)` runs the GitHub CLI and returns its stdout; it is injectable for tests.
 */
export function collectLatestReleases({ pluginNames, hashDir, gh = defaultGh, log = console.log }) {
  const releases = JSON.parse(
    gh(['release', 'list', '--exclude-drafts', '--exclude-pre-releases', '--limit', '200', '--json', 'tagName'])
  );
  const entries = [];

  for (const name of pluginNames) {
    const candidates = releaseCandidates(name, releases);
    if (candidates.length === 0) {
      log(`No published release found for ${name}; skipping.`);
      continue;
    }

    for (const candidate of candidates) {
      const detail = JSON.parse(gh(['release', 'view', candidate.tag, '--json', 'tagName,url,assets']));
      const expectedZip = `${name}-${candidate.version}.zip`;
      const expectedSha = `${expectedZip}.sha256`;
      const zipAsset = detail.assets?.find((a) => a.name === expectedZip);
      const shaAsset = detail.assets?.find((a) => a.name === expectedSha);
      if (!zipAsset || !shaAsset) {
        log(`Release ${candidate.tag} is missing ${expectedZip} or ${expectedSha}; skipping candidate.`);
        continue;
      }
      const pluginHashDir = join(hashDir, name);
      mkdirSync(pluginHashDir, { recursive: true });
      gh(['release', 'download', candidate.tag, '--pattern', expectedSha, '--dir', pluginHashDir, '--clobber']);
      const sha256 = parseSha256File(readFileSync(join(pluginHashDir, expectedSha), 'utf8'));
      if (!sha256) {
        throw new Error(`Invalid sha256 asset content in ${candidate.tag}/${expectedSha}`);
      }
      entries.push({
        name,
        version: candidate.version,
        tag: candidate.tag,
        downloadUrl: zipAsset.url,
        releaseUrl: detail.url,
        sha256,
      });
      break;
    }
  }

  return entries;
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function defaultSleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Waits until `<siteUrl>/marketplace.json` is the catalog that was just built, by comparing its SHA-256.
 * GitHub Pages can report a deployment as successful and keep serving the previous one, so the deploy
 * job checks what the site really serves. Every attempt uses a new query string, which is a new cache
 * key, so the CDN has to ask the origin. Throws after `attempts` tries; `fetchImpl` and `sleep` are
 * injectable for tests.
 */
export async function verifyPublishedCatalog({
  siteUrl,
  sha256,
  attempts = 12,
  intervalMs = 15_000,
  fetchImpl = fetch,
  sleep = defaultSleep,
  log = console.log,
}) {
  const expected = String(sha256).toLowerCase();
  const catalogUrl = `${String(siteUrl).replace(/\/+$/, '')}/marketplace.json`;
  let last = 'no answer';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(`${catalogUrl}?verify=${Date.now()}-${attempt}`, {
        headers: { 'cache-control': 'no-cache' },
      });
      if (response.ok) {
        const served = sha256Hex(Buffer.from(await response.arrayBuffer()));
        if (served === expected) {
          log(`${catalogUrl} serves the catalog that was just deployed (attempt ${attempt} of ${attempts}).`);
          return { attempt };
        }
        last = `sha256 ${served}`;
      } else {
        last = `HTTP ${response.status}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    log(`Attempt ${attempt} of ${attempts}: ${last}`);
    if (attempt < attempts) await sleep(intervalMs);
  }
  throw new Error(
    `${catalogUrl} does not match the catalog that was just deployed (expected sha256 ${expected}, last answer: ${last}). ` +
      'The deployment itself was reported as successful, so run this workflow again with rebuild_pages_only=true.'
  );
}

function listPluginNames(rootDir) {
  return readdirSync(join(rootDir, 'plugins'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function writeOutputs(values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) {
    for (const line of lines) appendFileSync(outFile, line);
  } else {
    process.stdout.write(lines.join(''));
  }
}

const SHA256_HEX = /^[0-9a-f]{64}$/i;

/** The options each command accepts, besides the common `--root`. */
const COMMAND_OPTIONS = {
  'resolve-target': [],
  'package-outputs': ['meta'],
  'release-notes': ['plugin', 'version', 'tag', 'sha256', 'out'],
  'collect-releases': ['out', 'hash-dir'],
  'catalog-hash': ['file'],
  'verify-pages': ['site-url', 'sha256'],
};

function parseOptions(command, argv) {
  const allowed = new Set([...COMMAND_OPTIONS[command], 'root']);
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!allowed.has(name)) throw new Error(`Unknown option --${name} for ${command}`);
    if (eq !== -1) {
      opts[name] = arg.slice(eq + 1);
    } else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      opts[name] = value;
      i += 1;
    }
  }
  return opts;
}

function requireOption(opts, name) {
  const value = opts[name];
  if (typeof value !== 'string' || value === '') throw new Error(`Missing required option --${name}`);
  return value;
}

const USAGE = `Usage: node scripts/release-workflow.mjs <command> [options]

  resolve-target                     uses EVENT_NAME, REF_NAME, INPUT_PLUGIN
  package-outputs --meta <json>
  release-notes   --plugin <name> --version <x.y.z> --tag <tag> --sha256 <hex> --out <file>
  collect-releases --out <json> --hash-dir <dir>
  catalog-hash    --file <marketplace.json>
  verify-pages    --site-url <url> --sha256 <hex>

Common option: --root <dir> (repository root, default: this checkout)`;

/** Runs one command. Only `verify-pages` is asynchronous: it returns a promise, the others return nothing. */
export function runCli(argv, env = process.env) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(USAGE);
    return;
  }
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) {
    throw new Error(`Unknown command "${command}"\n\n${USAGE}`);
  }
  const opts = parseOptions(command, rest);
  const rootDir = resolve(opts.root ?? DEFAULT_ROOT);

  if (command === 'resolve-target') {
    const target = resolveReleaseTarget({
      eventName: env.EVENT_NAME,
      refName: env.REF_NAME,
      inputPlugin: env.INPUT_PLUGIN,
      rootDir,
    });
    writeOutputs({
      plugin: target.plugin,
      version: target.version,
      tag: target.tag,
      has_build_ui: target.hasBuildUi,
    });
  } else if (command === 'package-outputs') {
    const meta = JSON.parse(readFileSync(requireOption(opts, 'meta'), 'utf8'));
    writeOutputs({
      zip_path: relative(process.cwd(), meta.zipPath),
      sha256_path: relative(process.cwd(), meta.sha256Path),
      sha256: meta.sha256,
    });
  } else if (command === 'release-notes') {
    const plugin = requireOption(opts, 'plugin');
    const changelogPath = join(rootDir, 'plugins', plugin, 'CHANGELOG.md');
    const notes = buildReleaseNotes({
      changelogContent: existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '',
      plugin,
      version: requireOption(opts, 'version'),
      tag: requireOption(opts, 'tag'),
      sha256: requireOption(opts, 'sha256'),
    });
    writeFileSync(requireOption(opts, 'out'), `${notes}\n`, 'utf8');
  } else if (command === 'collect-releases') {
    const out = requireOption(opts, 'out');
    const entries = collectLatestReleases({
      pluginNames: listPluginNames(rootDir),
      hashDir: requireOption(opts, 'hash-dir'),
    });
    writeFileSync(out, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
    console.log(`Collected ${entries.length} released plugin(s).`);
  } else if (command === 'catalog-hash') {
    writeOutputs({ catalog_sha256: sha256Hex(readFileSync(requireOption(opts, 'file'))) });
  } else if (command === 'verify-pages') {
    const siteUrl = requireOption(opts, 'site-url');
    const sha256 = requireOption(opts, 'sha256');
    if (!SHA256_HEX.test(sha256)) throw new Error('--sha256 must be a 64-character hex digest');
    return verifyPublishedCatalog({ siteUrl, sha256 });
  }
  return undefined;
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
  Promise.resolve()
    .then(() => runCli(process.argv.slice(2)))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
