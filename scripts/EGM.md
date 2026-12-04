# Release, Catalog, and Site Tooling (`scripts`)

## Overview

These Node ESM scripts check version consistency and the `EGM.md` contracts, package each plugin into a release zip,
run the steps of the release workflow, build the marketplace catalog JSON, and render the static catalog site. They use only Node built-ins, plus the `zip` CLI (`package-plugin.mjs`) and the `gh` CLI
(`release-workflow.mjs collect-releases`). Every script except `release-utils.mjs` (library only) can run as a CLI or
be imported. The CLI runs only when `realpath(process.argv[1])` equals the module's own file, so
importing a script has no side effects.

Callers:

- Root `package.json`:
  - `check:versions` runs `node scripts/check-versions.mjs`.
  - `check:egm` runs `node scripts/check-egm.mjs`.
  - `build:site` runs `node scripts/build-site.mjs --local --out-dir _site`.
  - `test:scripts` runs `node --test 'scripts/tests/*.test.mjs'`.
- `.github/workflows/egm.yml` runs `node scripts/check-egm.mjs` on every pull request and on pushes to `main`.
- `.github/workflows/ci.yml`:
  - Runs `pnpm check`.
  - Runs `package-plugin.mjs <plugin> --out-dir /tmp/ci-packages --json` for each plugin.
  - Runs `build-catalog.mjs --artifacts-dir ...`, then `build-site.mjs --out-dir ... --plugins-dir plugins`. Neither
    step passes `--repo`, so both rely on the hardcoded `DEFAULT_REPO` slug.
- `.github/workflows/release.yml`:
  - Triggers: any tag matching `*-v[0-9]*`, and `workflow_dispatch` with `plugin` and `rebuild_pages_only` inputs.
  - The `release` job runs `release-workflow.mjs resolve-target`, `pnpm check:versions`,
    `package-plugin.mjs "$PLUGIN" --out-dir dist --tag "$TAG" --repo "$REPO" --json`,
    `release-workflow.mjs package-outputs`, and `release-workflow.mjs release-notes` for the GitHub Release body.
  - A separate `build-pages` job runs
    `release-workflow.mjs collect-releases --out <releases.json> --hash-dir <dir>`, then
    `build-catalog.mjs --input <releases.json> --out-dir _site --repo "$REPO" --plugins-dir plugins`, then
    `build-site.mjs --out-dir _site --repo "$REPO" --plugins-dir plugins`. It also runs when the `release` job is
    skipped (`rebuild_pages_only`). Its last script step, `release-workflow.mjs catalog-hash --file _site/marketplace.json`,
    becomes the job output `catalog_sha256`.
  - The `deploy-pages` job deploys the artifact, then runs
    `release-workflow.mjs verify-pages --site-url <page_url> --sha256 <catalog_sha256>`, so the job fails when the
    site does not serve the catalog that was built.
  - The workflow has no inline Node code; its only shell logic is the `gh release` create-or-update branch. The
    GitHub Release body keeps raw Markdown and is not truncated. The `updates.json` `releaseNotes` are the same
    CHANGELOG section as plain text when that section exists, because both split the CHANGELOG with
    `splitChangelogSections`. When it does not, the Release body is ``Release `<tag>`.`` while `extractReleaseNotes`
    falls back to the top section.

`build-site.mjs` imports `extractReleaseNotes` from `build-catalog.mjs`. `build-catalog.mjs` and `release-workflow.mjs`
import their shared helpers from `release-utils.mjs`, which imports `SEMVER_REGEX` from `check-versions.mjs`. `build-site.mjs` also consumes the static assets in
[`../site/EGM.md`](../site/EGM.md).

## Interface

### Exports

- **`check-versions.mjs`**:
  - `checkVersions({ rootDir })` returns `{ ok, rootDir, plugins: [{ name, version }], errors: string[] }`. It never
    throws on a failed check [check-versions.mjs:checkVersions].
  - `extractTopChangelogVersion(content)` returns `string | null` [check-versions.mjs:extractTopChangelogVersion].
  - `parseReadmePluginVersions(content)` returns `Map<name, { rawVersionCell, version }>`
    [check-versions.mjs:parseReadmePluginVersions].
  - `findHardcodedVersionLiterals(source)` returns `[{ label, identifier, version, line }]`
    [check-versions.mjs:findHardcodedVersionLiterals].
  - `SEMVER_REGEX` [check-versions.mjs:SEMVER_REGEX].
- **`package-plugin.mjs`**:
  - `packagePlugin({ pluginName, rootDir, outDir, tag, repo })` returns
    `{ name, version, tag, zipPath, sha256Path, sha256, bytes }` [package-plugin.mjs:packagePlugin]. `outDir` defaults
    to `dist/` in the repository that contains the script, not under a custom `rootDir`/`--root`
    [package-plugin.mjs:DEFAULT_ROOT].
  - `package-plugin.mjs`, `build-catalog.mjs` and `build-site.mjs` default `repo` to their hardcoded `DEFAULT_REPO`
    slug [package-plugin.mjs:DEFAULT_REPO] [build-catalog.mjs:DEFAULT_REPO] [build-site.mjs:DEFAULT_REPO].
  - `shouldExcludePluginPath(relPosixPath, pluginName, { isReactUi })` returns a boolean
    [package-plugin.mjs:shouldExcludePluginPath].
  - `rewriteReadmeScreenshotLinks(readme, { repo, tag, pluginName })` returns the rewritten README text
    [package-plugin.mjs:rewriteReadmeScreenshotLinks].
- **`build-catalog.mjs`**:
  - `buildCatalog({ inputPath, artifactsDir, outDir, repo, pluginsDir, updatedAt })` returns
    `{ marketplacePath, updatesPath, marketplace, updates }` [build-catalog.mjs:buildCatalog].
  - `extractReleaseNotes(changelog, version?)` returns plain text [build-catalog.mjs:extractReleaseNotes].
- **`release-utils.mjs`** (library only, no CLI):
  - `RELEASE_TAG_REGEX`, `PLUGIN_NAME_REGEX`, `SHA256_HEX_REGEX` [release-utils.mjs:RELEASE_TAG_REGEX]
    [release-utils.mjs:PLUGIN_NAME_REGEX] [release-utils.mjs:SHA256_HEX_REGEX].
  - `parseReleaseTag(tag)` returns `{ plugin, version }` or `null` [release-utils.mjs:parseReleaseTag].
  - `isReleaseVersion(version)` tests `SEMVER_REGEX` [release-utils.mjs:isReleaseVersion].
  - `compareSemver(a, b)` returns a negative, zero or positive number [release-utils.mjs:compareSemver].
  - `parseSha256File(text)` returns the lower-cased digest or `null` [release-utils.mjs:parseSha256File].
  - `splitChangelogSections(changelog)` returns `[{ version, lines }]` [release-utils.mjs:splitChangelogSections].
  - `extractChangelogSection(changelog, version)` returns the raw Markdown of exactly that version, or `''`
    [release-utils.mjs:extractChangelogSection].
- **`release-workflow.mjs`** (CLI commands `resolve-target`, `package-outputs`, `release-notes`,
  `collect-releases`, `catalog-hash`, `verify-pages`) [release-workflow.mjs:runCli]:
  - `resolveReleaseTarget({ eventName, refName, inputPlugin, rootDir })` returns
    `{ plugin, version, tag, hasBuildUi }` [release-workflow.mjs:resolveReleaseTarget].
  - `buildReleaseNotes({ changelogContent, plugin, version, tag, sha256 })` returns the Release body
    [release-workflow.mjs:buildReleaseNotes].
  - `releaseCandidates(pluginName, releases)` returns `[{ tag, version }]`, newest first
    [release-workflow.mjs:releaseCandidates].
  - `collectLatestReleases({ pluginNames, hashDir, gh, log })` returns the `--input` entries for
    `build-catalog.mjs` [release-workflow.mjs:collectLatestReleases].
  - `verifyPublishedCatalog({ siteUrl, sha256, attempts, intervalMs, fetchImpl, sleep, log })` resolves to
    `{ attempt }` or rejects [release-workflow.mjs:verifyPublishedCatalog].
- **`check-egm.mjs`**:
  - `checkEgmContracts({ rootDir })` returns `{ ok, files, citations, errors: string[] }`
    [check-egm.mjs:checkEgmContracts].
  - `checkContractFile(filePath, { rootDir })` returns `{ citations, errors }` [check-egm.mjs:checkContractFile].
  - `findContractFiles(rootDir)` returns the sorted `EGM.md` paths [check-egm.mjs:findContractFiles].
  - `citationSymbolParts(symbol)` splits a citation symbol on `.`, `#` and `/` [check-egm.mjs:citationSymbolParts].
  - `CONTRACT_FILENAME` [check-egm.mjs:CONTRACT_FILENAME].
- **`build-site.mjs`**:
  - `buildSite({ outDir, repo, pluginsDir, siteDir, local, updatedAt })` returns
    `{ indexPath, pluginsCount, plugins }` [build-site.mjs:buildSite].
  - `readPngDimensions(path)` returns `{ width, height }` or `null` [build-site.mjs:readPngDimensions].
  - `extractScreenshotsFromReadme(readme)` returns `[{ file, alt, caption }]`
    [build-site.mjs:extractScreenshotsFromReadme].

### CLI flags

Flags that take a value accept both `--flag value` and `--flag=value`.

- **`check-versions.mjs`**: `--help`/`-h` and `--root <dir>` [check-versions.mjs:parseArgs].
- **`check-egm.mjs`**: `--help`/`-h` and `--root <dir>` (or `--root=<dir>`) [check-egm.mjs:parseArgs].
- **`release-workflow.mjs`**: a command plus its own options and the common `--root <dir>`. No command, `--help` or
  `-h` prints the usage [release-workflow.mjs:runCli] [release-workflow.mjs:COMMAND_OPTIONS]:
  - `resolve-target`: no options; reads `EVENT_NAME`, `REF_NAME` and `INPUT_PLUGIN` from the environment.
  - `package-outputs`: `--meta <json>`.
  - `release-notes`: `--plugin`, `--version`, `--tag`, `--sha256` and `--out`.
  - `collect-releases`: `--out` and `--hash-dir`.
  - `catalog-hash`: `--file`.
  - `verify-pages`: `--site-url` and `--sha256` (64 hex characters, else it fails before any request).
- **`package-plugin.mjs`**: the positional `<plugin-name>` plus `--help`/`-h`, `--json`, `--out-dir`, `--tag`, `--repo`
  and `--root` [package-plugin.mjs:parseArgs].
- **`build-catalog.mjs`**: `--help`/`-h`, `--input`, `--artifacts-dir`, `--out-dir`, `--repo` and `--plugins-dir`
  [build-catalog.mjs:parseArgs].
- **`build-site.mjs`**: `--help`/`-h`, `--out-dir`, `--repo`, `--plugins-dir`, `--site-dir` and `--local`. It has no
  `--updated-at` flag [build-site.mjs:parseArgs].

Arguments are rejected in these cases:

- `check-versions.mjs` throws `Unknown argument` for an unrecognized argument [check-versions.mjs:parseArgs].
- `build-catalog.mjs` and `build-site.mjs` throw `Unknown argument` for an unrecognized argument
  [build-catalog.mjs:parseArgs] [build-site.mjs:parseArgs].
- `package-plugin.mjs` throws `Unknown option` for an unrecognized option and `Unexpected positional argument` for a
  second positional argument [package-plugin.mjs:parseArgs].
- `check-egm.mjs` throws `Unknown argument` for an unrecognized argument and `--root requires a directory` when the
  value is missing [check-egm.mjs:parseArgs].
- `release-workflow.mjs` throws `Unknown command` for an unknown command, `Unknown option --<name> for <command>` for
  an option the command does not take, `Unknown argument` for a non-option argument, `Missing value for <flag>`, and
  `Missing required option --<name>` [release-workflow.mjs:runCli] [release-workflow.mjs:parseOptions]
  [release-workflow.mjs:requireOption].

### Output files

- `package-plugin.mjs` writes `<out>/<name>-<version>.zip` and `<out>/<name>-<version>.zip.sha256`
  [package-plugin.mjs:packagePlugin].
- `build-catalog.mjs` writes `<out>/marketplace.json` and `<out>/updates.json` [build-catalog.mjs:buildCatalog].
- `build-site.mjs` writes these files [build-site.mjs:buildSite] [build-site.mjs:enrichPlugin]:
  - `<out>/index.html`
  - `<out>/styles.css`, `<out>/app.js`, `<out>/favicon.svg`
  - `<out>/assets/logos/<name>.svg`
  - `<out>/assets/screenshots/<name>/<file>`

### Exit codes

Every CLI exits 0 on success and on `--help`, and exits 1 on any thrown error. `check-versions.mjs` also exits 1 when
`ok` is false, and `check-egm.mjs` exits 1 when any contract has an error [check-versions.mjs:isMainModule]
[check-egm.mjs:isMainModule] [release-workflow.mjs:isMainModule] [package-plugin.mjs:isMainModule] [build-catalog.mjs:isMainModule]
[build-site.mjs:isMainModule].

## Invariants

### Version consistency (`check-versions.mjs`)

- Each `plugins/<dir>/plugin.json` must parse to an object with `name === <dir>` and a `version` that matches
  `SEMVER_REGEX` (`/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/`) [check-versions.mjs:checkVersions].
- The top `## X.Y.Z` or `## [X.Y.Z]` heading of `CHANGELOG.md` must equal that version. Headings inside code fences are
  ignored [check-versions.mjs:extractTopChangelogVersion].
- The root `README.md` table row for each plugin must contain exactly `` `<version>` ``, and every row must name an
  existing `plugins/<name>` directory [check-versions.mjs:parseReadmePluginVersions]
  [check-versions.mjs:checkVersions].
- Hardcoded version literals must equal `plugin.json`. The check covers `SERVER_VERSION`, `MCP_APP_VERSION` and
  `APP_VERSION` constants, `appInfo`/`clientInfo`/`serverInfo` objects, and `new App({ version })`. It scans only
  these plugin-relative files, if they exist: `server/mcp.ts`, `mcp/server.mjs`, `ui/src/components/App.tsx`,
  `mcp/ui-bridge-entry.mjs`, `ui/health-card/main.js`, `server/session-manager.ts`
  [check-versions.mjs:SOURCE_FILES_TO_SCAN] [check-versions.mjs:findHardcodedVersionLiterals].
- `package.json` versions are never checked [check-versions.mjs:checkVersions].

### Packaging (`package-plugin.mjs`)

- `pluginName` must match `/^[a-z0-9][a-z0-9-]*$/`, and `repo` must be an `owner/repo` slug. `plugin.json` must exist
  with a matching `name` and a SemVer `version`. The tag defaults to `<name>-v<version>`
  [package-plugin.mjs:packagePlugin].
- **Excluded from release zips** [package-plugin.mjs:shouldExcludePluginPath]:
  - Any path segment in `COMMON_EXCLUDED_DIRS` (`tests`, `node_modules`, `.git`, `.data`).
  - Any file name in `COMMON_EXCLUDED_FILES` (`package.json`, `tsconfig.json`, `.DS_Store`, `EGM.md`), so every
    `EGM.md` contract stays in the repository only.
  - `assets/screenshots/**`, `*.test.*` and `*.tsbuildinfo`.
  - For `claude-agent`, `gitlab`, or any plugin with `ui/vite.config.ts`: `ui/src/**` plus `REACT_UI_EXCLUDED_PATHS`
    (`ui/app.html`, `ui/tsconfig.json`, `ui/vite.config.ts`).
  - For `usage-monitor`: `ui/**` plus `USAGE_MONITOR_EXCLUDED_PATHS` (`scripts/check-syntax.mjs`,
    `mcp/build-mcp-app.mjs`, `mcp/dashboard-entry.mjs`, `mcp/health-card-entry.mjs`, `mcp/ui-bridge-entry.mjs`).
  - Every other file is shipped. That includes Markdown files such as `README.md` and `CHANGELOG.md`.
- Packaging refuses a symlink inside a non-excluded plugin path [package-plugin.mjs:collectRuntimeFiles].
- Zips are reproducible: staged files get the mtime `DETERMINISTIC_MTIME` (`2026-01-01T00:00:00.000Z`) and a sorted
  file list, and `zip -X` runs with `TZ=UTC` [package-plugin.mjs:DETERMINISTIC_MTIME]
  [package-plugin.mjs:packagePlugin].
- In the packaged root `README.md` only, the links `./assets/screenshots/<x>` and `assets/screenshots/<x>` are
  rewritten to raw GitHub content URLs pinned to `<tag>/plugins/<name>/` [package-plugin.mjs:rewriteReadmeScreenshotLinks].
- The `.sha256` file has the `sha256sum` format: `<hex>  <zip basename>` [package-plugin.mjs:packagePlugin].

### Catalog (`build-catalog.mjs`)

- Pass exactly one of `--input` or `--artifacts-dir`. `--out-dir` is required, and `repo` must be an `owner/repo` slug
  [build-catalog.mjs:buildCatalog].
- **`--artifacts-dir` mode.** Artifact names must match `ZIP_ARTIFACT_REGEX` (`<name>-<semver>.zip`), and each zip
  needs a sibling `.sha256` file. That file is read with `parseSha256File`, which lower-cases the hash
  [release-utils.mjs:parseSha256File]. The tag is generated as `<name>-v<version>`, and the URLs as
  `https://github.com/<repo>/releases/download/<tag>/<zip>` and `https://github.com/<repo>/releases/tag/<tag>`
  [build-catalog.mjs:ZIP_ARTIFACT_REGEX] [build-catalog.mjs:loadArtifactsEntries].
- **`--input` mode.** The file must be a JSON array of objects, each with non-empty string `name`, `version`, `tag`,
  `downloadUrl`, `releaseUrl` and `sha256`. Only `sha256` is validated, against `SHA256_HEX_REGEX`; `name` and
  `version` are not checked [build-catalog.mjs:loadReleaseJsonEntries] [release-utils.mjs:SHA256_HEX_REGEX].
- Only `--artifacts-dir` mode keeps just the highest version per plugin name (by `compareSemver`). `--input` entries are
  not de-duplicated: a repeated name produces two `marketplace.json` entries, and the last one wins in `updates.json`.
  Entries are sorted by name in code-unit order [release-utils.mjs:compareSemver] [build-catalog.mjs:buildCatalog].
- Every entry needs a non-empty `description` in `plugins/<name>/plugin.json` [build-catalog.mjs:buildCatalog].
- Release notes come from the matching `CHANGELOG.md` section, converted to plain text and cut at
  `MAX_RELEASE_NOTES_CHARS = 1000` with an ellipsis [build-catalog.mjs:extractReleaseNotes]
  [build-catalog.mjs:truncateSafeText].
- When no `##` heading matches the version, `extractReleaseNotes` silently uses the top section. A missing
  `CHANGELOG.md` gives `''` [build-catalog.mjs:extractReleaseNotes] [build-catalog.mjs:buildCatalog].
- `updates.json` has the shape `{ schemaVersion: 1, updatedAt, repository, plugins: { <name>: { version, tag,
  releaseUrl, downloadUrl, sha256, releaseNotes } } }`. `marketplace.json` has the shape `{ name, owner, plugins:
  [{ name, version, description, source: { url, sha256 } }] }` [build-catalog.mjs:buildCatalog].

### Release workflow (`release-workflow.mjs`)

- A tag push releases only a tag that matches `RELEASE_TAG_REGEX` for an existing `plugins/<plugin>/plugin.json`
  whose `version` equals the tag version. A dispatch needs a `plugin` input matching `PLUGIN_NAME_REGEX` and
  releases the manifest version [release-workflow.mjs:resolveReleaseTarget].
- The Release body is the CHANGELOG section of exactly the released version, never another version's notes;
  without one it is ``Release `<tag>`.``. The SHA-256 line is always appended [release-workflow.mjs:buildReleaseNotes]
  [release-utils.mjs:extractChangelogSection].
- `collect-releases` considers only the 200 most recent releases (`gh release list --limit 200`), skips drafts and
  prereleases, and keeps the newest release per plugin that has both
  `<name>-<version>.zip` and its `.sha256`, and throws when that `.sha256` holds no digest
  [release-workflow.mjs:collectLatestReleases] [release-workflow.mjs:releaseCandidates].
- `verify-pages` compares the SHA-256 of `<site-url>/marketplace.json` with `--sha256`, ignoring case. It tries up to
  12 times, 15 s apart, and each request carries a new `?verify=` query string so a CDN copy cannot answer. An HTTP
  error, a network error or another digest counts as a failed try; after the last one it rejects and names the last
  answer [release-workflow.mjs:verifyPublishedCatalog].
- `runCli` returns a promise only for `verify-pages`; every other command finishes before it returns
  [release-workflow.mjs:runCli].
- A CHANGELOG heading inside a fenced code block never starts a section [release-utils.mjs:splitChangelogSections].

### Contract check (`check-egm.mjs`)

- Every `EGM.md` outside hidden, symlinked, `node_modules`, `dist` and `_site` folders is checked
  [check-egm.mjs:findContractFiles]. Its first heading must be a single `# ` title, every ```` ``` ```` or `~~~`
  fence must close, and every relative link outside code spans must resolve from the contract's folder. External
  and `#anchor` links are skipped [check-egm.mjs:checkContractFile].
- A `[file:symbol]` citation must name a file that exists relative to the contract's folder or the repository root.
  Each symbol part, split on `.`, `#` and `/`, only has to appear as a substring of that file. Paths containing `*`
  are skipped, and fenced blocks are ignored [check-egm.mjs:citationSymbolParts] [check-egm.mjs:checkContractFile].

### Site (`build-site.mjs`)

- **Catalog input.** Without `--local`, `marketplace.json` and `updates.json` must already exist in `--out-dir` (run
  `build-catalog.mjs` first). With `--local`, synthetic data is built from `plugins/*/plugin.json` with
  `sha256: 'local-preview'` [build-site.mjs:buildSite] [build-site.mjs:buildLocalCatalogData].
- **Site assets.** `styles.css`, `app.js` and `favicon.svg` must exist in `--site-dir` (default `<root>/site`), or the
  build throws `Missing site asset`. No other `site/` file is copied [build-site.mjs:buildSite].
- **Plugin order.** The page orders plugins by `SHOWCASE_ORDER` (`usage-monitor`, `gitlab`, `claude-agent`,
  `sonarqube`, `tailscale`), then by name. `CURATED_EDITORIAL` overrides copy for those five plugins
  [build-site.mjs:sortPluginsForShowcase] [build-site.mjs:enrichPlugin].
- **Escaping.** Every interpolated value, including the `data-gallery` JSON, passes through `escapeHtml`. URL schemes
  are not checked [build-site.mjs:escapeHtml] [build-site.mjs:renderShotFigure].
- **Screenshots.** Screenshots come only from README images under `assets/screenshots/`: one match per line,
  de-duplicated. The caption is the first non-blank line within the next 3 lines, used only if that line is italic;
  any other line ends the search with no caption. Without a caption, the rendered caption falls back to the alt text.
  Missing files are skipped. The captured file name is not checked for `..` segments
  [build-site.mjs:extractScreenshotsFromReadme] [build-site.mjs:enrichPlugin].
- **PNG dimensions.** These are emitted only when the file passes the `PNG_SIGNATURE`/`IHDR` check
  [build-site.mjs:readPngDimensions].
- **DOM contract.** The rendered HTML provides the DOM hooks that `../site/app.js` needs [build-site.mjs:renderCopyBlock]
  [build-site.mjs:renderShotFigure] [build-site.mjs:renderCatalogSection] [build-site.mjs:renderPluginSheets]
  [build-site.mjs:renderInstallTabs] [build-site.mjs:renderHtmlDocument]:
  - `#theme-toggle` and `meta[name="color-scheme"]`.
  - `button.copy-button[command="--copy"][commandfor]` with a sibling `.copy-tip`.
  - `[data-tabs]`/`[data-tab-panels]` with the `tab`/`tabpanel` roles.
  - `#catalog-search`, `input[name="plugin-filter"]`, `#catalog-grid`, `.plugin-card[data-plugin][data-kind][data-search]`,
    `#catalog-count`, `#catalog-empty`, and `#catalog-reset`.
  - `dialog.plugin-sheet[data-plugin-sheet][closedby="any"]` with `[data-open-plugin]`, `[data-sheet-nav]`, and
    `[data-sheet-close]`.
  - `#install-plugin-select`, `#catalog-install-data`, `#install-code-tag`, `#install-code-zip`, `#install-code-dev`, and
    `#install-setup-note`.
  - `.shot-trigger[data-gallery][data-gallery-index]`.
  - `dialog#screenshot-dialog[closedby="any"]` with the `lightbox-*` ids.

## Side Effects

- **`check-versions.mjs`** reads files only: `README.md`, `plugins/*/plugin.json`, `CHANGELOG.md` and the scanned
  source files. It writes the failure list to stderr [check-versions.mjs:checkVersions]
  [check-versions.mjs:isMainModule].
- **`package-plugin.mjs`**:
  - Creates a staging directory with `mkdtempSync(<os tmpdir>/pkg-<name>-)` and always removes it in `finally`
    [package-plugin.mjs:packagePlugin].
  - Copies files, sets their mode and times, deletes any existing zip at the target path, and spawns
    `zip -rX -q <zip> -@` with `TZ=UTC` [package-plugin.mjs:packagePlugin].
  - Reads the finished zip back to hash it, then writes the `.sha256` file [package-plugin.mjs:packagePlugin].
  - With `--json`, prints the result JSON to stdout [package-plugin.mjs:isMainModule].
- **`build-catalog.mjs`** reads either the `--input` JSON or the artifacts directory (each `.zip` plus its `.sha256`),
  and `plugins/<name>/plugin.json` and `CHANGELOG.md`. It creates `--out-dir` and overwrites both JSON files. Unless
  `updatedAt` is passed, `updatedAt` is the current time [build-catalog.mjs:buildCatalog]
  [build-catalog.mjs:loadArtifactsEntries].
- **`build-site.mjs`**:
  - Creates `--out-dir` and its `assets/logos` and `assets/screenshots/<name>` folders. It never cleans them
    [build-site.mjs:buildSite] [build-site.mjs:enrichPlugin].
  - Reads `plugin.json`, `mcp_config.json` (for the `variables` names) and `README.md`, then copies the logos and
    screenshots, overwriting existing copies [build-site.mjs:enrichPlugin].
  - With `--local`, writes `marketplace.json` and `updates.json` only when they are absent [build-site.mjs:buildSite].
  - Copies the `site/` assets and writes `index.html` [build-site.mjs:buildSite].
  - The generated page loads Google Fonts from an external host [build-site.mjs:renderHtmlDocument].

- **`check-egm.mjs`** reads files only: every `EGM.md` outside hidden, `node_modules`, `dist` and `_site` folders,
  plus each cited file. It writes the error list to stderr [check-egm.mjs:findContractFiles]
  [check-egm.mjs:isMainModule].
- **`release-workflow.mjs`**:
  - Appends `key=value` lines to `$GITHUB_OUTPUT`, or prints them when it is unset [release-workflow.mjs:writeOutputs].
  - `release-notes` writes the `--out` file [release-workflow.mjs:runCli].
  - `catalog-hash` reads the `--file` and writes the step output `catalog_sha256` [release-workflow.mjs:runCli].
  - `verify-pages` sends HTTP GET requests to the deployed site (network) and logs each try
    [release-workflow.mjs:verifyPublishedCatalog].
  - `collect-releases` runs `gh release list`, `gh release view` and `gh release download` (network, uses
    `GH_TOKEN`), writes the `.sha256` assets under `--hash-dir/<name>/`, and writes the `--out` JSON
    [release-workflow.mjs:collectLatestReleases].

## Verification

- Run: `pnpm test:scripts`
- Run: `pnpm check:versions`
- Run: `pnpm check:egm`
- Release dry run (read-only GitHub calls): `node scripts/release-workflow.mjs collect-releases --out /tmp/releases.json --hash-dir /tmp/release-hashes`
- Smoke run (outputs go outside the repository):
  - `node scripts/package-plugin.mjs <name> --out-dir /tmp/pkg-check --json`
  - `node scripts/build-catalog.mjs --artifacts-dir /tmp/pkg-check --out-dir /tmp/catalog-check`
