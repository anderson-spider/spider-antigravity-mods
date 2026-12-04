# Catalog Site Assets (`site`)

## Overview

This folder holds the static browser assets for the GitHub Pages plugin catalog: `app.js`, `styles.css` and
`favicon.svg`. It contains no HTML. `scripts/build-site.mjs` renders `index.html` and copies exactly these three files
into its `--out-dir`, or fails with `Missing site asset` if one is missing. No other file from this folder is
published (see [`../scripts/EGM.md`](../scripts/EGM.md)). The generated page loads `./app.js` as a `type="module"`
script.

`app.js` uses no framework and no imports. It adds progressive enhancement to the server-rendered markup: a theme
toggle, copy-to-clipboard buttons, accessible tabs, catalog search and surface filtering, deep-dive plugin inspector
sheets, an interactive install target selector, a JavaScript fallback for the scrolled-header state, and a screenshot
lightbox gallery. It prefers native platform features (Invoker Commands, `focusgroup`, `hidden="until-found"`,
`closedby`, scroll-driven animations) and falls back to JavaScript when the browser lacks them.

## Interface

`app.js` and `styles.css` expect the DOM contract below. `scripts/build-site.mjs` must emit it: see
[../scripts/build-site.mjs:renderHtmlDocument], [../scripts/build-site.mjs:renderCopyBlock],
[../scripts/build-site.mjs:renderShotFigure], [../scripts/build-site.mjs:renderCatalogSection],
[../scripts/build-site.mjs:renderPluginSheets] and [../scripts/build-site.mjs:renderInstallTabs].

- **Theme**:
  - `meta[name="color-scheme"]` stores the theme in its `content` attribute: `light`, `dark`, or `light dark`
    [app.js:metaTheme].
  - `#theme-toggle` switches between light and dark [app.js:themeToggle].
  - An inline `<head>` script in the generated page applies the stored value before `app.js` runs
    [../scripts/build-site.mjs:renderHtmlDocument].
- **Header.** `.site-header` gets the `is-scrolled` class [app.js:siteHeader].
- **Copy buttons**:
  - Markup is `button[command^="--copy"]` with `commandfor="<target id>"`. The button's `nextElementSibling` shows
    the `Copied` or `Copy failed` tip. The button gets `data-copied` or `data-failed` [app.js:copyTargetText]
    [app.js:reportCopy].
  - The copied text is `.value` for `input` and `textarea` targets, and `innerText.trim()` for anything else
    [app.js:copyTargetText].
- **Tabs**:
  - A `[data-tabs]` container holds a `[role="tablist"]` of `[role="tab"]` elements and `[role="tabpanel"]` panels.
    Each panel's `aria-labelledby` must equal its tab's `id`.
  - Panels are matched only by `:scope > [data-tab-panels] > [role="tabpanel"], :scope > [role="tabpanel"]`, so a
    panel must be a direct child of the container or of a `[data-tab-panels]` that is itself a direct child. The
    tablist used is the first `[role="tablist"]` descendant.
  - Only when `CSS.supports('animation-timeline', 'scroll()')` is false, a `.tablist-scroll` element gets the
    `more-start` and `more-end` edge classes from `IntersectionObserver` edge observers. Otherwise `styles.css` draws
    the edge fades with `animation-timeline: scroll(self inline)`.

  [app.js:supportsFocusGroup] [styles.css:.tablist-scroll]
- **Stylesheet hooks** (`styles.css`):
  - The theme switches through `:root:has(> head > meta[name="color-scheme"][content="light"|"dark"])`.
  - The copy tip is shown only through the adjacent-sibling selector
    `.copy-button[data-copied|data-failed] + .copy-tip`, so the tip must directly follow its button.
  - Open-state dialog styles apply only to `dialog.lightbox[open]` and `dialog.plugin-sheet[open]` without `data-closing`.

  [styles.css::root] [styles.css:.copy-tip] [styles.css:dialog.lightbox] [styles.css:dialog.plugin-sheet]
- **Catalog filter**:
  - `#catalog-search`, `input[name="plugin-filter"]`, `#catalog-grid`, `.plugin-card[data-plugin][data-kind][data-search]`,
    `#catalog-count`, `#catalog-empty`, and `#catalog-reset` [app.js:initCatalogFilter].
- **Plugin inspector sheets**:
  - `dialog.plugin-sheet[data-plugin-sheet][closedby="any"]` dialogs opened by `[data-open-plugin]` triggers, navigated
    via `[data-sheet-nav="prev"|"next"]`, and closed via `[data-sheet-close]` [app.js:initPluginSheets].
- **Install target selector**:
  - `#install-plugin-select`, `#catalog-install-data` JSON script, `#install-code-tag`, `#install-code-zip`,
    `#install-code-dev`, and `#install-setup-note` [app.js:initInstallSelector].
- **Lightbox**:
  - `dialog#screenshot-dialog` must contain `#lightbox-title`, `#lightbox-img`, `#lightbox-caption`,
    `#lightbox-counter`, `#lightbox-prev`, `#lightbox-next` and `#lightbox-close` [app.js:lightbox].
  - `.shot-trigger` elements open it. Each trigger carries `data-gallery` (a JSON array of
    `{ pluginTitle, src, alt, caption, width, height }`), `data-gallery-index`, and optionally `data-plugin-title`,
    `data-caption`, and a nested `img` [app.js:collectGalleryForTrigger].

## Invariants

- **Theme values**:
  - Only `light` and `dark` are valid; any other value writes `light dark`, which means follow the system
    [app.js:applySchemeMeta] [app.js:getRenderedScheme].
  - When the chosen scheme equals the system scheme, the `localStorage` key `color-scheme` is removed instead of set
    [app.js:themeToggle].
  - Storage errors are swallowed [app.js:themeToggle].
- **Missing elements.** Every queried element is null-checked before use, so a page without the toggle, header,
  lightbox, or copy tip does not throw [app.js:themeToggle] [app.js:siteHeader] [app.js:lightbox]
  [app.js:reportCopy].
- **Header fallback.** The JavaScript fallback runs only when `CSS.supports` reports no scroll-driven animation
  support. `is-scrolled` is on when `scrollY > 24` [app.js:siteHeader].
- **Copy**:
  - Copy does nothing when the button or target is missing or the text is empty [app.js:copyTargetText].
  - When the message repeats, a trailing NBSP is appended so screen readers announce it again
    [app.js:lastCopyMessage].
  - Copy uses the `command` event when `'CommandEvent' in window`, and click delegation otherwise
    [app.js:copyTargetText].
- **Tab selection**:
  - Exactly one tab has `aria-selected="true"` and `focusgroupstart`. Inactive panels get `hidden="until-found"`.
    Selection follows focus.
  - Roving `tabIndex` and arrow-key handling (`ArrowLeft`/`ArrowRight` with wrap-around, `Home`, `End`) apply only when
    `HTMLElement.prototype.focusGroup` is missing.
  - A container is skipped if it has no tablist, no tabs, or no panels.

  [app.js:supportsFocusGroup]
- **Gallery & sheet navigation**:
  - The start index must be a finite value in `[0, length)`, or it falls back to 0 [app.js:activeGalleryIndex].
  - Prev, next, and the arrow keys wrap around, and do nothing for a gallery of one item or fewer. For a single item,
    the counter and the prev/next buttons are hidden [app.js:renderLightboxSlide].
  - If `data-gallery` is invalid, a one-item gallery is built from the trigger instead
    [app.js:collectGalleryForTrigger].
  - Plugin inspector sheets cycle across currently visible `.plugin-card` elements (or all sheets when none are visible)
    and sync `#plugin-<name>` URL hashes via `history.replaceState` [app.js:initPluginSheets].
- **Closing dialogs**:
  - When top-layer exit transitions are supported (`CSS.supports('overlay', 'auto')` plus the `display`
    allow-discrete probe), `close()` runs immediately [app.js:supportsTopLayerExit] [app.js:canTransitionDisplay].
  - Otherwise the dialog gets `data-closing`, and the close waits for running animations for at most 600 ms. The wait
    is skipped when no animations are running, and the close is abandoned if the dialog reopens in the meantime
    [app.js:closeTopLayer].
  - Light dismiss falls back to JavaScript only when `HTMLDialogElement.prototype.closedBy` is missing
    [app.js:lightbox].

## Side Effects

- **Storage.** The script calls `localStorage.setItem('color-scheme', 'light'|'dark')` and
  `localStorage.removeItem('color-scheme')`. It never reads the key; the inline head script does that
  [app.js:themeToggle].
- **Theme sync.** A `window` `storage` listener copies `color-scheme` changes made in other tabs into the meta tag
  [app.js:applySchemeMeta].
- **Clipboard.** Copying uses `navigator.clipboard.writeText` only, with no `execCommand` fallback
  [app.js:copyTargetText].
- **DOM changes**:
  - Meta `content`, the `is-scrolled`, `is-lead`, `more-start` and `more-end` classes, and the `data-copied`,
    `data-failed` and `data-closing` attributes.
  - Card `hidden` state, `#catalog-count`, `#catalog-empty` and `#catalog-grid` visibility, and install snippet updates.
  - Tab `aria-selected`, `tabIndex`, `hidden` and `focusgroupstart`.
  - Lightbox text and `img` attributes, and the `showModal()` and `close()` calls on `.plugin-sheet` and `#screenshot-dialog`.
- **Navigation**: `history.replaceState` updates `#plugin-<name>` when opening or closing a plugin inspector sheet
  [app.js:initPluginSheets].

  [app.js:reportCopy] [app.js:renderLightboxSlide] [app.js:closeTopLayer]
- **Listeners and timers**:
  - A passive `scroll` listener and `IntersectionObserver` edge observers (each a fallback only), and the `click`,
    `focusin`, `keydown`, `beforematch`, `command` and `cancel` listeners.
  - A 2000 ms copy-feedback `setTimeout` per button, tracked in a `WeakMap`, and a 600 ms close-animation timeout
    (fallback only).
  - A temporary probe `div` appended to `document.body` to detect `display` transition support.

  [app.js:copyTimers] [app.js:canTransitionDisplay] [app.js:closeTopLayer]

## Verification

- Run: `pnpm build:site` (runs `node scripts/build-site.mjs --local --out-dir _site`), then open `_site/index.html` in a
  browser.
- Run: `pnpm test:scripts` (tests the site build in `scripts/tests/release-scripts.test.mjs`; `app.js` has no unit
  tests).
