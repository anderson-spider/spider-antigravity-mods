#!/usr/bin/env node
/**
 * Generates static GitHub Pages catalog files (`marketplace.json` and
 * `updates.json`) from either a JSON list of published releases or a local
 * directory of `.zip` + `.zip.sha256` package artifacts.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REPO = 'anderson-spider/spider-antigravity-mods';
const DEFAULT_PLUGINS_DIR = join(DEFAULT_ROOT, 'plugins');
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const ZIP_ARTIFACT_REGEX = /^([a-z0-9][a-z0-9-]*?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.zip$/;
const MAX_RELEASE_NOTES_CHARS = 1000;

function compareSemver(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split('-', 2);
    const nums = core.split('.').map((n) => Number.parseInt(n, 10));
    return { nums, pre: pre ?? '' };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

function truncateSafeText(text, maxChars = MAX_RELEASE_NOTES_CHARS) {
  if (text.length <= maxChars) return text;
  let end = maxChars - 3;
  // Avoid splitting a UTF-16 surrogate pair.
  if (end > 0) {
    const prevCode = text.charCodeAt(end - 1);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
      end -= 1;
    }
  }
  let sliced = text.slice(0, end);
  const lastBreak = Math.max(sliced.lastIndexOf('\n'), sliced.lastIndexOf(' '));
  if (lastBreak > Math.floor(maxChars * 0.75)) {
    sliced = sliced.slice(0, lastBreak);
  }
  return `${sliced.trimEnd()}...`;
}

function markdownSectionToPlainText(markdown) {
  const plain = markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/^\s*#{3,6}\s+(.+?)\s*$/gm, '$1:')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return truncateSafeText(plain, MAX_RELEASE_NOTES_CHARS);
}

/**
 * Extracts the changelog section matching `targetVersion` (or the top/latest
 * `## ` section if not found) from CHANGELOG.md and normalizes it to plain text.
 */
export function extractReleaseNotes(changelogContent, targetVersion) {
  const lines = changelogContent.split(/\r?\n/);
  const sections = [];
  let current = null;
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      continue;
    }
    if (!inFence) {
      const headingMatch = line.match(/^\s*##\s+(.+?)\s*$/);
      if (headingMatch) {
        const tokenMatch = headingMatch[1].match(/^\[?([^\]\s(]+)\]?(?:\s|\(|$)/);
        current = {
          version: tokenMatch ? tokenMatch[1] : headingMatch[1],
          lines: [],
        };
        sections.push(current);
        continue;
      }
    }
    if (current) {
      current.lines.push(line);
    }
  }

  if (sections.length === 0) return '';
  const chosen =
    (targetVersion ? sections.find((sec) => sec.version === targetVersion) : undefined) ??
    sections[0];

  return markdownSectionToPlainText(chosen.lines.join('\n'));
}

function loadArtifactsEntries(artifactsDir, repo) {
  const resolvedArtifactsDir = resolve(artifactsDir);
  if (!existsSync(resolvedArtifactsDir)) {
    throw new Error(`Artifacts directory does not exist: ${resolvedArtifactsDir}`);
  }

  const entries = readdirSync(resolvedArtifactsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.zip'))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (entries.length === 0) {
    throw new Error(`No .zip artifacts found in ${resolvedArtifactsDir}`);
  }

  const byName = new Map();

  for (const zipName of entries) {
    const match = zipName.match(ZIP_ARTIFACT_REGEX);
    if (!match) {
      throw new Error(
        `Artifact filename "${zipName}" does not match "<plugin>-<version>.zip"`
      );
    }
    const [, name, version] = match;
    const shaFilePath = join(resolvedArtifactsDir, `${zipName}.sha256`);
    if (!existsSync(shaFilePath)) {
      throw new Error(`Missing checksum file for ${zipName}: ${shaFilePath}`);
    }
    const shaContent = readFileSync(shaFilePath, 'utf8').trim();
    const shaMatch = shaContent.match(/^([0-9a-f]{64})(?:\s|$)/i);
    if (!shaMatch) {
      throw new Error(`Invalid SHA-256 format in ${shaFilePath}`);
    }

    const existing = byName.get(name);
    if (existing && compareSemver(existing.version, version) >= 0) {
      continue;
    }

    const tag = `${name}-v${version}`;
    byName.set(name, {
      name,
      version,
      tag,
      downloadUrl: `https://github.com/${repo}/releases/download/${tag}/${zipName}`,
      releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
      sha256: shaMatch[1].toLowerCase(),
    });
  }

  return Array.from(byName.values());
}

function loadReleaseJsonEntries(inputPath) {
  const resolvedInput = resolve(inputPath);
  if (!existsSync(resolvedInput)) {
    throw new Error(`Releases input JSON not found: ${resolvedInput}`);
  }
  const parsed = JSON.parse(readFileSync(resolvedInput, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error(`Releases input JSON must be an array: ${resolvedInput}`);
  }

  return parsed.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Release entry at index ${idx} must be an object`);
    }
    for (const field of ['name', 'version', 'tag', 'downloadUrl', 'releaseUrl', 'sha256']) {
      if (typeof item[field] !== 'string' || !item[field].trim()) {
        throw new Error(`Release entry at index ${idx} is missing valid "${field}"`);
      }
    }
    if (!SHA256_HEX_REGEX.test(item.sha256.trim())) {
      throw new Error(`Release entry "${item.name}" has invalid sha256: ${item.sha256}`);
    }
    return {
      name: item.name.trim(),
      version: item.version.trim(),
      tag: item.tag.trim(),
      downloadUrl: item.downloadUrl.trim(),
      releaseUrl: item.releaseUrl.trim(),
      sha256: item.sha256.trim().toLowerCase(),
    };
  });
}

/**
 * Builds `marketplace.json` and `updates.json` in `outDir`.
 */
export function buildCatalog({
  inputPath,
  artifactsDir,
  outDir,
  repo = DEFAULT_REPO,
  pluginsDir = DEFAULT_PLUGINS_DIR,
  updatedAt = new Date().toISOString(),
} = {}) {
  if ((inputPath && artifactsDir) || (!inputPath && !artifactsDir)) {
    throw new Error('Specify exactly one of --input or --artifacts-dir');
  }
  if (!outDir) {
    throw new Error('Missing required --out-dir');
  }
  if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`Invalid repository slug (expected owner/repo): ${JSON.stringify(repo)}`);
  }

  const [ownerName, repoName] = repo.split('/');
  const resolvedPluginsDir = resolve(pluginsDir);
  const resolvedOutDir = resolve(outDir);

  const rawEntries = inputPath
    ? loadReleaseJsonEntries(inputPath)
    : loadArtifactsEntries(artifactsDir, repo);

  const sortedEntries = [...rawEntries].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );

  const marketplacePlugins = [];
  const updatesPlugins = {};

  for (const entry of sortedEntries) {
    const pluginDir = join(resolvedPluginsDir, entry.name);
    const manifestPath = join(pluginDir, 'plugin.json');
    if (!existsSync(manifestPath)) {
      throw new Error(`Missing plugin.json for "${entry.name}": ${manifestPath}`);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.description !== 'string' || !manifest.description.trim()) {
      throw new Error(`Missing "description" in ${manifestPath}`);
    }

    const changelogPath = join(pluginDir, 'CHANGELOG.md');
    const releaseNotes = existsSync(changelogPath)
      ? extractReleaseNotes(readFileSync(changelogPath, 'utf8'), entry.version)
      : '';

    marketplacePlugins.push({
      name: entry.name,
      version: entry.version,
      description: manifest.description,
      source: {
        url: entry.downloadUrl,
        sha256: entry.sha256,
      },
    });

    updatesPlugins[entry.name] = {
      version: entry.version,
      tag: entry.tag,
      releaseUrl: entry.releaseUrl,
      downloadUrl: entry.downloadUrl,
      sha256: entry.sha256,
      releaseNotes,
    };
  }

  const marketplace = {
    name: repoName,
    owner: {
      name: ownerName,
      url: `https://github.com/${ownerName}`,
    },
    plugins: marketplacePlugins,
  };

  const updates = {
    schemaVersion: 1,
    updatedAt,
    repository: repo,
    plugins: updatesPlugins,
  };

  mkdirSync(resolvedOutDir, { recursive: true });
  const marketplacePath = join(resolvedOutDir, 'marketplace.json');
  const updatesPath = join(resolvedOutDir, 'updates.json');

  writeFileSync(marketplacePath, `${JSON.stringify(marketplace, null, 2)}\n`, 'utf8');
  writeFileSync(updatesPath, `${JSON.stringify(updates, null, 2)}\n`, 'utf8');

  return {
    marketplacePath,
    updatesPath,
    marketplace,
    updates,
  };
}

function parseArgs(argv) {
  let inputPath;
  let artifactsDir;
  let outDir;
  let repo = DEFAULT_REPO;
  let pluginsDir = DEFAULT_PLUGINS_DIR;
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
    } else if (arg === '--input') {
      inputPath = takeValue('--input', i);
      i += 1;
    } else if (arg.startsWith('--input=')) {
      inputPath = arg.slice('--input='.length);
    } else if (arg === '--artifacts-dir') {
      artifactsDir = takeValue('--artifacts-dir', i);
      i += 1;
    } else if (arg.startsWith('--artifacts-dir=')) {
      artifactsDir = arg.slice('--artifacts-dir='.length);
    } else if (arg === '--out-dir') {
      outDir = takeValue('--out-dir', i);
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      outDir = arg.slice('--out-dir='.length);
    } else if (arg === '--repo') {
      repo = takeValue('--repo', i);
      i += 1;
    } else if (arg.startsWith('--repo=')) {
      repo = arg.slice('--repo='.length);
    } else if (arg === '--plugins-dir') {
      pluginsDir = takeValue('--plugins-dir', i);
      i += 1;
    } else if (arg.startsWith('--plugins-dir=')) {
      pluginsDir = arg.slice('--plugins-dir='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { help, inputPath, artifactsDir, outDir, repo, pluginsDir };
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
        'Usage: node scripts/build-catalog.mjs (--input <releases-json> | --artifacts-dir <dir>) --out-dir <dir> [--repo <owner/repo>] [--plugins-dir <dir>]'
      );
      process.exit(0);
    }
    const result = buildCatalog(opts);
    console.log(
      `Built catalog (${result.marketplace.plugins.length} plugins) -> ${result.marketplacePath}, ${result.updatesPath}`
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
