#!/usr/bin/env node
/*
 * customer-demo: content-model linter (P3 read the contract, P4 content parity, P6/P7 decisions).
 * Reads the site's pages, nav, footer and form sheets and checks them against block contracts
 * and the base manifest. Exit 1 on any FAIL.
 *
 *   node lint-content.mjs --site <slug> [--org scdemos] [--preview] [--pages "/a,/b" | --scope "/a,/b"] [--original https://customer.com] [--json]
 *   node lint-content.mjs --self-test
 *
 * --preview lints aem.page (run it after bulk preview, before publish); the default is aem.live.
 * Checks include hotlink-images, form-sheet-host, meta-description, meta-image and meta-sitewide.
 */
import {
  MANIFEST, Report, parseArgs, origins, get, getJson, sheetRows, blocksIn, sectionStyles,
  hrefs, internalPath, discoverPages, plainPages, text, childDivs, chromePaths,
} from './lib/site.mjs';

const knownVariants = Object.fromEntries(Object.entries(MANIFEST.blocks).map(([name, b]) => [
  name, new Set((b.variants || []).flatMap((v) => v.split(/\s+/))),
]));
const knownStyles = new Set(Object.keys(MANIFEST.sectionStyles).filter((k) => !k.startsWith('$')));
const markers = MANIFEST.baseContentMarkers?.markers || [];
const OPTION_TYPES = new Set(['checkbox', 'radio', 'select']);

/* ---------- pure rules ---------- */

/** Image sources must resolve to this site, local preview or this site's DA media. */
export function lintHotlinkImages(page, html, o, org, site) {
  const hosts = [new URL(o.live).host, new URL(o.page).host];
  const bad = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => (m[0].match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find((v) => v !== undefined))
    .filter(Boolean).filter((src) => {
      try {
        const u = new URL(src.replace(/&amp;/g, '&'), new URL(page, o.live));
        return !hosts.includes(u.host) && u.hostname !== 'localhost'
          && !(u.hostname === 'content.da.live' && u.pathname.startsWith(`/${org}/${site}/`));
      } catch { return true; }
    });
  return bad.length
    ? [['FAIL', 'lint:hotlink-images', 'P4', `${page}: external image sources: ${bad.join(', ')}; import the images into this site's media`, "images hotlinked from the customer's CDN"]]
    : [];
}

/** Form sheet links must not point back to another host. */
export function lintFormSheetHost(page, html, o) {
  const hosts = [new URL(o.live).host, new URL(o.page).host];
  const bad = blocksIn(html).filter((b) => b.name === 'form').flatMap((b) => b.rows.flat().flatMap(hrefs))
    .filter((href) => {
      try {
        const u = new URL(href, o.live);
        return u.pathname.endsWith('.json') && !hosts.includes(u.host) && u.hostname !== 'localhost';
      } catch { return false; }
    });
  return bad.length
    ? [['FAIL', 'lint:form-sheet-host', 'P3', `${page}: form sheet links point to another host: ${bad.join(', ')}; use a site-relative /forms/x.json link`, 'form sheet points at the original site']]
    : [];
}

/** The same non-page-specific metadata on every scoped page belongs in metadata.json. */
export function lintMetaSitewide(plainByPage) {
  const pages = Object.entries(plainByPage);
  if (pages.length < 3) return [];
  const perPage = pages.map(([, html]) => {
    const entries = [...html.matchAll(/<div\b[^>]*class="metadata(?:\s[^"]*)?"[^>]*>/g)].flatMap((m) => {
      const inner = childDivs(html.slice(m.index))[0] || '';
      return childDivs(inner).map((row) => {
        const [key, value = ''] = childDivs(row).map(text);
        return [(key || '').toLowerCase(), value];
      });
    });
    return Object.fromEntries(entries);
  });
  const pageKeys = new Set(['title', 'description', 'image', 'keywords', 'template', 'tags']);
  return Object.entries(perPage[0]).filter(([key, value]) => key && !pageKeys.has(key)
    && perPage.every((meta) => meta[key] === value))
    .map(([key, value]) => ['WARN', 'lint:meta-sitewide', 'P7', `${key} = "${value}" is inline on all ${pages.length} scoped pages; set it once in metadata.json`]);
}

/** Rules for one page's plain html → findings. */
export function lintPage(page, html, ctx = {}) {
  const out = [];
  const blocks = blocksIn(html);
  blocks.forEach((b) => {
    if (b.name === 'tabs') out.push(['FAIL', 'lint:tabs-model', 'P3', `${page}: "tabs" authored as a block table; the base tabs block is section-driven (Tab Id / Tab title section metadata). Use cards panel for tiles`, 'tabs misuse']);
    if (b.name === 'faq' && !ctx.faqIndex) out.push(['FAIL', 'lint:faq-index', 'P3', `${page}: faq block reads /faq-index.json, which doesn't exist. Use an accordion-style construct or create the index`, 'faq 404']);
    if (b.name === 'journey-map') out.push(['WARN', 'lint:journey-map', 'P3', `${page}: journey-map is a gated checklist, not a timeline (use table striped for timelines)`, 'journey-map misuse']);
    if (!knownVariants[b.name]) {
      out.push(['WARN', 'lint:unknown-block', 'P7', `${page}: block "${b.name}" isn't in demo-manifest.json; record it (level, content model, baseCandidate)`]);
    } else {
      const unknown = b.variants.filter((v) => !knownVariants[b.name].has(v) && !/^(columns-\d|embed-)/.test(v));
      if (unknown.length) out.push(['WARN', 'lint:unknown-variant', 'P7', `${page}: ${b.name} variant(s) ${unknown.join(', ')} not in the manifest (typo, or record it)`]);
    }
    if (!b.rows.length) out.push(['FAIL', 'lint:empty-block', 'P4', `${page}: ${b.name} block has no rows`]);
  });
  sectionStyles(html).filter((s) => !knownStyles.has(s)).forEach((s) => out.push(['WARN', 'lint:unknown-style', 'P7', `${page}: section style "${s}" isn't in the manifest (typo, or record it)`]));
  const h1 = (html.match(/<h1\b/g) || []).length;
  if (!h1) out.push(['FAIL', 'lint:h1', 'P4', `${page}: no H1`]);
  if (h1 > 1) out.push(['WARN', 'lint:h1', 'P4', `${page}: ${h1} H1s`]);
  const body = text(html);
  markers.filter((mk) => body.toLowerCase().includes(mk.toLowerCase())).forEach((mk) => out.push(['FAIL', 'lint:base-leftover', 'P6', `${page}: base content "${mk}" leaked into the customer site`, 'base content inherited']));
  if (ctx.originalHost) {
    const toOriginal = hrefs(html).filter((h) => { try { return new URL(h).host === ctx.originalHost; } catch { return false; } });
    if (toOriginal.length) out.push(['WARN', 'lint:links-to-original', 'P4', `${page}: ${toOriginal.length} link(s) to the original site (map them to demo pages): ${toOriginal.slice(0, 3).join(', ')}`]);
  }
  return out;
}

/**
 * The 404 fragment (/fragments/404) is kept through the base backup, so it still carries the base's
 * copy and links until it's rewritten from the customer's own not-found page (F2).
 */
export function lintNotFound(html, ctx = {}) {
  const out = [];
  const body = text(html).toLowerCase();
  const leaked = markers.filter((mk) => body.includes(mk.toLowerCase()));
  if (leaked.length) out.push(['FAIL', 'lint:404-base', 'P6', `/fragments/404 still has base copy ("${leaked[0]}"): rewrite it from the customer's own 404 page (text, links, image)`, 'base 404 shipped']);
  if (ctx.brokenLinks?.length) out.push(['FAIL', 'lint:404-links', 'P1', `/fragments/404 links to pages that don't exist: ${ctx.brokenLinks.join(', ')}`]);
  return out;
}

/**
 * The nav's brand section (section 2 with an announcement bar, else section 1) holds the home link
 * with the logo icon (`:logo:` → /icons/logo.svg). If it's empty, rendering drops it and the menu
 * moves into its place, so the header shows a menu link (e.g. a product name) instead of the brand.
 */
export function lintNavBrand(html) {
  const sections = childDivs(html).filter((s) => text(s) || /<img|class="icon /.test(s));
  const brand = sections.length >= 4 ? sections[1] : sections[0];
  if (!brand || /<ul\b/.test(brand)) return [['FAIL', 'lint:nav-brand', 'P6', 'nav has no brand section (empty, or the menu sits in its place): add a first section with the home link holding :logo:', 'header shows a menu link instead of the logo']];
  const out = [];
  if (!/class="icon icon-[a-z0-9-]+"/.test(brand)) out.push(['FAIL', 'lint:nav-brand', 'P6', "nav brand section has no logo icon: put :logo: in the home link and the customer's logo in icons/logo.svg", 'no logo in the header']);
  if (!/<a\b/.test(brand)) out.push(['WARN', 'lint:nav-brand-link', 'P6', 'nav brand section has no home link']);
  return out;
}

/** Nav/footer fragments must not carry metadata tables (they render inside the chrome). */
export function lintChrome(name, html) {
  return /<div class="(metadata|section-metadata)"/.test(html)
    ? [['FAIL', 'lint:chrome-metadata', 'P3', `/${name} contains a metadata table; it renders inside the ${name}. Move page metadata to metadata.json`, 'nav metadata leak']]
    : [];
}

/** One form sheet → findings. */
export function lintFormSheet(sheetPath, rows) {
  const out = [];
  rows.forEach((r) => {
    const type = String(r.type || '').toLowerCase();
    const opts = String(r.options || '');
    if (OPTION_TYPES.has(type) && opts.includes(',') && !opts.includes('|')) {
      const parts = opts.split(',').map((x) => x.trim());
      const sentence = parts.some((x) => /^[a-z]/.test(x)) || type === 'checkbox';
      out.push([sentence ? 'FAIL' : 'WARN', 'lint:form-options', 'P3', `${sheetPath} ${r.field}: options split on commas into ${parts.length} choices. Use | between options (end one comma-containing option with |)`, 'consent split into 3 checkboxes']);
    }
    const req = String(r.required ?? '').trim();
    if (req && !/^(true|false)$/i.test(req)) out.push(['WARN', 'lint:form-required', 'P3', `${sheetPath} ${r.field}: required="${req}" isn't TRUE/FALSE`]);
    if (r.field && /\s/.test(r.field)) out.push(['WARN', 'lint:form-field-name', 'P3', `${sheetPath}: field "${r.field}" has spaces (becomes a camel-cased payload key)`]);
  });
  return out;
}

/** Page metadata (rendered meta tags) → findings. */
function renderedMetas(html) {
  return Object.fromEntries([...html.matchAll(/<meta\s+(?:name|property)="([^"]+)"\s+content="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

export function lintMeta(page, metas) {
  const out = Object.entries(metas)
    .filter(([k, v]) => /^campaign-/.test(k) && /\/index\/?$/.test(v))
    .map(([k, v]) => ['FAIL', 'lint:campaign-index', 'P1', `${page}: ${k} = ${v}; a DA doc named index is served at the folder URL (use ${v.replace(/index\/?$/, '')})`, 'campaign 404']);
  if (!String(metas.description || '').trim()) out.push(['WARN', 'lint:meta-description', 'P4', `${page}: description is missing or empty (set page metadata)`]);
  const image = String(metas['og:image'] || '').trim();
  if (!image || /(?:^|\/)default-meta-image\.png(?:[?#].*)?$/i.test(image)) out.push(['WARN', 'lint:meta-image', 'P4', `${page}: og:image is missing or still default-meta-image.png (set a branded share image)`]);
  return out;
}

/**
 * Repeated content (P7): the same section written inline on 2+ pages must be one fragment under
 * /fragments/ (fragment block on each page), so an author edits it once. Short sections are ignored.
 */
export function lintRepeats(plainByPage) {
  const seen = new Map();
  Object.entries(plainByPage).forEach(([page, html]) => childDivs(html).forEach((sec) => {
    const key = text(sec.replace(/<div class="section-metadata">[\s\S]*$/, '')).toLowerCase();
    if (key.length < 80) return;
    if (!seen.has(key)) seen.set(key, new Set());
    seen.get(key).add(page);
  }));
  return [...seen.entries()].filter(([, pages]) => pages.size > 1).map(([key, pages]) => ['FAIL', 'lint:repeat-inline', 'P7',
    `same section inline on ${[...pages].join(', ')}: "${key.slice(0, 60)}…" → make it /fragments/<name> and use a fragment block`, 'duplicated content']);
}

/* ---------- self-test (P9) ---------- */

function selfTest() {
  const page = (inner, h1 = '<h1>T</h1>') => `<div>${h1}${inner}</div>`;
  const o = origins('sample', 'org');
  const form = (href) => page(`<div class="form"><div><div><a href="${href}">sheet</a></div></div></div>`);
  const metadata = (value) => page(`<div class="metadata"><div><div>Color-Scheme</div><div>${value}</div></div><div><div>Title</div><div>Shared title</div></div></div>`);
  const cases = [
    ['tabs table', lintPage('/p', page('<div class="tabs"><div><div>A</div><div>B</div></div></div>')), true],
    ['faq no index', lintPage('/p', page('<div class="faq"><div><div>Q</div></div></div>'), { faqIndex: false }), true],
    ['no h1', lintPage('/p', page('<p>x</p>', '')), true],
    ['base leftover', lintPage('/p', page('<p>Welcome to diyFIRE</p>')), true],
    ['clean page', lintPage('/p', page('<div class="cards panel"><div><div>A</div></div></div>')), false],
    ['404 base copy', lintNotFound('<div><h1>This page took a different path.</h1><p><a href="/en/">Go to Frescopa home</a></p></div>'), true],
    ['404 broken link', lintNotFound('<div><h1>Not found</h1></div>', { brokenLinks: ['/en/support (404)'] }), true],
    ['404 customer copy', lintNotFound('<div><h1>Sorry, we can\'t find that page</h1><p><a href="/en/">Back to home</a></p></div>'), false],
    ['nav brand empty', lintNavBrand('<div></div><div><ul><li><a href="/x">RAVAL</a></li></ul></div><div><ul><li><a href="/f">FAQs</a></li></ul></div>'), true],
    ['nav brand no logo', lintNavBrand('<div><p><a href="/">Acme</a></p></div><div><ul><li>a</li></ul></div><div><p>t</p></div>'), true],
    ['nav brand ok', lintNavBrand('<div><p>Sale</p></div><div><p><a href="/"><span class="icon icon-logo"></span></a></p></div><div><ul><li>a</li></ul></div><div><p>t</p></div>'), false],
    ['nav metadata', lintChrome('nav', '<div><div class="metadata"><div><div>Robots</div></div></div></div>'), true],
    ['nav clean', lintChrome('nav', '<div><ul><li>a</li></ul></div>'), false],
    ['consent split', lintFormSheet('/forms/x.json', [{ field: 'Consent', type: 'checkbox', options: 'By submitting, I consent' }]), true],
    ['pipes ok', lintFormSheet('/forms/x.json', [{ field: 'Consent', type: 'checkbox', options: 'By submitting, I consent|' }]), false],
    ['campaign index', lintMeta('/', { 'campaign-x': '/campaigns/x/index' }), true],
    ['campaign folder', lintMeta('/', { 'campaign-x': '/campaigns/x/' }), false],
    ['hotlinked image', lintHotlinkImages('/p', page('<img src="https://cdn.example.com/hero.jpg">'), o, 'org', 'sample'), true],
    ['owned images', lintHotlinkImages('/p', page(`<img src="./media_123.jpeg"><img src="${o.page}/media_456.webp"><img src="${o.live}/media_789.png"><img src="http://localhost:3000/media_1.png"><img src="https://content.da.live/org/sample/.p/hero.jpg">`), o, 'org', 'sample'), false],
    ['data-src ignored', lintHotlinkImages('/p', page('<img data-src="https://cdn.example.com/hero.jpg" src="./media_123.jpeg">'), o, 'org', 'sample'), false],
    ['protocol-relative image', lintHotlinkImages('/p', page('<img src="//cdn.example.com/hero.jpg">'), o, 'org', 'sample'), true],
    ['other DA site image', lintHotlinkImages('/p', page('<img src="https://content.da.live/org/sample-other/hero.jpg">'), o, 'org', 'sample'), true],
    ['external form sheet', lintFormSheetHost('/p', form('https://www.example.com/forms/x.json'), o), true],
    ['relative form sheet', lintFormSheetHost('/p', form('/forms/x.json'), o), false],
    ['external sheet query', lintFormSheetHost('/p', form('//www.example.com/forms/x.json?sheet=data'), o), true],
    ['missing description', lintMeta('/', { 'og:image': '/media_123.png' }), false, ['WARN', 'lint:meta-description']],
    ['empty description', lintMeta('/', { description: ' ', 'og:image': '/media_123.png' }), false, ['WARN', 'lint:meta-description']],
    ['missing meta image', lintMeta('/', { description: 'A page' }), false, ['WARN', 'lint:meta-image']],
    ['base meta image', lintMeta('/', { description: 'A page', 'og:image': `${o.live}/default-meta-image.png` }), false, ['WARN', 'lint:meta-image']],
    ['meta complete', lintMeta('/', { description: 'A page', 'og:image': '/media_123.png' }), false, ['NONE', 'lint:meta-image']],
    ['meta description clean', lintMeta('/', { description: 'A page', 'og:image': '/media_123.png' }), false, ['NONE', 'lint:meta-description']],
    ['og property parsed', lintMeta('/', renderedMetas('<meta name="description" content="A page"><meta property="og:image" content="/media_123.png">')), false, ['NONE', 'lint:meta-image']],
    ['sitewide metadata', lintMetaSitewide({ '/a': metadata('light'), '/b': metadata('light'), '/c': metadata('light') }), false, ['WARN', 'lint:meta-sitewide']],
    ['varying metadata', lintMetaSitewide({ '/a': metadata('light'), '/b': metadata('dark'), '/c': metadata('light') }), false, ['NONE', 'lint:meta-sitewide']],
    ['two-page metadata', lintMetaSitewide({ '/a': metadata('light'), '/b': metadata('light') }), false, ['NONE', 'lint:meta-sitewide']],
    ['repeat inline', lintRepeats({ '/a': `<div><p>${'Talk to our institutional team about your goals today. '.repeat(2)}</p></div>`, '/b': `<div><p>${'Talk to our institutional team about your goals today. '.repeat(2)}</p></div>` }), true],
    ['repeat as fragment', lintRepeats({ '/a': '<div><div class="fragment"><div><div><a href="/fragments/cta">/fragments/cta</a></div></div></div></div>', '/b': '<div><div class="fragment"><div><div><a href="/fragments/cta">/fragments/cta</a></div></div></div></div>' }), false],
  ];
  let bad = 0;
  cases.forEach(([name, results, expectFail, expected]) => {
    const failed = results.some((r) => r[0] === 'FAIL');
    const matched = !expected || (expected[0] === 'NONE'
      ? !results.some((r) => r[1] === expected[1])
      : results.some((r) => r[0] === expected[0] && r[1] === expected[1]));
    const ok = failed === expectFail && matched;
    if (!ok) bad += 1;
    console.log(`${ok ? 'ok  ' : 'BAD '} ${name.padEnd(18)} expected ${expectFail ? 'FAIL' : 'no FAIL'}, got ${failed ? 'FAIL' : 'no FAIL'}${expected ? ` (${expected.join(' ')})` : ''}`);
  });
  console.log(bad ? `\n${bad} self-test case(s) wrong` : `\nall ${cases.length} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

/* ---------- run ---------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args['self-test']) selfTest();
  if (!args.site) {
    console.error('usage: node lint-content.mjs --site <slug> [--preview] [--original <url>] | --self-test');
    process.exit(2);
  }
  const org = args.org || 'scdemos';
  const o0 = origins(args.site, org);
  const o = args.preview ? { live: o0.page, page: o0.page } : o0;
  const rep = new Report(`lint-content ${org}/${args.site}${args.preview ? ' (preview)' : ''}`);
  rep.strict = args.strict === 'true';
  const push = (list) => list.forEach(([s, id, p, d, g]) => rep.add(s, id, p, d, g));

  const faqIndex = (await get(`${o.live}/faq-index.json`, { method: 'HEAD' })).ok;
  const originalHost = args.original ? new URL(args.original.startsWith('http') ? args.original : `https://${args.original}`).host : null;
  const list = (v) => (v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const pages = await discoverPages(o, list(args.pages), list(args.scope));
  const plain = await plainPages(o, pages);

  const before = rep.items.length;
  const linted = Object.entries(plain).filter(([p, r]) => {
    if (!r.ok) push([['FAIL', 'lint:unavailable', 'P1', `${p}: ${r.status || r.error} (not previewed/published, so it can't be linted)`]]);
    return r.ok;
  });
  if (!linted.length) push([['FAIL', 'lint:no-pages', 'P1', 'no page could be loaded: nothing was linted']]);
  linted.forEach(([p, r]) => push(lintPage(p, r.body, { faqIndex, originalHost })));
  linted.forEach(([p, r]) => {
    push(lintHotlinkImages(p, r.body, o0, org, args.site));
    push(lintFormSheetHost(p, r.body, o0));
  });
  push(lintRepeats(Object.fromEntries(linted.map(([p, r]) => [p, r.body]))));
  push(lintMetaSitewide(Object.fromEntries(linted.map(([p, r]) => [p, r.body]))));

  const cp = await chromePaths(o, pages[0] || '/');
  const chrome = await Promise.all(['nav', 'footer'].map(async (n) => [n, cp[n], await get(`${o.live}${cp[n]}.plain.html`)]));
  chrome.forEach(([n, p, r]) => push(r.ok ? lintChrome(n, r.body) : [['WARN', 'lint:chrome', 'P2', `${p} (${n}) not available (${r.status})`]]));
  const navDoc = chrome.find(([n]) => n === 'nav')[2];
  if (navDoc.ok) push(lintNavBrand(navDoc.body));
  const nf = await get(`${o.live}${cp.notFound}.plain.html`);
  if (nf.ok) {
    const targets = [...new Set(hrefs(nf.body).map((h) => internalPath(h, o)).filter(Boolean))];
    const res = await Promise.all(targets.map(async (p) => [p, (await get(`${o.live}${p}`, { method: 'HEAD' })).status]));
    push(lintNotFound(nf.body, { brokenLinks: res.filter(([, s]) => s >= 400 || s === 0).map(([p, s]) => `${p} (${s})`) }));
  } else push([['WARN', 'lint:404', 'P1', `${cp.notFound} not available (${nf.status}): the 404 page shows only its title`]]);

  const sheets = new Set();
  Object.entries(plain).forEach(([, r]) => blocksIn(r.body).filter((b) => b.name === 'form').forEach((b) => b.rows.flat().flatMap(hrefs).map((h) => internalPath(h, o)).filter((x) => x?.endsWith('.json')).forEach((x) => sheets.add(x))));
  await Promise.all([...sheets].map(async (s) => {
    const r = await getJson(`${o.live}${s}`);
    push(r.json ? lintFormSheet(s, sheetRows(r.json)) : [['WARN', 'lint:form-sheet', 'P1', `${s} not reachable (${r.status})`]]);
  }));

  await Promise.all(pages.map(async (p) => {
    const r = await get(`${o.live}${p}`);
    push(lintMeta(p, renderedMetas(r.body)));
  }));

  if (!rep.items.slice(before).some((x) => x.status === 'FAIL' || x.status === 'WARN')) rep.pass('lint', 'P3', `${pages.length} pages, nav, footer and ${sheets.size} form sheet(s) clean`);
  else rep.pass('lint:scanned', 'P3', `${pages.length} pages, nav, footer, ${sheets.size} form sheet(s) scanned`);
  process.exit(rep.print(args.json === 'true'));
}

main();
