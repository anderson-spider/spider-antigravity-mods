const metaTheme = document.querySelector('meta[name="color-scheme"]');
const themeToggle = document.getElementById('theme-toggle');
const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function getSystemScheme() {
  return systemDarkQuery.matches ? 'dark' : 'light';
}

function getRenderedScheme() {
  const content = metaTheme?.getAttribute('content');
  if (content === 'light' || content === 'dark') return content;
  return getSystemScheme();
}

function applySchemeMeta(stored) {
  if (!metaTheme) return;
  metaTheme.setAttribute('content', stored === 'light' || stored === 'dark' ? stored : 'light dark');
}

if (themeToggle) {
  themeToggle.addEventListener('click', () => {
    const target = getRenderedScheme() === 'dark' ? 'light' : 'dark';
    const system = getSystemScheme();
    if (target === system) {
      try {
        localStorage.removeItem('color-scheme');
      } catch {
        // Ignore storage errors in restricted contexts.
      }
      applySchemeMeta(null);
    } else {
      try {
        localStorage.setItem('color-scheme', target);
      } catch {
        // Ignore storage errors in restricted contexts.
      }
      applySchemeMeta(target);
    }
  });
}

window.addEventListener('storage', (event) => {
  if (event.key !== 'color-scheme') return;
  applySchemeMeta(event.newValue);
});

/* Scrolled header fallback when scroll-driven animations are unavailable */
const siteHeader = document.querySelector('.site-header');
if (
  siteHeader &&
  !window.CSS?.supports?.('(animation-timeline: scroll()) and (animation-range: 0% 100%)')
) {
  const syncHeader = () => {
    siteHeader.classList.toggle('is-scrolled', window.scrollY > 24);
  };
  syncHeader();
  window.addEventListener('scroll', syncHeader, { passive: true });
}

/* Copy buttons via Invoker Commands with click fallback */
const copyTimers = new WeakMap();
let lastCopyMessage = '';

function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');

  let message = ok ? 'Copied' : 'Copy failed';
  if (message === lastCopyMessage) {
    message += '\u00A0';
  }
  lastCopyMessage = message;

  if (tip) tip.textContent = '';
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  requestAnimationFrame(() => {
    if (tip) tip.textContent = message;
  });

  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      if (tip) tip.textContent = '';
    }, 2000)
  );
}

async function copyTargetText(button, target) {
  if (!button || !target) return;
  const text = target.matches('input, textarea') ? target.value : target.innerText.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    reportCopy(button, true);
  } catch {
    reportCopy(button, false);
  }
}

if ('CommandEvent' in window) {
  document.addEventListener(
    'command',
    (event) => {
      if (typeof event.command === 'string' && event.command.startsWith('--copy')) {
        copyTargetText(event.source, event.target);
      }
    },
    true
  );
} else {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const button = event.target instanceof Element ? event.target.closest('button[command^="--copy"]') : null;
    if (!button) return;
    const targetId = button.getAttribute('commandfor');
    const target = targetId ? document.getElementById(targetId) : null;
    if (target) copyTargetText(button, target);
  });
}

/* Accessible Tabs (selection follows focus + hidden="until-found" + beforematch) */
const supportsFocusGroup = Object.hasOwn(HTMLElement.prototype, 'focusGroup');

for (const container of document.querySelectorAll('[data-tabs]')) {
  const tablist = container.querySelector('[role="tablist"]');
  if (!tablist) continue;
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  const panels = Array.from(container.querySelectorAll(':scope > [data-tab-panels] > [role="tabpanel"], :scope > [role="tabpanel"]'));
  if (tabs.length === 0 || panels.length === 0) continue;

  const panelByTabId = new Map();
  for (const panel of panels) {
    const labelledBy = panel.getAttribute('aria-labelledby');
    if (labelledBy) panelByTabId.set(labelledBy, panel);
  }

  function selectTab(selectedTab, { scroll = true } = {}) {
    for (const tab of tabs) {
      const isSelected = tab === selectedTab;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.toggleAttribute('focusgroupstart', isSelected);
      if (!supportsFocusGroup) {
        tab.tabIndex = isSelected ? 0 : -1;
      }
      const panel = panelByTabId.get(tab.id);
      if (panel) {
        panel.hidden = isSelected ? false : 'until-found';
      }
    }
    if (scroll) {
      try {
        selectedTab.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
      } catch {
        selectedTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }

  const initial = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') || tabs[0];
  selectTab(initial, { scroll: false });

  tablist.addEventListener('click', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('[role="tab"]') : null;
    if (!tab || !tabs.includes(tab)) return;
    selectTab(tab);
  });

  tablist.addEventListener('focusin', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('[role="tab"]') : null;
    if (!tab || !tabs.includes(tab)) return;
    if (tab.getAttribute('aria-selected') !== 'true') {
      selectTab(tab);
    }
  });

  if (!supportsFocusGroup) {
    tablist.addEventListener('keydown', (event) => {
      const current = event.target instanceof Element ? event.target.closest('[role="tab"]') : null;
      if (!current) return;
      const idx = tabs.indexOf(current);
      if (idx === -1) return;

      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = tabs.length - 1;

      if (nextIdx !== -1) {
        event.preventDefault();
        const nextTab = tabs[nextIdx];
        selectTab(nextTab);
        nextTab.focus();
      }
    });
  }

  for (const panel of panels) {
    panel.addEventListener('beforematch', () => {
      const tab = tabs.find((t) => t.id === panel.getAttribute('aria-labelledby'));
      if (tab) selectTab(tab);
    });
  }
}

/* Horizontal tablist scrollability edge fades fallback */
if (!window.CSS?.supports?.('animation-timeline', 'scroll()')) {
  for (const scroller of document.querySelectorAll('.tablist-scroll')) {
    const first = scroller.firstElementChild;
    const last = scroller.lastElementChild;
    if (!first || !last) continue;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          scroller.classList.toggle(
            entry.target === first ? 'more-start' : 'more-end',
            entry.intersectionRatio < 1
          );
        }
      },
      { root: scroller, threshold: 1, rootMargin: '1px' }
    );
    observer.observe(first);
    observer.observe(last);
  }
}

/* Native <dialog> Lightbox with light-dismiss & top-layer exit fallback */
const lightbox = document.getElementById('screenshot-dialog');
const lightboxTitle = document.getElementById('lightbox-title');
const lightboxImg = document.getElementById('lightbox-img');
const lightboxCaption = document.getElementById('lightbox-caption');
const lightboxCounter = document.getElementById('lightbox-counter');
const lightboxPrev = document.getElementById('lightbox-prev');
const lightboxNext = document.getElementById('lightbox-next');
const lightboxClose = document.getElementById('lightbox-close');

let supportsDisplayTransition;
function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

async function closeTopLayer(dialogEl) {
  if (!dialogEl.open) return;
  if (!supportsTopLayerExit()) {
    dialogEl.setAttribute('data-closing', '');
    const animations = dialogEl.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
    }
    if (!dialogEl.hasAttribute('data-closing')) return;
    dialogEl.removeAttribute('data-closing');
  }
  dialogEl.close();
}

let activeGallery = [];
let activeGalleryIndex = 0;

function renderLightboxSlide() {
  if (!lightboxImg || activeGallery.length === 0) return;
  const item = activeGallery[activeGalleryIndex];
  if (lightboxTitle) lightboxTitle.textContent = item.pluginTitle;
  lightboxImg.src = item.src;
  lightboxImg.alt = item.alt;
  if (item.width && item.height) {
    lightboxImg.width = item.width;
    lightboxImg.height = item.height;
  }
  if (lightboxCaption) lightboxCaption.textContent = item.caption || item.alt;
  const multiple = activeGallery.length > 1;
  if (lightboxCounter) {
    lightboxCounter.hidden = !multiple;
    lightboxCounter.textContent = multiple ? `${activeGalleryIndex + 1} / ${activeGallery.length}` : '';
  }
  if (lightboxPrev) lightboxPrev.hidden = !multiple;
  if (lightboxNext) lightboxNext.hidden = !multiple;
}

function collectGalleryForTrigger(trigger) {
  const raw = trigger.getAttribute('data-gallery');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // Fallback to single item below.
    }
  }
  const img = trigger.querySelector('img');
  return [
    {
      pluginTitle: trigger.getAttribute('data-plugin-title') || 'Plugin preview',
      src: img?.getAttribute('src') || '',
      alt: img?.getAttribute('alt') || '',
      caption: trigger.getAttribute('data-caption') || '',
      width: img?.getAttribute('width') ? Number(img.getAttribute('width')) : undefined,
      height: img?.getAttribute('height') ? Number(img.getAttribute('height')) : undefined,
    },
  ];
}

if (lightbox) {
  document.addEventListener('click', (event) => {
    const trigger = event.target instanceof Element ? event.target.closest('.shot-trigger') : null;
    if (!trigger) return;
    activeGallery = collectGalleryForTrigger(trigger);
    const startIdx = Number.parseInt(trigger.getAttribute('data-gallery-index') || '0', 10);
    activeGalleryIndex = Number.isFinite(startIdx) && startIdx >= 0 && startIdx < activeGallery.length ? startIdx : 0;
    lightbox.removeAttribute('data-closing');
    renderLightboxSlide();
    lightbox.showModal();
  });

  if (lightboxPrev) {
    lightboxPrev.addEventListener('click', () => {
      if (activeGallery.length <= 1) return;
      activeGalleryIndex = (activeGalleryIndex - 1 + activeGallery.length) % activeGallery.length;
      renderLightboxSlide();
    });
  }

  if (lightboxNext) {
    lightboxNext.addEventListener('click', () => {
      if (activeGallery.length <= 1) return;
      activeGalleryIndex = (activeGalleryIndex + 1) % activeGallery.length;
      renderLightboxSlide();
    });
  }

  if (lightboxClose) {
    lightboxClose.addEventListener('click', () => {
      closeTopLayer(lightbox);
    });
  }

  lightbox.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeTopLayer(lightbox);
  });

  lightbox.addEventListener('keydown', (event) => {
    if (activeGallery.length <= 1) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      activeGalleryIndex = (activeGalleryIndex - 1 + activeGallery.length) % activeGallery.length;
      renderLightboxSlide();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      activeGalleryIndex = (activeGalleryIndex + 1) % activeGallery.length;
      renderLightboxSlide();
    }
  });

  // Fallback for browsers without <dialog closedby="any">
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    lightbox.addEventListener('click', (event) => {
      if (event.target !== lightbox) return;
      const rect = lightbox.getBoundingClientRect();
      const insideContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!insideContent) {
        closeTopLayer(lightbox);
      }
    });
  }
}
