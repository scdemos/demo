// Demo admin dashboard: what's happening on the demo platform, from the demo registry (every demo CloneIt made),
// the partners sheet next to it, and the live demos the Demo clones tab lists. summarize() does the counting.

const DAY = 24 * 60 * 60 * 1000;
const WEEKS = 12;
const TOP = 8;
// customers that are tests, not customers: example.com, test…, zz…
const TEST_CUSTOMER = /^(example\.|test|zz)/;

const lower = (s) => String(s || '').trim().toLowerCase();
const isAdobe = (email) => lower(email).endsWith('@adobe.com');
const countBy = (items, key) => items.reduce((m, it) => m.set(key(it), (m.get(key(it)) || 0) + 1), new Map());
const top = (map, n = TOP) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(b[0])).slice(0, n);

/** Monday 00:00 UTC of the week `t` falls in. */
function weekStart(t) {
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.getTime();
}

/** The customer's site as CloneIt recorded it, as a URL without a trailing slash; '' for a test or no domain. */
export function customerUrl(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (!host.includes('.') || TEST_CUSTOMER.test(host)) return '';
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`;
  } catch {
    return '';
  }
}

/**
 * Everything the dashboard shows. `registry`: the demos.json rows (date, site, template, customer, requester,
 * repo, deleted); `live`: how many demos are live, or a placeholder until that's known; `partners`: the partners sheet rows.
 */
export function summarize({
  registry = [], live = 0, partners = [], now = Date.now(),
}) {
  const rows = registry.filter((r) => r.site);
  const requesters = rows.map((r) => lower(r.requester)).filter(Boolean);
  const people = new Set(requesters);
  const external = [...people].filter((p) => !isAdobe(p));
  const templateOf = (r) => lower(r.template) || 'demo';

  // demos made per week, from the week of the first one (at most WEEKS weeks back), per template
  const thisWeek = weekStart(now);
  const first = Math.min(...rows.map((r) => Date.parse(r.date)).filter((t) => !Number.isNaN(t)), now);
  const count = Math.min(WEEKS, Math.round((thisWeek - weekStart(first)) / (7 * DAY)) + 1);
  const weeks = Array.from({ length: count }, (_, i) => ({ start: thisWeek - (count - 1 - i) * 7 * DAY, counts: new Map() }));
  rows.forEach((r) => {
    const t = Date.parse(r.date);
    const week = Number.isNaN(t) ? null : weeks.find((w) => w.start === weekStart(t));
    if (week) week.counts.set(templateOf(r), (week.counts.get(templateOf(r)) || 0) + 1);
  });

  const customers = countBy(rows.filter((r) => customerUrl(r.customer)), (r) => customerUrl(r.customer));
  const latest = rows.filter((r) => !r.deleted && r.date).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

  return {
    totals: {
      created: rows.length,
      live,
      people: people.size,
      adobePeople: people.size - external.length,
      external: external.length,
      // entries on the partners list (an email or a whole @domain), each counted once
      partnerEntries: new Set(partners.map((p) => lower(p.partner)).filter(Boolean)).size,
    },
    weeks,
    templates: top(countBy(rows, templateOf), Infinity),
    customers: top(customers, Infinity),
    customerCount: customers.size,
    requesters: top(countBy(requesters, (r) => r), Infinity),
    audience: { adobe: requesters.filter(isAdobe).length, external: requesters.filter((r) => !isAdobe(r)).length },
    latest: latest.slice(0, TOP),
  };
}

/* ---------- drawing ---------- */

const SVG = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, text = '') => {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  if (text !== '') node.textContent = text;
  return node;
};
const svgEl = (tag, attrs = {}, text = '') => {
  const node = document.createElementNS(SVG, tag);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  if (text !== '') node.textContent = text;
  return node;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sum = (counts) => [...counts.values()].reduce((a, b) => a + b, 0);

function stat(value, label, note = '', id = '') {
  const box = el('div', { class: 'dash-stat' });
  box.append(el('p', { class: 'dash-stat-value', ...(id && { id }) }, String(value)), el('p', { class: 'dash-stat-label' }, label));
  if (note) box.append(el('p', { class: 'dash-stat-note' }, note));
  return box;
}

function card(title, ...children) {
  const section = el('section', { class: 'dash-card' });
  section.append(el('h3', {}, title), ...children);
  return section;
}

/** Horizontal bars: [label, count] pairs, longest first. `url`: labels are URLs, shown without https://. A long list scrolls. */
function bars(pairs, seriesOf = () => 0, { url = false } = {}) {
  const max = Math.max(1, ...pairs.map(([, n]) => n));
  const list = el('ul', { class: `dash-bars${pairs.length > TOP ? ' dash-scroll' : ''}` });
  if (pairs.length > TOP) list.tabIndex = 0;
  pairs.forEach(([label, n]) => {
    const li = el('li');
    const bar = el('span', { class: `dash-bar dash-series-${seriesOf(label)}` });
    bar.style.setProperty('--share', `${(n / max) * 100}%`);
    const shown = url ? label.replace(/^https?:\/\/(www\.)?/, '') : label;
    li.append(el('span', { class: 'dash-bar-label', title: label }, shown), bar, el('span', { class: 'dash-bar-value' }, String(n)));
    list.append(li);
  });
  return list;
}

/** Demos made per week, one stacked column per week, a series per template. */
function weekChart(weeks, templates) {
  const W = 960;
  const H = 200;
  const PAD = 24;
  const max = Math.max(1, ...weeks.map((w) => sum(w.counts)));
  const step = (W - PAD) / weeks.length;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H + PAD}`, class: 'dash-weeks', role: 'img' });
  svg.setAttribute('aria-label', `${plural(weeks.reduce((n, w) => n + sum(w.counts), 0), 'demo')} made in the last ${plural(weeks.length, 'week')}`);
  weeks.forEach((w, i) => {
    let y = H;
    const x = PAD + i * step + step * 0.15;
    templates.forEach((t, s) => {
      const n = w.counts.get(t) || 0;
      if (!n) return;
      const h = (n / max) * (H - 12);
      y -= h;
      const rect = svgEl('rect', {
        x, y, width: step * 0.7, height: h, rx: 3, class: `dash-series-${s % 5}`,
      });
      rect.append(svgEl('title', {}, `${t}: ${n}`));
      svg.append(rect);
    });
    if (sum(w.counts)) svg.append(svgEl('text', { x: x + step * 0.35, y: y - 4, class: 'dash-axis' }, String(sum(w.counts))));
    if (weeks.length <= 8 || i % 2 === (weeks.length - 1) % 2) {
      const label = new Date(w.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
      svg.append(svgEl('text', { x: x + step * 0.35, y: H + 16, class: 'dash-axis' }, label));
    }
  });
  svg.append(svgEl('line', {
    x1: PAD, x2: W, y1: H, y2: H, class: 'dash-baseline',
  }));
  return svg;
}

function legend(templates) {
  const ul = el('ul', { class: 'dash-legend' });
  templates.forEach((t, s) => {
    const li = el('li');
    li.append(el('span', { class: `dash-swatch dash-series-${s % 5}`, 'aria-hidden': 'true' }), t);
    ul.append(li);
  });
  return ul;
}

/** Draws the dashboard into `root` from summarize()'s result. */
export function renderDashboard(root, s) {
  const names = s.templates.map(([t]) => t);
  const seriesOf = (t) => Math.max(0, names.indexOf(t)) % 5;

  const stats = el('div', { class: 'dash-stats' });
  stats.append(
    stat(s.totals.created, 'demos made'),
    stat(s.totals.live, 'live demos', '', 'dash-live'),
    stat(s.totals.people, 'people cloning', `${s.totals.adobePeople} Adobe · ${s.totals.external} external`),
    stat(s.totals.external, 'external people cloning', `${plural(s.totals.partnerEntries, 'entry', 'entries')} on the partners list`),
  );

  const timeline = card('Demos made per week', weekChart(s.weeks, names), legend(names));
  timeline.classList.add('dash-wide');

  const customers = s.customers.length
    ? card('Customer URLs', bars(s.customers, () => 0, { url: true }), el('p', { class: 'admin-meta' }, `${plural(s.customerCount, 'customer URL')} in all`))
    : card('Customer URLs', el('p', { class: 'admin-meta' }, 'No demo named a customer yet.'));

  const people = card(
    'Who clones',
    bars(s.requesters),
    el('p', { class: 'admin-meta' }, `Adobe: ${plural(s.audience.adobe, 'demo')} · external: ${plural(s.audience.external, 'demo')}`),
  );

  const latest = card('Latest demos');
  if (s.latest.length) {
    const ul = el('ul', { class: 'dash-list' });
    s.latest.forEach((r) => {
      const li = el('li');
      // its preview, when the name is a plain site name
      const name = /^[a-z0-9-]+$/i.test(r.site)
        ? el('a', { href: `https://main--${lower(r.site)}--scdemos.aem.page/`, target: '_blank', rel: 'noopener' }, r.site)
        : el('strong', {}, r.site);
      li.append(
        name,
        el('span', { class: 'admin-meta' }, ` ${lower(r.requester)} · ${new Date(r.date).toLocaleDateString()}`),
      );
      ul.append(li);
    });
    latest.append(ul);
  } else latest.append(el('p', { class: 'admin-meta' }, 'No live demos.'));

  const grid = el('div', { class: 'dash-grid' });
  grid.append(timeline, customers, people, card('Templates used', bars(s.templates, seriesOf)), latest);
  root.replaceChildren(stats, grid);
}
