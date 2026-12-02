/**
 * Pure helpers shared by the release scripts and `.github/workflows/release.yml`:
 * release tag parsing, SemVer ordering, `.sha256` asset parsing, and CHANGELOG
 * section extraction. Node built-ins only; no side effects on import.
 */

import { SEMVER_REGEX } from './check-versions.mjs';

/** `<plugin>-v<semver>`, for example `gitlab-v0.8.1` or `usage-monitor-v2.3.0-rc.1`. */
export const RELEASE_TAG_REGEX = /^([a-z0-9][a-z0-9-]*)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** Plugin directory names accepted as release targets. */
export const PLUGIN_NAME_REGEX = /^[a-z0-9][a-z0-9-]*$/;

export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Parses a release tag into `{ plugin, version }`, or returns `null` when it does
 * not match `<plugin>-v<semver>`.
 */
export function parseReleaseTag(tag) {
  const match = typeof tag === 'string' ? tag.match(RELEASE_TAG_REGEX) : null;
  return match ? { plugin: match[1], version: match[2] } : null;
}

/** True when `version` is `X.Y.Z` with an optional `-prerelease` suffix. */
export function isReleaseVersion(version) {
  return typeof version === 'string' && SEMVER_REGEX.test(version);
}

/**
 * Orders two `X.Y.Z[-pre]` versions: negative when `a < b`, positive when `a > b`,
 * `0` when equal. A release sorts above any prerelease of the same core version;
 * prerelease suffixes compare as plain strings.
 */
export function compareSemver(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split('-', 2);
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10)), pre: pre ?? '' };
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

/**
 * Reads the digest from a `sha256sum`-style asset (`<hex>` or `<hex>  <file>`).
 * Returns the lowercase hex digest, or `null` when the text does not start with one.
 */
export function parseSha256File(text) {
  const match = String(text ?? '')
    .trim()
    .match(/^([0-9a-f]{64})(?:\s|$)/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Splits a CHANGELOG into its `## <version>` sections, in file order. Headings may
 * be `## 1.2.3`, `## [1.2.3]`, or carry a suffix such as `## 1.2.3 - 2026-01-01`.
 * Lines inside fenced code blocks never start a section. Text before the first
 * section is dropped.
 */
export function splitChangelogSections(changelogContent) {
  const sections = [];
  let current = null;
  let inFence = false;

  for (const line of String(changelogContent ?? '').split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      continue;
    }
    if (!inFence) {
      const headingMatch = line.match(/^\s*##\s+(.+?)\s*$/);
      if (headingMatch) {
        const tokenMatch = headingMatch[1].match(/^\[?([^\]\s(]+)\]?(?:\s|\(|$)/);
        current = { version: tokenMatch ? tokenMatch[1] : headingMatch[1], lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (current) current.lines.push(line);
  }

  return sections;
}

/**
 * Returns the raw Markdown body of the CHANGELOG section for exactly `version`,
 * trimmed, or `''` when there is no such section. It never falls back to another
 * version's notes.
 */
export function extractChangelogSection(changelogContent, version) {
  const section = splitChangelogSections(changelogContent).find((sec) => sec.version === version);
  return section ? section.lines.join('\n').trim() : '';
}
