import { getMetadata, readBlockConfig } from '../../scripts/aem.js';
import { createTag, fetchFragment, getMarket } from '../../scripts/shared.js';

/**
 * The header's sign-in link always goes through the auth worker (demo login),
 * coming back to this page. Signed in, it becomes a sign-out link.
 * @param {HTMLAnchorElement[]} links desktop and drawer sign-in links
 */
async function wireAuth(links) {
  const {
    getLoginUrl, getLogoutUrl, getDefaultAuthLabel, getSessionState,
  } = await import('../../scripts/shared/auth-api.js');
  links.forEach((link) => { link.href = getLoginUrl(); });
  const session = await getSessionState();
  if (!session?.authenticated) return;
  const label = getMetadata('logout-label') || getDefaultAuthLabel('logout');
  links.forEach((link) => {
    link.href = getLogoutUrl();
    link.title = session.email ? `${label} (${session.email})` : label;
    link.classList.add('is-signed-in');
    (link.querySelector('.header-signin-label') || link).textContent = label;
  });
}

const ICON_PATHS = {
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.3-4 4.3-6 8-6s6.7 2 8 6"/>',
  instagram: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><path d="M17.2 6.8h.01"/>',
  linkedin: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 10.5V16M8 7.8h.01M11.5 16v-5.5M11.5 13c0-1.5 1-2.6 2.4-2.6s2.1 1 2.1 2.6V16"/>',
  youtube: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="m10 9.2 5 2.8-5 2.8Z"/>',
  facebook: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><path d="M15.5 8H14a2.5 2.5 0 0 0-2.5 2.5v10M9 13.5h5.5"/>',
  x: '<path d="M4.5 4h4l11 16h-4Z"/><path d="M19 4l-6.1 6.9M11.1 13.1 5 20"/>',
  tiktok: '<path d="M14 3.5v11.25a3.75 3.75 0 1 1-3.75-3.75"/><path d="M14 3.5c.4 2.8 2.2 4.5 5 4.75"/>',
  pinterest: '<circle cx="12" cy="12" r="8.5"/><path d="M9.8 10.2c.4-2 5.7-2.4 5.7 1 0 2.6-2.7 3.7-4 2.4M11.6 11.2 9.6 20.3"/>',
  link: '<path d="M7 17 17 7M8 7h9v9"/>',
  bag: '<path d="M5.5 8h13l-1 12.5h-11L5.5 8Z"/><path d="M9 8V7a3 3 0 0 1 6 0v1"/>',
  sparkle: '<path d="M12 3.5 13.9 9l5.6 2-5.6 2L12 18.5 10.1 13l-5.6-2 5.6-2Z"/><path d="M18.5 3v3M17 4.5h3"/>',
};

/**
 * Inline stroke icon (inherits currentColor).
 * @param {string} name
 * @param {string} [cls]
 * @returns {string}
 */
export function icon(name, cls = '') {
  return `<svg class="chrome-icon chrome-icon-${name} ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ICON_PATHS.link}</svg>`;
}

/**
 * The brand mark authors put in a nav or footer section as an icon (`:logo:`), as an image from
 * the /icons folder. Null when none is authored, so a brand without one shows just its wordmark.
 * @param {Element} section
 * @param {string} className
 * @param {string} [name] a specific icon (e.g. `rail-mark`); default: the first other icon
 * @returns {HTMLImageElement|null}
 */
export function brandMark(section, className, name) {
  const span = section?.querySelector(name ? `.icon-${name}` : '.icon:not(.icon-rail-mark)');
  const iconName = span && [...span.classList].find((c) => c.startsWith('icon-'))?.slice(5);
  if (!iconName) return null;
  return createTag('img', {
    class: className, src: `${window.hlx.codeBasePath}/icons/${iconName}.svg`, alt: '', width: 32, height: 32,
  });
}

/**
 * Authored link as a site-relative path (or the full URL for external links).
 * @param {HTMLAnchorElement} a
 * @returns {string}
 */
export function authoredHref(a) {
  const raw = a.getAttribute('href') || '';
  try {
    const url = new URL(raw, window.location.href);
    const sameSite = url.origin === window.location.origin
      || /\.aem\.(page|live)$/.test(url.hostname);
    if (!sameSite) return url.href;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch (e) {
    return raw;
  }
}

/**
 * Fetch a chrome document (nav/footer) as raw sections, without decorating it. The `nav` or
 * `footer` metadata names the document; without it, /fragments/<name> in the page's market
 * (e.g. /de/fragments/nav, falling back to /fragments/nav).
 * @param {string} name metadata key and default document name
 * @returns {Promise<HTMLElement[]>}
 */
export async function fetchChrome(name) {
  const meta = getMetadata(name);
  // keep the hash: `#_dnt` pins the default version in every market
  const metaUrl = meta && new URL(meta, window.location);
  const path = metaUrl ? `${metaUrl.pathname}${metaUrl.hash}` : `${getMarket().base}/fragments/${name}`;
  const found = await fetchFragment(path);
  if (!found) return [];
  const wrapper = document.createElement('div');
  wrapper.innerHTML = found.html;
  return [...wrapper.querySelectorAll(':scope > div')];
}

/**
 * Read an optional `Labels` table (two-column key/value) from a section.
 * @param {Element} section
 * @returns {Record<string,string>}
 */
export function readLabels(section) {
  const table = section?.querySelector(':scope > div.labels');
  if (!table) return {};
  const labels = readBlockConfig(table);
  table.remove();
  return labels;
}

const marketRoot = (path) => (path.match(/^.*?\/[a-z]{2}\//) || [])[0] || '';

/**
 * Market switcher (details/summary disclosure).
 * Switching keeps the equivalent page path in the target market when it exists.
 * @param {HTMLUListElement} list authored list of market links
 * @param {Record<string,string>} labels
 * @param {string} variant extra class
 * @returns {HTMLDetailsElement|null}
 */
export function buildMarketSwitcher(list, labels, variant = '') {
  if (!list) return null;
  const { root } = getMarket();
  const path = window.location.pathname;
  const markets = [...list.querySelectorAll('a')].map((a) => {
    const href = authoredHref(a);
    const mRoot = marketRoot(href);
    const lang = mRoot.split('/').filter(Boolean).pop() || '';
    return {
      label: a.textContent.trim(),
      href,
      root: mRoot,
      hreflang: lang,
    };
  });
  const current = markets.find((m) => m.root === root) || markets[0];
  if (!current) return null;

  const details = createTag('details', { class: `chrome-market ${variant}`.trim() });
  const summary = createTag('summary', { 'aria-label': `${labels.market || 'Market & language'}: ${current.label}` });
  summary.innerHTML = `${icon('globe')}<span class="chrome-market-code">${current.hreflang.toUpperCase()}</span><span class="chrome-market-label">${current.label}</span>`;
  const ul = createTag('ul');
  markets.forEach((m) => {
    const li = createTag('li');
    if (m === current) {
      li.append(
        createTag('span', { lang: m.hreflang, 'aria-current': 'true' }, m.label),
        createTag('span', { class: 'chrome-market-badge' }, labels.current || 'Current'),
      );
    } else {
      const equivalent = m.root && path.startsWith(root) ? `${m.root}${path.slice(root.length)}` : m.href;
      const a = createTag('a', { href: equivalent, hreflang: m.hreflang, lang: m.hreflang }, m.label);
      a.addEventListener('click', async (e) => {
        if (equivalent === m.href || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        let target = m.href;
        try {
          const resp = await fetch(equivalent, { method: 'HEAD' });
          if (resp.ok) target = equivalent;
        } catch (err) { /* fall back to market home */ }
        window.location.href = target;
      });
      li.append(a);
    }
    ul.append(li);
  });
  details.append(summary, ul);

  document.addEventListener('click', (e) => {
    if (details.open && !details.contains(e.target)) details.open = false;
  });
  details.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && details.open) {
      details.open = false;
      summary.focus();
    }
  });
  return details;
}

/** Text of an element excluding its links and nested lists, without leading separators. */
function trailingText(li) {
  const clone = li.cloneNode(true);
  clone.querySelectorAll('a, ul, ol, strong:empty').forEach((n) => n.remove());
  return clone.textContent.replace(/\s+/g, ' ').trim().replace(/^[—–\-:·|]\s*/, '');
}

const PROMO_ART = ['horizon', 'split', 'rings', 'aurora', 'dots'];

/** Name of the `:rail-*:` icon authored on a nav item's own label (e.g. `rail-explore`), or ''. */
function railIconName(li) {
  const iconEl = li.querySelector(':scope > [class*="icon-rail-"], :scope > :not(ul, ol) [class*="icon-rail-"]');
  const cls = [...(iconEl?.classList || [])].find((c) => c.startsWith('icon-rail-'));
  return cls ? cls.slice('icon-'.length) : '';
}

/**
 * Rail item icon: the authored `:rail-*:` SVG as a currentColor mask, else the label's initial.
 * @param {string} name icon name without the `icon-` prefix
 * @param {string} label
 * @returns {HTMLSpanElement}
 */
function buildRailIcon(name, label) {
  const span = createTag('span', { class: 'header-rail-icon', 'aria-hidden': 'true' });
  if (name) {
    span.classList.add('has-icon');
    span.style.setProperty('--rail-icon', `url("${window.hlx.codeBasePath}/icons/${name}.svg")`);
  } else {
    span.textContent = (label || '').charAt(0);
  }
  return span;
}

/**
 * Wide search field for the rail layout; submits `q` to the authored search link.
 * @param {{label: string, href: string}} search
 * @returns {HTMLFormElement}
 */
function buildRailSearch({ label, href }) {
  const form = createTag('form', {
    class: 'header-rail-search', role: 'search', action: href, method: 'get',
  });
  const input = createTag('input', {
    type: 'search', name: 'q', placeholder: label, 'aria-label': label, autocomplete: 'off',
  });
  input.value = new URLSearchParams(window.location.search).get('q') || '';
  const submit = createTag('button', { class: 'header-rail-search-submit', type: 'submit', 'aria-label': label });
  submit.innerHTML = icon('search');
  form.append(input, submit);
  return form;
}

function parseNav(section) {
  const top = section?.querySelector('ul');
  if (!top) return [];
  return [...top.children].map((li, i) => {
    const a = li.querySelector(':scope > a, :scope > p > a, :scope > strong > a');
    const label = a ? a.textContent.trim() : li.firstChild?.textContent.trim();
    const links = [];
    let promo = null;
    li.querySelectorAll(':scope > ul > li, :scope > ol > li').forEach((sub) => {
      const link = sub.querySelector('a');
      if (!link) return;
      const item = {
        label: link.textContent.trim(), href: authoredHref(link), desc: trailingText(sub),
      };
      if (link.closest('strong')) promo = item;
      else links.push(item);
    });
    return {
      id: `${i}-${(label || 'menu').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      label,
      href: a ? authoredHref(a) : '',
      intro: trailingText(li),
      links,
      promo,
      art: PROMO_ART[i % PROMO_ART.length],
      railIcon: railIconName(li),
    };
  });
}

function isActive(item) {
  const path = window.location.pathname;
  const { root } = getMarket();
  const prefixes = [item.href, ...item.links.map((l) => l.href)]
    .filter((p) => p && p.startsWith(root))
    .map((p) => {
      const seg = p.slice(root.length).split(/[/#?]/)[0];
      return seg ? `${root}${seg}` : '';
    })
    .filter(Boolean);
  return prefixes.some((p) => path === p || path.startsWith(`${p}/`));
}

function buildAnnounce(section) {
  const p = section?.querySelector('p');
  if (!p) return null;
  const link = p.querySelector('a');
  const bar = createTag('div', { class: 'header-announce' });
  const content = p.cloneNode(true);
  const cta = content.querySelector('a');
  if (cta) {
    const span = createTag('span', { class: 'header-announce-cta' }, cta.textContent);
    span.insertAdjacentHTML('beforeend', ' <span aria-hidden="true">→</span>');
    cta.replaceWith(span);
  }
  const target = link ? createTag('a', { href: authoredHref(link) }) : createTag('p');
  target.append(...content.childNodes);
  bar.append(target);
  return bar;
}

function closeOnEscape(container, close, focusTarget) {
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    close();
    focusTarget.focus();
  });
}

/**
 * loads and decorates the header
 * @param {Element} block The header block element
 */
export default async function decorate(block) {
  const sections = await fetchChrome('nav');
  let [announceSec, brandSec, navSec, toolsSec] = sections.length >= 4
    ? sections : [null, ...sections];
  /* an empty brand section is dropped when the document is rendered, so the menu would move into
     the brand slot and its first link would become the wordmark: a brand section has no list */
  if (sections.length < 4 && brandSec?.querySelector('ul')) {
    [announceSec, brandSec, navSec, toolsSec] = [null, null, brandSec, navSec];
  }
  const labels = readLabels(toolsSec);
  const items = parseNav(navSec);
  const primaryLabel = labels.primary || 'Primary';

  /* optional layout from page/site metadata, e.g. `nav-layout: rail` */
  const layout = getMetadata('nav-layout').trim().toLowerCase();
  const rail = layout === 'rail';
  if (layout) {
    block.classList.add(`nav-layout-${layout}`);
    document.body.classList.add(`nav-layout-${layout}`);
  }

  block.textContent = '';
  const wrapper = createTag('div', { class: 'nav-wrapper' });

  const announce = buildAnnounce(announceSec);
  if (announce) wrapper.append(announce);

  /* header bar */
  const bar = createTag('div', { class: 'header-bar' });
  const inner = createTag('div', { class: 'header-inner' });

  const brandLink = brandSec?.querySelector('a');
  const brand = createTag('a', { class: 'header-brand', href: brandLink ? authoredHref(brandLink) : getMarket().root });
  if (labels.home) brand.setAttribute('aria-label', labels.home);
  /* the mark is the icon authored on the brand (`:logo:`); the wordmark is the brand link's
     text, else the `site-name` metadata */
  const mark = brandMark(brandSec, 'header-logo');
  if (mark) brand.append(mark);
  const wordmark = brandLink?.textContent.trim() || getMetadata('site-name');
  if (wordmark) brand.append(createTag('span', labels.home ? { 'aria-hidden': 'true' } : {}, wordmark));
  if (rail) {
    /* square brand mark above the rail: authored `:rail-mark:` icon, else the logo */
    const railMark = brandMark(brandSec, 'header-rail-logo', 'rail-mark') || brandMark(brandSec, 'header-rail-logo');
    if (railMark) brand.prepend(createTag('span', { class: 'header-rail-mark' }, railMark));
  }

  /* desktop mega navigation */
  const nav = createTag('nav', { class: 'header-nav', 'aria-label': primaryLabel });
  const navList = createTag('ul', { class: 'header-nav-list' });
  items.forEach((item) => {
    const li = createTag('li');
    /* an item with no sub-links (and no promo) is a plain link, not an empty dropdown */
    if (!item.links.length && !item.promo && item.href) {
      const link = createTag('a', { class: 'header-nav-trigger', href: item.href }, item.label);
      if (rail) link.prepend(buildRailIcon(item.railIcon, item.label));
      if (isActive(item)) link.setAttribute('aria-current', 'true');
      li.append(link);
      navList.append(li);
      return;
    }
    const btn = createTag('button', {
      class: 'header-nav-trigger', type: 'button', 'aria-expanded': 'false', 'aria-controls': `mega-${item.id}`,
    });
    btn.textContent = item.label;
    btn.insertAdjacentHTML('beforeend', icon('chevron'));
    if (rail) btn.prepend(buildRailIcon(item.railIcon, item.label));
    if (isActive(item)) btn.setAttribute('aria-current', 'true');

    const panel = createTag('div', { class: 'header-mega', id: `mega-${item.id}`, hidden: '' });
    const panelInner = createTag('div', { class: 'header-mega-inner' });
    const intro = createTag('div', { class: 'header-mega-intro' }, [
      createTag('p', { class: 'header-mega-title' }, item.label),
      item.intro ? createTag('p', {}, item.intro) : null,
    ]);
    if (item.href) {
      const overview = createTag('a', { class: 'header-mega-overview', href: item.href }, `${labels.overview || 'Explore'} ${item.label}`);
      overview.insertAdjacentHTML('beforeend', icon('arrow'));
      intro.append(overview);
    }
    const links = createTag('ul', { class: 'header-mega-links' });
    item.links.forEach((l) => {
      const a = createTag('a', { href: l.href }, [createTag('strong', {}, l.label), l.desc ? createTag('span', {}, l.desc) : null]);
      links.append(createTag('li', {}, a));
    });
    panelInner.append(intro, links);
    if (item.promo) {
      const promo = createTag('a', { class: 'header-mega-promo', href: item.promo.href }, [
        createTag('div', { class: `header-art header-art-${item.art}`, 'aria-hidden': 'true' }),
        createTag('div', { class: 'header-mega-promo-body' }, [
          createTag('strong', {}, item.promo.label),
          item.promo.desc ? createTag('span', {}, item.promo.desc) : null,
        ]),
      ]);
      panelInner.append(promo);
    }
    panel.append(panelInner);
    li.append(btn, panel);
    navList.append(li);
  });
  nav.append(navList);

  /* tools */
  const actions = createTag('div', { class: 'header-actions' });
  const market = buildMarketSwitcher(toolsSec?.querySelector('ul'), labels, 'header-market');
  if (market) actions.append(market);

  const ctas = [];
  let signIn = null;
  let searchLink = null;
  const authLinks = [];
  toolsSec?.querySelectorAll('a').forEach((a) => {
    if (a.closest('ul')) return;
    const label = a.textContent.trim();
    if (a.closest('strong')) {
      ctas.push(createTag('a', { class: 'button primary header-cta', href: authoredHref(a) }, label));
    } else if (/\.json(\?|$)/.test(a.getAttribute('href') || '')) {
      /* a link to a sheet is What's new: a button that opens its latest rows in a dialog */
      const button = createTag('button', {
        class: 'header-icon-btn header-news', type: 'button', 'aria-label': label, title: label,
      });
      button.innerHTML = icon('sparkle');
      button.append(createTag('span', { class: 'header-news-dot', 'aria-hidden': 'true' }));
      actions.append(button);
      import('./whats-new.js').then(({ default: whatsNew }) => whatsNew(button, {
        path: authoredHref(a),
        labels: {
          title: labels['whats-new-title'] || label,
          count: labels['whats-new-count'],
          link: labels['whats-new-link'] || 'See how',
          moreLabel: labels['whats-new-more-label'] || '',
          moreText: labels['whats-new-more'],
          moreLink: labels['whats-new-more-link'],
          moreCta: labels['whats-new-more-cta'] || labels['whats-new-link'] || 'See how',
          dismiss: labels['dont-show-again'] || "Don't show this again",
        },
      }));
    } else if (/\/cart\/?$/.test(new URL(a.href, window.location.href).pathname)) {
      /* a link to the cart page: the cart icon with its item count */
      const cartLink = createTag('a', { class: 'header-icon-btn header-cart', href: authoredHref(a) });
      cartLink.innerHTML = icon('bag');
      const badge = createTag('span', { class: 'header-cart-count', 'aria-hidden': 'true' });
      cartLink.append(badge);
      actions.append(cartLink);
      import('../../scripts/cart.js').then(({ cartCount, onCartChange }) => {
        const sync = () => {
          const n = cartCount();
          badge.textContent = n ? String(n) : '';
          badge.hidden = !n;
          cartLink.setAttribute('aria-label', n ? `${label} (${n})` : label);
        };
        sync();
        onCartChange(sync);
      });
    } else if (a.querySelector('.icon-search') || /search/i.test(`${a.getAttribute('href')} ${label}`)) {
      const search = createTag('a', { class: 'header-icon-btn header-search', href: authoredHref(a), 'aria-label': label });
      search.innerHTML = icon('search');
      actions.append(search);
      searchLink = { label, href: authoredHref(a) };
    } else {
      signIn = { label: getMetadata('login-label') || label, href: authoredHref(a) };
    }
  });
  /* default layout shows the last authored CTA; the rail shows all of them */
  const shownCtas = rail ? ctas : ctas.slice(-1);

  const themeBtn = createTag('button', { class: 'header-icon-btn header-theme', type: 'button' });
  themeBtn.innerHTML = `${icon('moon')}${icon('sun')}`;
  const syncTheme = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeBtn.setAttribute('aria-label', dark
      ? (labels['theme-light'] || 'Switch to light theme')
      : (labels['theme-dark'] || 'Switch to dark theme'));
  };
  themeBtn.addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    window.dispatchEvent(new CustomEvent('aem-theme-change', { detail: { theme } }));
    syncTheme();
  });
  syncTheme();
  actions.append(themeBtn);

  if (signIn) {
    const a = createTag('a', { class: 'header-signin', href: signIn.href });
    authLinks.push(a);
    a.innerHTML = icon('user');
    a.append(createTag('span', { class: 'header-signin-label' }, signIn.label));
    actions.append(a);
  }
  shownCtas.forEach((c) => actions.append(c));

  const menuBtn = createTag('button', {
    class: 'header-icon-btn header-menu',
    type: 'button',
    'aria-expanded': 'false',
    'aria-controls': 'header-drawer',
    'aria-label': labels.menu || 'Menu',
  });
  menuBtn.innerHTML = `${icon('menu')}${icon('close')}`;
  actions.append(menuBtn);

  inner.append(brand, nav);
  if (rail && searchLink) inner.append(buildRailSearch(searchLink));
  inner.append(actions);
  bar.append(inner);
  wrapper.append(bar);

  /* mobile drawer */
  const drawer = createTag('div', { class: 'header-drawer', id: 'header-drawer', hidden: '' });
  const drawerNav = createTag('nav', { 'aria-label': primaryLabel });
  items.forEach((item) => {
    if (!item.links.length && !item.promo && item.href) {
      drawerNav.append(createTag('a', { class: 'header-drawer-link', href: item.href }, item.label));
      return;
    }
    const details = createTag('details');
    if (isActive(item)) details.open = true;
    const summary = createTag('summary', {}, item.label);
    summary.insertAdjacentHTML('beforeend', icon('chevron'));
    const ul = createTag('ul');
    if (item.href) ul.append(createTag('li', {}, createTag('a', { href: item.href }, `${labels.overview || 'Explore'} ${item.label}`)));
    [...item.links, ...(item.promo ? [item.promo] : [])].forEach((l) => {
      ul.append(createTag('li', {}, createTag('a', { href: l.href }, l.label)));
    });
    details.append(summary, ul);
    drawerNav.append(details);
  });
  const drawerActions = createTag('div', { class: 'header-drawer-actions' });
  shownCtas.forEach((c, i) => {
    const variant = i === shownCtas.length - 1 ? 'primary' : 'secondary';
    drawerActions.append(createTag('a', { class: `button ${variant}`, href: c.getAttribute('href') }, c.textContent));
  });
  if (signIn) {
    const a = createTag('a', { class: 'button secondary', href: signIn.href }, signIn.label);
    authLinks.push(a);
    drawerActions.append(a);
  }
  if (signIn) wireAuth(authLinks);
  const drawerMarket = buildMarketSwitcher(toolsSec?.querySelector('ul'), labels, 'header-drawer-market');
  drawer.append(drawerNav, drawerActions);
  if (drawerMarket) drawer.append(drawerMarket);
  wrapper.append(drawer);

  block.append(wrapper);

  /* shadow under the bar once the page has scrolled */
  const onScroll = () => wrapper.classList.toggle('scrolled', window.scrollY > 0);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* mega menu behaviour */
  const triggers = [...navList.querySelectorAll('button.header-nav-trigger')];
  const panelOf = (btn) => block.querySelector(`#${btn.getAttribute('aria-controls')}`);
  const closeAll = (except) => triggers.forEach((b) => {
    if (b === except) return;
    b.setAttribute('aria-expanded', 'false');
    panelOf(b).hidden = true;
  });
  triggers.forEach((btn) => {
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') !== 'true';
      closeAll(btn);
      btn.setAttribute('aria-expanded', String(open));
      panelOf(btn).hidden = !open;
    });
    const li = btn.parentElement;
    li.addEventListener('focusout', (e) => {
      if (!li.contains(e.relatedTarget) && btn.getAttribute('aria-expanded') === 'true') {
        btn.setAttribute('aria-expanded', 'false');
        panelOf(btn).hidden = true;
      }
    });
    closeOnEscape(li, () => closeAll(), btn);
  });
  document.addEventListener('click', (e) => {
    if (!nav.contains(e.target)) closeAll();
  });

  /* drawer behaviour */
  const setDrawer = (open) => {
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? (labels.close || 'Close menu') : (labels.menu || 'Menu'));
    if (open) drawer.style.top = `${bar.getBoundingClientRect().bottom}px`;
    drawer.hidden = !open;
    document.body.classList.toggle('is-locked', open);
    if (open) drawer.querySelector('summary, a')?.focus();
  };
  menuBtn.addEventListener('click', () => setDrawer(menuBtn.getAttribute('aria-expanded') !== 'true'));
  closeOnEscape(drawer, () => setDrawer(false), menuBtn);
  window.matchMedia(rail ? '(width >= 900px)' : '(width >= 1200px)').addEventListener('change', (e) => {
    if (e.matches && !drawer.hidden) setDrawer(false);
  });
}
