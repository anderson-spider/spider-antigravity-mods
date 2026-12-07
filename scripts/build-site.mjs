#!/usr/bin/env node
/**
 * Generates the static GitHub Pages landing page (`index.html`) and copies
 * site assets, plugin logos, and screenshots into `--out-dir`.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractReleaseNotes } from './build-catalog.mjs';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REPO = 'anderson-spider/spider-antigravity-mods';
const DEFAULT_PLUGINS_DIR = join(DEFAULT_ROOT, 'plugins');
const DEFAULT_SITE_DIR = join(DEFAULT_ROOT, 'site');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SHOWCASE_ORDER = ['session-lens', 'gitlab', 'claude-agent', 'sonarqube', 'tailscale'];

const CURATED_EDITORIAL = {
  'session-lens': {
    kind: 'ui',
    headline: 'Local telemetry, tool analytics, and session health',
    summary:
      'Track token throughput, first-token latency, context breakdown, per-step and historical tool telemetry, quota pace, and prompt cache diagnostics offline inside Antigravity.',
    surfacesLabel: 'Global sidebar, side pane, inline card, CLI',
    highlights: [
      'Tracks per-step built-in and MCP tool calls with individual durations, error statuses, multi-select filtering, and Calls/Time rankings.',
      'Attributes prompt cache misses across mode switches, model changes, idle gaps, and compaction resets.',
      'Tracks 5-hour and weekly quota burn rates with expected-pace markers and inspects 10 prompt context categories.',
    ],
    tabLabels: {
      'dashboard-overview.png': 'Overview',
      'dashboard-consumption.png': 'Usage',
      'dashboard-steps.png': 'Steps',
      'session-health-card.png': 'Health card',
    },
    attribution: {
      prefix: 'Adapted from',
      repoLabel: 'yuhuan-dev/antigravity-usage-monitor',
      repoUrl: 'https://github.com/yuhuan-dev/antigravity-usage-monitor',
      suffix: '(GPL-3.0-only); Session Health heuristics adapted from',
      secondaryLabel: 'INK-Q/agy-fast',
      secondaryUrl: 'https://github.com/INK-Q/agy-fast',
      secondarySuffix: '(MIT).',
    },
  },
  gitlab: {
    kind: 'ui',
    headline: 'Merge request review in your editor',
    summary:
      'Review diffs, fix individual comments or failing CI jobs in one click, manage inline replies and drafts, and check out isolated worktrees across gitlab.com and self-hosted GitLab.',
    surfacesLabel: 'Global sidebar, side pane, 7 MCP tools',
    highlights: [
      'Granular Fix and accumulative Add to chat handoffs on review threads, failing CI jobs (with auto-fetched error logs), and diff lines, plus Resolve conflicts and Explain MR.',
      'Multi-project MR queue with adaptive polling, qualifier search, Saved Views, and T3 Code-style Bot/Resolved filters with Newest/Oldest discussion sorting.',
      'Path-compressed diff tree with Viewed tracking, inline replies/edits, batch draft publishing, and host-isolated token mapping.',
    ],
    tabLabels: {
      'mr-dashboard-summary.png': 'Summary',
      'mr-code-diff.png': 'Code diff',
      'mr-discussions.png': 'Discussions',
    },
    attribution: {
      prefix: 'Review actions and discussion filtering UX inspired by',
      repoLabel: 'T3 Code (pingdotgg/t3code)',
      repoUrl: 'https://github.com/pingdotgg/t3code',
      suffix: '(MIT).',
    },
  },
  'claude-agent': {
    kind: 'ui',
    headline: 'Live Claude Code bridge and monitor',
    summary:
      'Dispatch interactive Claude Code runs over ACP with streaming replies, grouped tool timelines, inline diffs, and permission approvals.',
    surfacesLabel: 'Side pane, 3 MCP tools',
    highlights: [
      'Streams responses and tool activity in the side pane while delivering completed replies back to chat.',
      'Handles live Allow once, Allow always, and Reject permission prompts with inline diff previews.',
      'Tracks Antigravity-created runs locally with scoped archiving and undoable cleanup.',
    ],
    tabLabels: {
      'session-monitor.png': 'Session monitor',
      'permission-approval.png': 'Permission approval',
    },
  },
  sonarqube: {
    kind: 'mcp',
    headline: 'Read-only quality gate diagnostics',
    summary:
      'Inspect SonarQube 9.x quality gates, new-code coverage, open issues, rule guidance, and security hotspots over HTTP GET.',
    surfacesLabel: '8 read-only MCP tools',
    highlights: [
      'Auto-detects sonar.projectKey by walking up to the nearest repository root.',
      'Separates prod and optional stage environments without mixing URLs or tokens.',
      'Masks raw and Base64 credentials in all tool outputs and strips auth on cross-origin redirects.',
    ],
    schematic: {
      title: 'Read-only SonarQube 9.x Web API tools',
      endpoint: 'https://sonarqube.example.com · my-org:my-app',
      tools: [
        { name: 'sonarqube_quality_gate', purpose: 'Quality gate status and threshold conditions' },
        { name: 'sonarqube_measures', purpose: 'Up to 20 project metrics with new-code precedence' },
        { name: 'sonarqube_file_measures', purpose: 'Paged per-file coverage and duplication sorting' },
        { name: 'sonarqube_issues', purpose: 'Open, confirmed, and reopened issues with filters' },
        { name: 'sonarqube_issue', purpose: 'Single open issue inspection by issueKey' },
        { name: 'sonarqube_rule', purpose: 'Rule description with compliant and noncompliant examples' },
        { name: 'sonarqube_hotspots', purpose: 'Security hotspots filtered by review status' },
        { name: 'sonarqube_branches', purpose: 'Analyzed branches and pull requests with gate status' },
      ],
    },
  },
  tailscale: {
    kind: 'mcp',
    headline: 'Tailnet control plane via API v2',
    summary:
      'Inspect devices, subnet routes, exit nodes, MagicDNS, auth keys, webhooks, and HuJSON ACL policies over Tailscale API v2.',
    surfacesLabel: '2 MCP tools',
    highlights: [
      'Supports both API access tokens and OAuth trust credentials with in-memory token caching and automatic 401 refresh.',
      'Strips secret fields on reads, masks configured credentials across outputs, and blocks whole-tailnet deletion.',
      'Supports HuJSON comments and ETag/If-Match optimistic concurrency for safe ACL policy updates.',
    ],
    schematic: {
      title: 'Tailscale API v2 MCP tools',
      endpoint: 'https://api.tailscale.com/api/v2 · tailnet -',
      tools: [
        { name: 'tailscale_get', purpose: 'Read devices, ACLs, DNS, keys, and routes with secret redaction and field filtering' },
        { name: 'tailscale_write', purpose: 'Update ACLs (HuJSON + If-Match), routes, tags, keys, and webhooks after confirmation' },
      ],
    },
  },
};

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function sanitizeCopyText(value) {
  return String(value ?? '')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s+–\s+/g, ', ')
    .trim();
}

function humanizeFileLabel(fileName) {
  const base = fileName.replace(/\.[^.]+$/, '');
  const spaced = base.replace(/[-_]+/g, ' ').trim();
  if (!spaced) return 'Preview';
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Reads pixel dimensions from a PNG file's IHDR chunk (bytes 16..23).
 */
export function readPngDimensions(filePath) {
  try {
    const buf = readFileSync(filePath);
    if (buf.length < 24) return null;
    if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width <= 0 || height <= 0) return null;
    return { width, height };
  } catch {
    return null;
  }
}

/**
 * Extracts `![alt](./assets/screenshots/<file>.png)` references and optional
 * italicized captions immediately following each image in README.md.
 */
export function extractScreenshotsFromReadme(readmeContent) {
  const lines = String(readmeContent || '').split(/\r?\n/);
  const items = [];
  const seenFiles = new Set();

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(
      /!\[([^\]]*)\]\(\s*<?(?:\.\/)?assets\/screenshots\/([^\s)>]+)>?\s*\)/
    );
    if (!match) continue;
    const alt = match[1].trim();
    const file = match[2].trim();
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);

    let caption = '';
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
      const candidate = lines[j].trim();
      if (!candidate) continue;
      const italicMatch = candidate.match(/^\*([^*].*?)\*$/);
      if (italicMatch) {
        caption = italicMatch[1].replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
      }
      break;
    }

    items.push({
      file,
      alt: sanitizeCopyText(alt || humanizeFileLabel(file)),
      caption: sanitizeCopyText(caption),
    });
  }

  return items;
}

function buildLocalCatalogData(pluginsDir, repo, updatedAt) {
  const entries = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const marketplacePlugins = [];
  const updatesPlugins = {};

  for (const name of entries) {
    const pluginDir = join(pluginsDir, name);
    const manifestPath = join(pluginDir, 'plugin.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const version = String(manifest.version || '0.0.0');
    const tag = `${name}-v${version}`;
    const downloadUrl = `https://github.com/${repo}/releases/download/${tag}/${name}-${version}.zip`;
    const releaseUrl = `https://github.com/${repo}/releases/tag/${tag}`;
    const changelogPath = join(pluginDir, 'CHANGELOG.md');
    const releaseNotes = existsSync(changelogPath)
      ? extractReleaseNotes(readFileSync(changelogPath, 'utf8'), version)
      : '';

    marketplacePlugins.push({
      name,
      version,
      description: String(manifest.description || ''),
      source: {
        url: downloadUrl,
        sha256: 'local-preview',
      },
    });

    updatesPlugins[name] = {
      version,
      tag,
      releaseUrl,
      downloadUrl,
      sha256: 'local-preview',
      releaseNotes,
    };
  }

  const [ownerName, repoName] = repo.split('/');
  return {
    marketplace: {
      name: repoName,
      owner: {
        name: ownerName,
        url: `https://github.com/${ownerName}`,
      },
      plugins: marketplacePlugins,
    },
    updates: {
      schemaVersion: 1,
      updatedAt,
      repository: repo,
      plugins: updatesPlugins,
    },
  };
}

function sortPluginsForShowcase(plugins) {
  const rank = new Map(SHOWCASE_ORDER.map((name, idx) => [name, idx]));
  return [...plugins].sort((a, b) => {
    const ra = rank.has(a.name) ? rank.get(a.name) : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.name) ? rank.get(b.name) : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

function enrichPlugin({ catalogEntry, updateInfo, repo, pluginsDir, outDir }) {
  const name = catalogEntry.name;
  const pluginDir = join(pluginsDir, name);
  const manifestPath = join(pluginDir, 'plugin.json');
  const manifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8'))
    : {};

  const mcpConfigPath = join(pluginDir, 'mcp_config.json');
  const mcpConfig = existsSync(mcpConfigPath)
    ? JSON.parse(readFileSync(mcpConfigPath, 'utf8'))
    : {};

  const variableNames = [];
  if (mcpConfig.mcpServers && typeof mcpConfig.mcpServers === 'object') {
    for (const server of Object.values(mcpConfig.mcpServers)) {
      if (Array.isArray(server?.variables)) {
        for (const v of server.variables) {
          if (typeof v?.name === 'string' && v.name.trim()) {
            variableNames.push(v.name.trim());
          }
        }
      }
    }
  }

  const editorial = CURATED_EDITORIAL[name];
  const displayName = sanitizeCopyText(manifest.displayName || humanizeFileLabel(name));
  const version = String(catalogEntry.version || manifest.version || '0.0.0');
  const license = String(manifest.license || 'MIT');
  const ref = updateInfo?.tag || 'main';
  const installCmd = `agy plugin install https://github.com/${repo}/tree/${ref}/plugins/${name}`;
  const homepage =
    typeof manifest.homepage === 'string' && manifest.homepage.trim()
      ? manifest.homepage.trim()
      : `https://github.com/${repo}/tree/${ref}/plugins/${name}`;

  let logoHref = './favicon.svg';
  const logoRel = typeof manifest.logo === 'string' && manifest.logo.trim() ? manifest.logo.trim() : 'assets/logo.svg';
  const logoSrcPath = join(pluginDir, logoRel);
  if (existsSync(logoSrcPath)) {
    const logosOutDir = join(outDir, 'assets', 'logos');
    mkdirSync(logosOutDir, { recursive: true });
    copyFileSync(logoSrcPath, join(logosOutDir, `${name}.svg`));
    logoHref = `./assets/logos/${name}.svg`;
  }

  const readmePath = join(pluginDir, 'README.md');
  const readmeContent = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';
  const extractedShots = extractScreenshotsFromReadme(readmeContent);
  const screenshotsOutDir = join(outDir, 'assets', 'screenshots', name);
  const screenshots = [];

  for (const shot of extractedShots) {
    const srcPath = join(pluginDir, 'assets', 'screenshots', shot.file);
    if (!existsSync(srcPath)) continue;
    mkdirSync(screenshotsOutDir, { recursive: true });
    copyFileSync(srcPath, join(screenshotsOutDir, shot.file));
    const dims = readPngDimensions(srcPath);
    const label = editorial?.tabLabels?.[shot.file] || humanizeFileLabel(shot.file);
    screenshots.push({
      file: shot.file,
      label,
      src: `./assets/screenshots/${name}/${shot.file}`,
      alt: shot.alt,
      caption: shot.caption || shot.alt,
      width: dims?.width,
      height: dims?.height,
    });
  }

  const keywords = Array.isArray(manifest.keywords)
    ? manifest.keywords.map((kw) => sanitizeCopyText(kw)).filter(Boolean)
    : [];

  const suggestedPrompts = Array.isArray(manifest.suggestedPrompts)
    ? manifest.suggestedPrompts.map((prompt) => sanitizeCopyText(prompt)).filter(Boolean)
    : [];

  const setupNote =
    variableNames.length > 0
      ? `Installs disabled until you enable the plugin and configure ${variableNames.join(' and ')} in Antigravity.`
      : 'Works out of the box with no API variable setup in Antigravity.';

  const headline = editorial?.headline || displayName;
  const summary = sanitizeCopyText(editorial?.summary || catalogEntry.description || manifest.description || '');
  const description = sanitizeCopyText(catalogEntry.description || manifest.description || '');
  const surfacesLabel = editorial?.surfacesLabel || (screenshots.length > 0 ? 'UI panel' : 'Antigravity plugin');
  const kind = editorial?.kind || (screenshots.length > 0 ? 'ui' : 'mcp');
  const schematic = editorial?.schematic || null;

  const toolTokens = schematic?.tools
    ? schematic.tools.flatMap((t) => [t.name, t.purpose])
    : [];

  const searchText = [
    name,
    displayName,
    headline,
    summary,
    description,
    surfacesLabel,
    license,
    ...keywords,
    ...suggestedPrompts,
    ...toolTokens,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return {
    name,
    displayName,
    version,
    license,
    kind,
    tag: updateInfo?.tag || `${name}-v${version}`,
    releaseUrl: updateInfo?.releaseUrl || catalogEntry.source?.url || homepage,
    downloadUrl: catalogEntry.source?.url || updateInfo?.downloadUrl || homepage,
    sha256: catalogEntry.source?.sha256 || updateInfo?.sha256 || '',
    homepage,
    installCmd,
    logoHref,
    headline,
    summary,
    description,
    surfacesLabel,
    keywords,
    suggestedPrompts,
    searchText,
    highlights: editorial?.highlights || [],
    schematic,
    setupNote,
    attribution: editorial?.attribution || null,
    releaseNotes: sanitizeCopyText(updateInfo?.releaseNotes || ''),
    screenshots,
  };
}

function renderCopyBlock({ codeId, codeText, ariaLabel, isPre = false, isPrompt = false }) {
  const codeMarkup = isPre
    ? `<pre id="${escapeHtml(codeId)}" class="install-code-pre"><code>${escapeHtml(codeText)}</code></pre>`
    : `<code id="${escapeHtml(codeId)}" class="${isPrompt ? 'prompt-text' : 'cmd-code'}">${escapeHtml(codeText)}</code>`;

  const buttonHtml = `<span class="copy-wrap">
    <button type="button" class="copy-button" command="--copy" commandfor="${escapeHtml(codeId)}" aria-label="${escapeHtml(ariaLabel)}">
      <svg class="icon-copy" aria-hidden="true" viewBox="0 0 16 16" fill="none">
        <rect x="5" y="5" width="8.5" height="9" rx="1.6" stroke="currentColor" stroke-width="1.4" />
        <path d="M3 10.5H2.6A1.6 1.6 0 0 1 1 8.9V2.6A1.6 1.6 0 0 1 2.6 1h6.3A1.6 1.6 0 0 1 10.5 2.6V3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
      </svg>
      <svg class="icon-check" aria-hidden="true" viewBox="0 0 16 16" fill="none">
        <path d="M3 8.5l3.2 3.2L13 4.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <span class="copy-tip" role="status"></span>
  </span>`;

  if (isPre) {
    return `<div class="cmd-block cmd-block-pre">
      <div class="cmd-pre-scroll">${codeMarkup}</div>
      ${buttonHtml}
    </div>`;
  }

  return `<div class="${isPrompt ? 'cmd-block prompt-block' : 'cmd-block'}">${codeMarkup}${buttonHtml}</div>`;
}

function renderSchematicPanel(schematic) {
  const rows = schematic.tools
    .map(
      (tool) => `<li class="schematic-row">
        <code class="schematic-tool">${escapeHtml(tool.name)}</code>
        <span class="schematic-purpose">${escapeHtml(tool.purpose)}</span>
      </li>`
    )
    .join('\n');

  return `<div class="schematic-panel">
    <div class="schematic-head">
      <span class="schematic-title">${escapeHtml(schematic.title)}</span>
      <span class="schematic-endpoint">${escapeHtml(schematic.endpoint)}</span>
    </div>
    <ul class="schematic-list">${rows}</ul>
  </div>`;
}

function renderCardPreview(plugin, isEager) {
  if (plugin.screenshots.length > 0) {
    const shot = plugin.screenshots[0];
    const dimAttrs =
      shot.width && shot.height ? ` width="${shot.width}" height="${shot.height}"` : '';
    const loadAttrs = isEager
      ? ' loading="eager" fetchpriority="high" decoding="async"'
      : ' loading="lazy" fetchpriority="low" decoding="async"';

    return `<img src="${escapeHtml(shot.src)}" alt="${escapeHtml(shot.alt)}"${dimAttrs}${loadAttrs} />`;
  }

  if (plugin.schematic) {
    const visibleTools = plugin.schematic.tools.slice(0, 4);
    const remaining = plugin.schematic.tools.length - visibleTools.length;
    const rows = visibleTools
      .map(
        (tool) => `<li class="card-schematic-row">
          <code class="card-schematic-tool">${escapeHtml(tool.name)}</code>
          <span class="card-schematic-purpose">${escapeHtml(tool.purpose)}</span>
        </li>`
      )
      .join('\n');

    return `<div class="card-schematic">
      <div class="card-schematic-head">
        <span class="card-schematic-endpoint">${escapeHtml(plugin.schematic.endpoint)}</span>
      </div>
      <ul class="card-schematic-list">
        ${rows}
        ${remaining > 0 ? `<li class="card-schematic-more">+${remaining} more MCP tools in inspector</li>` : ''}
      </ul>
    </div>`;
  }

  return `<div class="card-schematic">
    <div class="card-schematic-head">
      <span class="card-schematic-endpoint">${escapeHtml(plugin.name)}</span>
    </div>
    <p class="card-schematic-fallback">${escapeHtml(plugin.surfacesLabel)}</p>
  </div>`;
}

function renderShotFigure({ plugin, shot, gallery, galleryIndex, eager = false }) {
  const dimAttrs =
    shot.width && shot.height ? ` width="${shot.width}" height="${shot.height}"` : '';
  const loadAttrs = eager
    ? ' loading="eager" fetchpriority="high" decoding="async"'
    : ' loading="lazy" fetchpriority="low" decoding="async"';

  const galleryPayload = escapeHtml(
    JSON.stringify(
      gallery.map((item) => ({
        pluginTitle: `${plugin.displayName}: ${item.label}`,
        src: item.src,
        alt: item.alt,
        caption: item.caption,
        width: item.width,
        height: item.height,
      }))
    )
  );

  return `<figure class="shot-frame">
    <button
      type="button"
      class="shot-trigger"
      data-gallery="${galleryPayload}"
      data-gallery-index="${galleryIndex}"
      aria-label="Inspect full size preview: ${escapeHtml(plugin.displayName)} ${escapeHtml(shot.label)}"
    >
      <img src="${escapeHtml(shot.src)}" alt="${escapeHtml(shot.alt)}"${dimAttrs}${loadAttrs} />
      <span class="shot-zoom-label" aria-hidden="true">Expand</span>
    </button>
    ${shot.caption ? `<figcaption class="shot-caption">${escapeHtml(shot.caption)}</figcaption>` : ''}
  </figure>`;
}

function renderCatalogSection(plugins) {
  if (plugins.length === 0) {
    return `<div class="empty-state">No plugin releases published yet.</div>`;
  }

  const uiCount = plugins.filter((p) => p.kind === 'ui').length;
  const mcpCount = plugins.filter((p) => p.kind === 'mcp').length;
  const hasLead = plugins.length === 1 || (plugins.length >= 3 && plugins.length % 2 === 1);
  const countNoun = plugins.length === 1 ? 'plugin' : 'plugins';

  const cardsMarkup = plugins
    .map((p, index) => {
      const isLead = index === 0 && hasLead;
      const isEager = index === 0;
      return `<article
        class="plugin-card${isLead ? ' is-lead' : ''}"
        data-plugin="${escapeHtml(p.name)}"
        data-kind="${escapeHtml(p.kind)}"
        data-search="${escapeHtml(p.searchText)}"
      >
        <div class="card-media">
          <button
            type="button"
            class="card-media-trigger"
            data-open-plugin="${escapeHtml(p.name)}"
            aria-label="Inspect ${escapeHtml(p.displayName)} details"
          >
            ${renderCardPreview(p, isEager)}
          </button>
        </div>
        <div class="card-body">
          <div class="card-head-row">
            <div class="card-id">
              <img src="${escapeHtml(p.logoHref)}" alt="" class="card-logo" width="32" height="32" loading="lazy" />
              <h3 class="card-title">${escapeHtml(p.displayName)}</h3>
            </div>
            <span class="card-version">v${escapeHtml(p.version)}</span>
          </div>
          <p class="card-headline">${escapeHtml(p.headline)}</p>
          <p class="card-summary">${escapeHtml(p.summary)}</p>
          <p class="card-meta">${escapeHtml(p.surfacesLabel)} · ${escapeHtml(p.license)}</p>
          ${renderCopyBlock({
            codeId: `card-cmd-${p.name}`,
            codeText: p.installCmd,
            ariaLabel: `Copy install command for ${p.displayName}`,
          })}
          <div class="card-actions">
            <button type="button" class="card-inspect-link" data-open-plugin="${escapeHtml(p.name)}">Inspect details</button>
            <a href="${escapeHtml(p.homepage)}">Source</a>
            <a href="${escapeHtml(p.releaseUrl)}">Release</a>
          </div>
        </div>
      </article>`;
    })
    .join('\n');

  return `<div class="catalog-toolbar">
    <div class="search-field">
      <svg class="search-icon" aria-hidden="true" viewBox="0 0 20 20" fill="none">
        <circle cx="9" cy="9" r="5.75" stroke="currentColor" stroke-width="1.6" />
        <path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
      <input
        id="catalog-search"
        type="search"
        class="search-input"
        placeholder="Search plugins, MCP tools, or prompts (/)..."
        aria-label="Search plugins"
        autocomplete="off"
      />
    </div>
    <fieldset class="segmented-filter">
      <legend class="visually-hidden">Filter plugins by surface</legend>
      <input type="radio" id="filter-all" name="plugin-filter" value="all" checked />
      <label for="filter-all">All (${plugins.length})</label>
      <input type="radio" id="filter-ui" name="plugin-filter" value="ui" />
      <label for="filter-ui">UI panels (${uiCount})</label>
      <input type="radio" id="filter-mcp" name="plugin-filter" value="mcp" />
      <label for="filter-mcp">MCP tools (${mcpCount})</label>
    </fieldset>
    <p id="catalog-count" class="catalog-count" aria-live="polite">Showing ${plugins.length} of ${plugins.length} ${countNoun}</p>
  </div>
  <div id="catalog-grid" class="catalog-grid">
    ${cardsMarkup}
  </div>
  <div id="catalog-empty" class="empty-state" hidden>
    <p>No plugins match the current search or filter.</p>
    <button type="button" id="catalog-reset" class="primary-cta">Reset filters</button>
  </div>`;
}

function renderPluginSheets(plugins) {
  return plugins
    .map((p) => {
      const highlightsMarkup =
        p.highlights.length > 0
          ? `<ul class="plugin-highlights">${p.highlights
              .map((item) => `<li>${escapeHtml(item)}</li>`)
              .join('')}</ul>`
          : '';

      const promptsMarkup =
        p.suggestedPrompts.length > 0
          ? `<div class="sheet-prompts">
              <h4 class="sheet-subhead">Try asking Antigravity</h4>
              <ul class="prompt-list">
                ${p.suggestedPrompts
                  .map(
                    (prompt, idx) => `<li>${renderCopyBlock({
                      codeId: `prompt-${p.name}-${idx}`,
                      codeText: prompt,
                      ariaLabel: `Copy suggested prompt: ${prompt}`,
                      isPrompt: true,
                    })}</li>`
                  )
                  .join('\n')}
              </ul>
            </div>`
          : '';

      const attributionMarkup = p.attribution
        ? `<p class="plugin-credit-note">${escapeHtml(p.attribution.prefix)} <a href="${escapeHtml(p.attribution.repoUrl)}">${escapeHtml(p.attribution.repoLabel)}</a> ${escapeHtml(p.attribution.suffix)}${
            p.attribution.secondaryUrl && p.attribution.secondaryLabel
              ? ` <a href="${escapeHtml(p.attribution.secondaryUrl)}">${escapeHtml(p.attribution.secondaryLabel)}</a>${
                  p.attribution.secondarySuffix ? ` ${escapeHtml(p.attribution.secondarySuffix)}` : ''
                }`
              : ''
          }</p>`
        : '';

      const releaseDisclosure = p.releaseNotes
        ? `<details class="release-details">
            <summary class="release-summary">Release notes for v${escapeHtml(p.version)}</summary>
            <div class="release-notes-body">${escapeHtml(p.releaseNotes)}</div>
          </details>`
        : '';

      let mediaMarkup = '';
      if (p.screenshots.length > 1) {
        const panelsHtml = p.screenshots
          .map((shot, idx) => {
            const selected = idx === 0;
            return `<div
              class="gallery-panel"
              role="tabpanel"
              id="gal-panel-${escapeHtml(p.name)}-${idx}"
              aria-labelledby="gal-tab-${escapeHtml(p.name)}-${idx}"
              ${selected ? '' : 'hidden="until-found"'}
            >
              ${renderShotFigure({
                plugin: p,
                shot,
                gallery: p.screenshots,
                galleryIndex: idx,
                eager: false,
              })}
            </div>`;
          })
          .join('\n');

        const tabsHtml = p.screenshots
          .map((shot, idx) => {
            const selected = idx === 0;
            return `<button
              type="button"
              role="tab"
              class="gallery-tab-btn"
              id="gal-tab-${escapeHtml(p.name)}-${idx}"
              aria-selected="${selected ? 'true' : 'false'}"
              ${selected ? 'focusgroupstart' : ''}
            >${escapeHtml(shot.label)}</button>`;
          })
          .join('\n');

        mediaMarkup = `<div data-tabs>
          <div class="gallery-panels" data-tab-panels>${panelsHtml}</div>
          <div class="gallery-tabs" role="tablist" focusgroup="tablist nomemory" aria-label="${escapeHtml(p.displayName)} screenshots">
            ${tabsHtml}
          </div>
        </div>`;
      } else if (p.screenshots.length === 1) {
        mediaMarkup = renderShotFigure({
          plugin: p,
          shot: p.screenshots[0],
          gallery: p.screenshots,
          galleryIndex: 0,
          eager: false,
        });
      } else if (p.schematic) {
        mediaMarkup = renderSchematicPanel(p.schematic);
      }

      return `<dialog id="plugin-${escapeHtml(p.name)}" class="plugin-sheet" data-plugin-sheet="${escapeHtml(p.name)}" closedby="any" aria-labelledby="sheet-title-${escapeHtml(p.name)}">
        <div class="sheet-shell">
          <div class="sheet-head">
            <div class="sheet-head-id">
              <img src="${escapeHtml(p.logoHref)}" alt="" class="sheet-logo" width="36" height="36" loading="lazy" />
              <div>
                <h2 id="sheet-title-${escapeHtml(p.name)}" class="sheet-title">${escapeHtml(p.displayName)}</h2>
                <p class="sheet-meta">v${escapeHtml(p.version)} · ${escapeHtml(p.license)} · ${escapeHtml(p.surfacesLabel)}</p>
              </div>
            </div>
            <div class="sheet-controls">
              <button type="button" class="lightbox-btn" data-sheet-nav="prev" aria-label="Previous plugin">Prev</button>
              <button type="button" class="lightbox-btn" data-sheet-nav="next" aria-label="Next plugin">Next</button>
              <button type="button" class="lightbox-btn" data-sheet-close>Close</button>
            </div>
          </div>
          <div class="sheet-body">
            ${mediaMarkup ? `<div class="sheet-visual">${mediaMarkup}</div>` : ''}
            <div class="sheet-details">
              <h3 class="sheet-headline">${escapeHtml(p.headline)}</h3>
              <p class="plugin-desc">${escapeHtml(p.description)}</p>
              ${highlightsMarkup}
              ${promptsMarkup}
              <p class="plugin-setup-note">${escapeHtml(p.setupNote)}</p>
              ${attributionMarkup}
              ${renderCopyBlock({
                codeId: `sheet-cmd-${p.name}`,
                codeText: p.installCmd,
                ariaLabel: `Copy install command for ${p.displayName}`,
              })}
              <div class="plugin-actions">
                <a href="${escapeHtml(p.releaseUrl)}">Release ${escapeHtml(p.tag)}</a>
                <a href="${escapeHtml(p.downloadUrl)}">Download .zip</a>
                <a href="${escapeHtml(p.homepage)}">Source and docs</a>
              </div>
              ${releaseDisclosure}
            </div>
          </div>
        </div>
      </dialog>`;
    })
    .join('\n');
}

function renderInstallTabs(plugins, repo) {
  const sample = plugins[0] || {
    name: 'session-lens',
    displayName: 'Session Lens',
    version: '3.0.0',
    tag: 'session-lens-v3.0.0',
    setupNote: 'Works out of the box with no API variable setup in Antigravity.',
  };

  const releaseTagSnippet = `agy plugin install https://github.com/${repo}/tree/${sample.tag}/plugins/${sample.name}`;
  const archiveSnippet = [
    `curl -fsSLO https://github.com/${repo}/releases/download/${sample.tag}/${sample.name}-${sample.version}.zip`,
    `curl -fsSLO https://github.com/${repo}/releases/download/${sample.tag}/${sample.name}-${sample.version}.zip.sha256`,
    `shasum -a 256 -c ${sample.name}-${sample.version}.zip.sha256 && unzip -q ${sample.name}-${sample.version}.zip -d /tmp/${sample.name} && agy plugin install /tmp/${sample.name}`,
  ].join('\n');
  const devSnippet = [
    `git clone https://github.com/${repo}.git`,
    `ln -s "$(pwd)/spider-antigravity-mods/plugins/${sample.name}" ~/.gemini/config/plugins/${sample.name}`,
  ].join('\n');

  const selectorBar =
    plugins.length > 0
      ? `<div class="install-bar">
          <label for="install-plugin-select" class="install-select-label">Target plugin</label>
          <select id="install-plugin-select" class="install-select">
            ${plugins
              .map(
                (p, idx) =>
                  `<option value="${escapeHtml(p.name)}"${idx === 0 ? ' selected' : ''}>${escapeHtml(p.displayName)} (v${escapeHtml(p.version)})</option>`
              )
              .join('\n')}
          </select>
        </div>`
      : '';

  const installData = {
    repo,
    plugins: plugins.map((p) => ({
      name: p.name,
      displayName: p.displayName,
      version: p.version,
      tag: p.tag,
      setupNote: p.setupNote,
    })),
  };

  return `<div class="install-surface" data-tabs>
    ${selectorBar}
    <div class="tablist-bar">
      <div class="tablist-scroll" role="tablist" focusgroup="tablist nomemory" aria-label="Installation methods">
        <button type="button" role="tab" class="tab-btn" id="inst-tab-tag" aria-selected="true" focusgroupstart>Release tag</button>
        <button type="button" role="tab" class="tab-btn" id="inst-tab-zip" aria-selected="false">Verified .zip archive</button>
        <button type="button" role="tab" class="tab-btn" id="inst-tab-dev" aria-selected="false">Local development</button>
      </div>
    </div>
    <div class="tab-panels" data-tab-panels>
      <div class="tab-panel" role="tabpanel" id="inst-panel-tag" aria-labelledby="inst-tab-tag">
        <div class="install-panel-inner">
          <p>Install directly at an immutable release tag with the Antigravity CLI. Re-running updates an existing installation in place.</p>
          ${renderCopyBlock({
            codeId: 'install-code-tag',
            codeText: releaseTagSnippet,
            ariaLabel: 'Copy release tag install command',
          })}
          <p id="install-setup-note" class="install-setup-note">${escapeHtml(sample.setupNote)}</p>
        </div>
      </div>
      <div class="tab-panel" role="tabpanel" id="inst-panel-zip" aria-labelledby="inst-tab-zip" hidden="until-found">
        <div class="install-panel-inner">
          <p>Download the lean runtime archive, verify its SHA-256 digest, unpack to a directory, and install with agy.</p>
          ${renderCopyBlock({
            codeId: 'install-code-zip',
            codeText: archiveSnippet,
            ariaLabel: 'Copy verified archive install commands',
            isPre: true,
          })}
        </div>
      </div>
      <div class="tab-panel" role="tabpanel" id="inst-panel-dev" aria-labelledby="inst-tab-dev" hidden="until-found">
        <div class="install-panel-inner">
          <p>Clone the repository and symlink any plugin directory into your local Antigravity plugins folder for live iteration. Requires Node.js 22.18+.</p>
          ${renderCopyBlock({
            codeId: 'install-code-dev',
            codeText: devSnippet,
            ariaLabel: 'Copy local development setup commands',
            isPre: true,
          })}
        </div>
      </div>
    </div>
    <script type="application/json" id="catalog-install-data">${escapeJsonForScript(installData)}</script>
  </div>`;
}

function renderCatalogTable(plugins) {
  const rows = plugins
    .map(
      (p) => `<tr>
        <td><button type="button" class="table-plugin-btn" data-open-plugin="${escapeHtml(p.name)}">${escapeHtml(p.name)}</button></td>
        <td>${p.kind === 'ui' ? 'UI panel' : 'MCP tools'}</td>
        <td><code>${escapeHtml(p.version)}</code></td>
        <td class="sha-cell"><code>${escapeHtml(p.sha256)}</code></td>
        <td><a href="${escapeHtml(p.releaseUrl)}">${escapeHtml(p.tag)}</a> · <a href="${escapeHtml(p.downloadUrl)}">.zip</a></td>
      </tr>`
    )
    .join('\n');

  return `<div class="table-scroll">
    <table class="catalog-table">
      <caption>Published plugin releases, SHA-256 digests, and archive links</caption>
      <thead>
        <tr>
          <th scope="col">Plugin</th>
          <th scope="col">Surface</th>
          <th scope="col">Version</th>
          <th scope="col">SHA-256</th>
          <th scope="col">Release</th>
        </tr>
      </thead>
      <tbody>
        ${rows || '<tr><td colspan="5">No plugin releases published yet.</td></tr>'}
      </tbody>
    </table>
  </div>`;
}

function renderLicenseSummary(plugins) {
  const nonMit = plugins.filter((p) => p.license && p.license !== 'MIT');
  if (nonMit.length === 0) {
    return 'MIT licensed.';
  }
  const exceptions = nonMit.map((p) => `${p.name} (${p.license})`).join(', ');
  return `MIT licensed, except ${exceptions}.`;
}

function renderHtmlDocument({ marketplace, updates, plugins, repo }) {
  const repoName = marketplace.name || 'spider-antigravity-mods';
  const ownerName = marketplace.owner?.name || repo.split('/')[0];
  const ownerUrl = marketplace.owner?.url || `https://github.com/${ownerName}`;
  const repoUrl = `https://github.com/${repo}`;
  const updatedAt = sanitizeCopyText(updates.updatedAt || '');
  const licenseSummary = renderLicenseSummary(plugins);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <script>try{const v=localStorage.getItem('color-scheme');if(v==='light'||v==='dark')document.querySelector('meta[name="color-scheme"]').content=v;}catch{}</script>
  <title>Antigravity Plugin Catalog | ${escapeHtml(repoName)}</title>
  <meta name="description" content="Zero-dependency MCP servers and native UI panels for Google Antigravity by ${escapeHtml(ownerName)}, built for Node.js 22.18+ with SHA-256 verified release archives." />
  <meta property="og:title" content="Antigravity Plugin Catalog | ${escapeHtml(repoName)}" />
  <meta property="og:description" content="Zero-dependency MCP servers and native UI panels for Google Antigravity." />
  <meta property="og:type" content="website" />
  <link rel="icon" href="./favicon.svg" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap" />
  <link rel="stylesheet" href="./styles.css" />
  <script type="module" src="./app.js"></script>
</head>
<body>
  <a href="#main-content" class="skip-link visually-hidden">Skip to content</a>

  <header class="site-header">
    <div class="container header-inner">
      <a class="brand" href="#">
        <img src="./favicon.svg" alt="" class="brand-mark" width="26" height="26" />
        <span>${escapeHtml(repoName)}</span>
      </a>
      <div class="header-nav">
        <nav aria-label="Primary">
          <ul class="nav-links">
            <li class="nav-hide-xs"><a href="#plugins">Catalog</a></li>
            <li class="nav-hide-mobile"><a href="#install">Install</a></li>
            <li class="nav-hide-mobile"><a href="#catalog">Feeds</a></li>
            <li><a href="${escapeHtml(repoUrl)}">GitHub</a></li>
          </ul>
        </nav>
        <button id="theme-toggle" type="button" class="theme-toggle" aria-label="Toggle color theme">
          <svg class="theme-icon-light" aria-hidden="true" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="4.2" stroke="currentColor" stroke-width="1.8" />
            <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
          <svg class="theme-icon-dark" aria-hidden="true" viewBox="0 0 24 24" fill="none">
            <path d="M20.2 14.8A8.5 8.5 0 0 1 9.2 3.8a8.5 8.5 0 1 0 11 11Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </div>
  </header>

  <main id="main-content">
    <section class="masthead" aria-labelledby="hero-title">
      <div class="container masthead-inner">
        <h1 id="hero-title" class="masthead-title">Native plugins for Google Antigravity</h1>
        <p class="masthead-lead">Zero-dependency MCP servers and native UI panels built for Node.js 22.18+, verified with SHA-256 release archives.</p>
      </div>
    </section>

    <section id="plugins" class="catalog-section container" aria-labelledby="plugins-heading">
      <div class="section-header">
        <h2 id="plugins-heading" class="section-title">Plugin catalog</h2>
      </div>
      ${renderCatalogSection(plugins)}
    </section>

    <section id="install" class="section container" aria-labelledby="install-heading">
      <div class="section-header">
        <h2 id="install-heading" class="section-title">Install and verify</h2>
        <p class="section-subtitle">Select any plugin to generate its immutable release command, SHA-256 archive script, or local development symlink.</p>
      </div>
      ${renderInstallTabs(plugins, repo)}
    </section>

    <section id="catalog" class="section container" aria-labelledby="catalog-heading">
      <div class="section-header">
        <h2 id="catalog-heading" class="section-title">Catalog feeds and checksums</h2>
        <p class="section-subtitle">Static JSON endpoints consumed by the Antigravity CLI and update checks.</p>
      </div>
      <div class="feed-links">
        <a href="./marketplace.json">marketplace.json</a>
        <a href="./updates.json">updates.json</a>
        ${updatedAt ? `<span>Updated: <code>${escapeHtml(updatedAt)}</code></span>` : ''}
      </div>
      ${renderCatalogTable(plugins)}
    </section>
  </main>

  <footer class="site-footer">
    <div class="container footer-inner">
      <span>Built by <a href="${escapeHtml(ownerUrl)}">${escapeHtml(ownerName)}</a> for <a href="https://antigravity.google">Google Antigravity</a>. Requires Node.js 22.18+. ${escapeHtml(licenseSummary)}</span>
      <div class="footer-links">
        <a href="${escapeHtml(repoUrl)}">Repository</a>
        <a href="./marketplace.json">marketplace.json</a>
        <a href="./updates.json">updates.json</a>
      </div>
    </div>
  </footer>

  ${renderPluginSheets(plugins)}

  <dialog id="screenshot-dialog" class="lightbox" closedby="any" aria-labelledby="lightbox-title">
    <div class="lightbox-shell">
      <div class="lightbox-head">
        <h2 id="lightbox-title" class="lightbox-title">Plugin preview</h2>
        <div class="lightbox-controls">
          <span id="lightbox-counter" class="lightbox-counter" hidden></span>
          <button id="lightbox-prev" type="button" class="lightbox-btn" aria-label="Previous screenshot" hidden>Prev</button>
          <button id="lightbox-next" type="button" class="lightbox-btn" aria-label="Next screenshot" hidden>Next</button>
          <button id="lightbox-close" type="button" class="lightbox-btn">Close</button>
        </div>
      </div>
      <div class="lightbox-stage">
        <img id="lightbox-img" src="" alt="" />
      </div>
      <div class="lightbox-foot">
        <p id="lightbox-caption"></p>
      </div>
    </div>
  </dialog>
</body>
</html>
`;
}

/**
 * Generates `index.html` and copies site static assets, plugin logos, and
 * plugin screenshots into `outDir`.
 */
export function buildSite({
  outDir,
  repo = DEFAULT_REPO,
  pluginsDir = DEFAULT_PLUGINS_DIR,
  siteDir = DEFAULT_SITE_DIR,
  local = false,
  updatedAt = new Date().toISOString(),
} = {}) {
  if (!outDir) {
    throw new Error('Missing required --out-dir');
  }
  if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`Invalid repository slug (expected owner/repo): ${JSON.stringify(repo)}`);
  }

  const resolvedOutDir = resolve(outDir);
  const resolvedPluginsDir = resolve(pluginsDir);
  const resolvedSiteDir = resolve(siteDir);
  mkdirSync(resolvedOutDir, { recursive: true });

  let marketplace;
  let updates;

  if (local) {
    const synthetic = buildLocalCatalogData(resolvedPluginsDir, repo, updatedAt);
    marketplace = synthetic.marketplace;
    updates = synthetic.updates;

    const marketplaceOut = join(resolvedOutDir, 'marketplace.json');
    const updatesOut = join(resolvedOutDir, 'updates.json');
    if (!existsSync(marketplaceOut)) {
      writeFileSync(marketplaceOut, `${JSON.stringify(marketplace, null, 2)}\n`, 'utf8');
    }
    if (!existsSync(updatesOut)) {
      writeFileSync(updatesOut, `${JSON.stringify(updates, null, 2)}\n`, 'utf8');
    }
  } else {
    const marketplacePath = join(resolvedOutDir, 'marketplace.json');
    const updatesPath = join(resolvedOutDir, 'updates.json');
    if (!existsSync(marketplacePath)) {
      throw new Error(`Missing marketplace.json in ${resolvedOutDir} (or pass --local)`);
    }
    if (!existsSync(updatesPath)) {
      throw new Error(`Missing updates.json in ${resolvedOutDir} (or pass --local)`);
    }
    marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8'));
    updates = JSON.parse(readFileSync(updatesPath, 'utf8'));
  }

  for (const assetName of ['styles.css', 'app.js', 'favicon.svg']) {
    const src = join(resolvedSiteDir, assetName);
    if (!existsSync(src)) {
      throw new Error(`Missing site asset: ${src}`);
    }
    copyFileSync(src, join(resolvedOutDir, assetName));
  }

  const sortedCatalog = sortPluginsForShowcase(marketplace.plugins || []);
  const enrichedPlugins = sortedCatalog.map((catalogEntry) =>
    enrichPlugin({
      catalogEntry,
      updateInfo: updates.plugins?.[catalogEntry.name],
      repo,
      pluginsDir: resolvedPluginsDir,
      outDir: resolvedOutDir,
    })
  );

  const html = renderHtmlDocument({
    marketplace,
    updates,
    plugins: enrichedPlugins,
    repo,
  });

  const indexPath = join(resolvedOutDir, 'index.html');
  writeFileSync(indexPath, html, 'utf8');

  return {
    indexPath,
    pluginsCount: enrichedPlugins.length,
    plugins: enrichedPlugins,
  };
}

function parseArgs(argv) {
  let outDir;
  let repo = DEFAULT_REPO;
  let pluginsDir = DEFAULT_PLUGINS_DIR;
  let siteDir = DEFAULT_SITE_DIR;
  let local = false;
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
    } else if (arg === '--local') {
      local = true;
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
    } else if (arg === '--site-dir') {
      siteDir = takeValue('--site-dir', i);
      i += 1;
    } else if (arg.startsWith('--site-dir=')) {
      siteDir = arg.slice('--site-dir='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { help, outDir, repo, pluginsDir, siteDir, local };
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
        'Usage: node scripts/build-site.mjs --out-dir <dir> [--repo <owner/repo>] [--plugins-dir <dir>] [--site-dir <dir>] [--local]'
      );
      process.exit(0);
    }
    const result = buildSite(opts);
    console.log(`Built landing page (${result.pluginsCount} plugins) -> ${result.indexPath}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
