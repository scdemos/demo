#!/usr/bin/env node
/*
 * customer-demo: fidelity report.
 *
 *   node compare.mjs --original <captureDir> --demo <captureDir> --out fidelity.html [--map "/a=/b,..."] [--waivers waivers.json]
 *                    [--final --review review.json] [--allow "phrase,phrase"] [--scope "/,/about"] [--json results.json] [--base-media base-media.json]
 *                    [--font-map "customer font=open font,..."] [--not-found "/missing"]
 *   node compare.mjs --self-test     # negative tests: each check FAILs on a broken demo, PASSes on a faithful one
 *
 * Reads page.json from both captures (see capture.mjs), aligns pages by slug (or --map), and writes
 * an HTML report with side-by-side screenshots, a section-by-section inventory table and an
 * automatic verdict per check. Exit code 1 when any page FAILs, so agents can loop until it passes.
 *
 * Checks (per page):
 *  - chrome: header item coverage, side rail present when original has one, footer link coverage
 *  - sections: demo keeps at least 50% of the original's section count (originals nest arbitrarily)
 *  - content: every original heading text is present on the demo page (normalized)
 *  - chrome: no original header item or footer link missing
 *  - interactions: visible forms/inputs not lower than the original; visible CTAs ≥ 80%
 *  - media: images ≥ 90% of the original; text: visible copy ≥ 80% of the original
 *  - waivers: a failing check passes only with an explicit reason in --waivers (listed in the output);
 *    the fidelity checks (F1-F5) can only be waived by the SC: the reason must start with 'SC:'
 *  - color scheme / readability: declared scheme honored; no text below 3:1 against what is painted under it
 *  - health: no console/network errors on the demo
 *  - header layout: height (±25%), rows (utility bar / sub-nav), logo placement, sticky, mega menu
 *  - carousels: every original carousel/slider is a carousel on the demo too
 *  - layout: per section (matched by heading), same alignment (centered/start), tone (dark/light),
 *    full bleed, columns (±1) and text width (±20 points)
 *  - provenance: demo copy comes from the original site (any captured page); invented text blocks
 *    fail (allowed: --allow phrases, "illustration only" notes)
 *  - functionality (captures made with --interact): what responds on the original must respond on
 *    the demo: header menus reveal ≥ 80% as many links, the mobile menu opens, carousels advance,
 *    tabs switch, accordions expand
 *  - brand look: body and heading fonts (a base demo font is named as such), text, link, header and CTA
 *    colours (ΔE ≤ 12), CTA fill/outline, corners and text-transform, H1 weight/transform, logo proportions
 *  - media source (--base-media base-media.json, written by parity.mjs): no base demo stock images (DA media
 *    hash), no images hotlinked from the customer's host, none served from the base demo
 *  - review (--final): every page has a by-eye verdict in review.json; a template is written next to
 *    the report. The verdict says what was compared ("header, hero, 3 cards, footer match at 1440").
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.argv.includes('--self-test')) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-'));
  const sec = (o = {}) => ({
    box: { y: 0, h: 400 }, bg: 'rgb(255, 255, 255)', tone: 'light', bleed: false, layout: { align: 'start', left: 10, width: 60 }, carousel: false,
    headings: ['H2: Global investment capabilities'], texts: ['We manage assets for institutions around the world with a disciplined approach.'],
    textChars: 300, links: 2, buttons: 1, images: 1, forms: 0, inputs: [], columns: 2, ...o,
  });
  const BRAND = {
    bodyFont: 'customer sans', headingFont: 'customer serif', h1Font: 'customer serif', h1Weight: 700, h1Transform: 'none', text: 'rgb(20, 20, 20)', link: 'rgb(0, 90, 160)', headerBg: 'rgb(255, 255, 255)',
    cta: { bg: 'rgb(0, 90, 160)', color: 'rgb(255, 255, 255)', border: null, radius: 0, height: 44, transform: 'uppercase', font: 'customer sans' },
    images: ['demo.example/media_1111111111111111111111111.jpg'], logo: { w: 120, h: 40, src: 'inline-svg' },
  };
  fs.writeFileSync(path.join(tmp, 'base-media.json'), JSON.stringify(['ba5eba5eba5eba5eba5eba5eba5e']));
  const pageOf = (o = {}) => ({
    header: { box: { h: 80 }, rows: 2, sticky: false, logo: { h: 50, centered: false }, hiddenLinks: 20, items: ['Capabilities', 'Insights'] },
    footer: { links: ['Privacy'], texts: [] }, sections: [sec()], status: 200, errors: [], url: 'https://www.customer.com/', brand: BRAND, ...o,
  });
  const write = (dir, page) => { fs.mkdirSync(path.join(tmp, dir, 'home'), { recursive: true }); fs.writeFileSync(path.join(tmp, dir, 'home', 'page.json'), JSON.stringify(page)); };
  write('orig', pageOf({ sections: [sec({ carousel: true })], interactions: { menus: { revealed: 12 }, carousel: { advances: true }, mobile: { hasButton: true, revealed: 8 } } }));
  const originalPage = JSON.parse(fs.readFileSync(path.join(tmp, 'orig/home/page.json'), 'utf8'));
  originalPage.interactions = { ...originalPage.interactions, tabs: null, accordion: null };
  const faithful = pageOf({ sections: [sec({ carousel: true })], interactions: originalPage.interactions });
  const cases = [
    ['faithful demo', pageOf({ sections: [sec({ carousel: true })], interactions: { menus: { revealed: 11 }, carousel: { advances: true }, mobile: { hasButton: true, revealed: 9 } } }), null],
    ['header: 1 row, no mega menu, taller', pageOf({ header: { box: { h: 140 }, rows: 1, sticky: false, logo: { h: 50, centered: false }, hiddenLinks: 0, items: ['Capabilities', 'Insights'] }, sections: [sec({ carousel: true })] }), 'header layout'],
    ['carousel dropped', pageOf(), 'carousels'],
    ['section centered on a dark band', pageOf({ sections: [sec({ carousel: true, tone: 'dark', layout: { align: 'center', left: 20, width: 60 } })] }), 'layout'],
    ['dead carousel + mobile menu', pageOf({ sections: [sec({ carousel: true })], interactions: { carousel: { advances: false }, mobile: { hasButton: true, revealed: 0 } } }), 'functionality'],
    ['color(srgb) red vs blue', pageOf({ sections: [sec({ carousel: true })], brand: { ...BRAND, cta: { ...BRAND.cta, bg: 'color(srgb 0 0 1)' } } }), 'brand look', { original: pageOf({ sections: [sec({ carousel: true })], brand: { ...BRAND, cta: { ...BRAND.cta, bg: 'color(srgb 1 0 0)' } } }) }],
    ['color(srgb) equals rgb', pageOf({ sections: [sec({ carousel: true })], brand: { ...BRAND, link: 'color(srgb 0 0.352941 0.627451)' } }), null],
    ['base font + base CTA', pageOf({ sections: [sec({ carousel: true })], brand: { ...BRAND, bodyFont: 'montserrat', cta: { ...BRAND.cta, bg: 'rgb(214, 48, 13)', radius: 22 } } }), 'brand look'],
    ['base stock image', pageOf({ sections: [sec({ carousel: true })], brand: { ...BRAND, images: ['demo.example/media_ba5eba5eba5eba5eba5eba5eba5e.jpg?width=750'] } }), 'media source'],
    ['hotlinked image', pageOf({ sections: [sec({ carousel: true })], brand: { ...BRAND, images: ['www.customer.com/content/dam/hero.jpg'] } }), 'media source'],
    ['invented copy', pageOf({ sections: [sec({ carousel: true, texts: ['Unlock synergies with our best-in-class holistic solutions for tomorrow.', 'Our award winning team delivers outcomes that matter to you every day.'] })] }), 'provenance'],
    ['matching customer 404', { ...faithful, status: 404, title: 'Page not found', sections: [sec({ headings: ['H1: Page not found'], texts: ['The page you requested does not exist. Please return to our homepage.'] })] }, null, { original: { ...originalPage, status: 404, title: 'Page not found', sections: [sec({ headings: ['H1: Page not found'], texts: ['The page you requested does not exist. Please return to our homepage.'] })] } }],
    ['base 404 copy', { ...faithful, status: 404, title: 'Not found', sections: [sec({ headings: ['H1: Oops! Something went wrong'], texts: ['Our base demonstration page is unavailable. Explore this demo instead.'] })] }, 'headings', { original: { ...originalPage, status: 404, title: 'Page not found', sections: [sec({ headings: ['H1: The page you requested was not found'] })] } }],
    ['404 status mismatch', { ...faithful, status: 200 }, 'not found page', { original: { ...originalPage, status: 404 } }],
    ['demo-only 404', { ...faithful, status: 404 }, 'not found page'],
    ['404 status unverified', { ...faithful, status: undefined }, 'not found page', { flags: ['--not-found', '/'] }],
    ['Japanese soft 404', { ...faithful, status: 200, title: 'ようこそ' }, 'not found page', { original: { ...originalPage, status: 200, title: 'ページが見つかりません' }, flags: ['--not-found', '/'] }],
    ['source redirects home, demo 200', { ...faithful, status: 200 }, 'not found page', { original: { ...originalPage, status: 200, finalUrl: 'https://www.customer.com/' }, flags: ['--not-found', '/'] }],
    ['source redirects home: content skipped', { ...faithful, status: 404, title: 'Page not found', sections: [sec({ headings: ['H1: Different homepage'], texts: ['Different home copy that should not be compared as a customer 404.'] })] }, null, { original: { ...originalPage, status: 200, finalUrl: 'https://www.customer.com/' }, flags: ['--not-found', '/'] }],
    ['original probe error', { ...faithful }, 'functionality', { original: { ...originalPage, interactions: { error: 'timeout' } }, detail: 'unverified' }],
    ['demo probe error', { ...faithful, interactions: { error: 'timeout' } }, 'functionality', { detail: 'unverified' }],
    ...['menus', 'mobile', 'carousel', 'tabs', 'accordion'].map((probe) => [`${probe} probe error`, { ...faithful, interactions: { ...faithful.interactions, [probe]: { error: 'timeout' } } }, 'functionality', { detail: 'unverified' }]),
    ['missing final menu probe', { ...faithful, interactions: { ...faithful.interactions, menus: undefined } }, 'functionality', { flags: ['--final'], original: { ...originalPage, interactions: { ...originalPage.interactions, menus: { revealed: 0 } } }, detail: 'unverified' }],
    ['null demo probe in final', { ...faithful, interactions: { ...faithful.interactions, carousel: null } }, 'functionality', { flags: ['--final'], detail: 'unverified' }],
    ['missing final interactions', { ...faithful, interactions: undefined }, 'functionality', { flags: ['--final'], detail: 'unverified' }],
    ['missing original final interactions', faithful, 'functionality', { original: { ...originalPage, interactions: undefined }, flags: ['--final'], detail: 'unverified' }],
    ['Japanese heading dropped', { ...faithful, sections: [sec({ carousel: true, headings: ['H2: 最新情報'] })] }, 'headings', { original: { ...originalPage, sections: [sec({ carousel: true, headings: ['H2: 投資戦略'] })] } }],
    ['Japanese invented copy', { ...faithful, sections: [sec({ carousel: true, texts: ['未来の可能性を最大化する革新的な金融サービスをご提供します'] })] }, 'provenance', { original: { ...originalPage, sections: [sec({ carousel: true, texts: ['世界中の機関投資家の資産を規律ある手法で運用しています'] })] } }],
    ['accented heading altered', { ...faithful, sections: [sec({ carousel: true, headings: ['H2: Caf ber Gr e'] })] }, 'headings', { original: { ...originalPage, sections: [sec({ carousel: true, headings: ['H2: Café über Größe'] })] } }],
    ['accented invented copy', { ...faithful, sections: [sec({ carousel: true, texts: ['êâäû'] })] }, 'provenance', { original: { ...originalPage, sections: [sec({ carousel: true, texts: ['éàöü'] })] } }],
    ['path mapping', faithful, null, { flags: ['--map', '/=/renamed'], demoSlug: 'renamed' }],
    ['slug mapping', faithful, null, { flags: ['--map', 'home=renamed'], demoSlug: 'renamed' }],
    ['approved font substitute', { ...faithful, brand: { ...BRAND, bodyFont: 'open sans' } }, null, { flags: ['--font-map', 'Customer Sans=Open Sans'] }],
    ['unapproved font substitute', { ...faithful, brand: { ...BRAND, bodyFont: 'open sans' } }, 'brand look'],
    ['base font is not an approved substitute', { ...faithful, brand: { ...BRAND, bodyFont: 'montserrat' } }, 'brand look', { flags: ['--font-map', 'customer sans=montserrat'] }],
    ['base heading font is not a substitute', { ...faithful, brand: { ...BRAND, headingFont: 'eb garamond' } }, 'brand look', { flags: ['--font-map', 'customer serif=eb garamond'] }],
    ['base H1 font is not a substitute', { ...faithful, brand: { ...BRAND, h1Font: 'roboto' } }, 'brand look', { flags: ['--font-map', 'customer serif=roboto'] }],
    ['base CTA font is not a substitute', { ...faithful, brand: { ...BRAND, cta: { ...BRAND.cta, font: 'jetbrains mono' } } }, 'brand look', { flags: ['--font-map', 'customer sans=jetbrains mono'] }],
  ];
  const self = fileURLToPath(import.meta.url);
  let bad = 0;
  cases.forEach(([name, demo, mustFail, opts = {}]) => {
    fs.rmSync(path.join(tmp, 'demo'), { recursive: true, force: true });
    write('orig', opts.original || originalPage);
    write('demo', demo);
    if (opts.demoSlug) fs.renameSync(path.join(tmp, 'demo/home'), path.join(tmp, 'demo', opts.demoSlug));
    let out = '';
    let status = 0;
    const json = path.join(tmp, 'results.json');
    try { out = execFileSync(process.execPath, [self, '--original', path.join(tmp, 'orig'), '--demo', path.join(tmp, 'demo'), '--out', path.join(tmp, 'f.html'), '--base-media', path.join(tmp, 'base-media.json'), '--json', json, ...(opts.flags || [])], { encoding: 'utf8' }); } catch (e) { out = e.stdout || ''; status = e.status; }
    const failed = (out.match(/^FAIL home: (.*)$/m)?.[1] || '').split('; ').map((x) => x.replace(/ \(.*$/, ''));
    const check = JSON.parse(fs.readFileSync(json, 'utf8'))[0]?.checks.find((c) => c.name === mustFail);
    const ok = (mustFail ? status === 1 && failed.includes(mustFail) : status === 0) && (!opts.detail || check?.detail.includes(opts.detail));
    if (!ok) bad += 1;
    console.log(`${ok ? '✅' : '❌'} ${name}: ${mustFail ? `${mustFail} must FAIL` : 'must PASS'} → ${failed.filter(Boolean).join(', ') || 'pass'}`);
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(bad ? `${bad} self-test case(s) misbehave` : `all ${cases.length} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
  return acc;
}, []));
const origDir = args.original;
const demoDir = args.demo;
const outFile = args.out || 'fidelity.html';
const slugOf = (p) => (p === '/' ? 'home' : p.replace(/^\/|\/$/g, '').replace(/\//g, '_'));
const map = Object.fromEntries((args.map || '').split(',').filter(Boolean).map((m) => m.split('=').map((p) => slugOf(p.trim()))));
const notFoundPages = new Set((args['not-found'] || '').split(',').filter(Boolean).map(slugOf));
// --waivers waivers.json: { "<page slug>|*": { "<check name>": "reason" } }
const waivers = args.waivers ? JSON.parse(fs.readFileSync(args.waivers, 'utf8')) : {};
const final = 'final' in args;
const review = args.review && fs.existsSync(args.review) ? JSON.parse(fs.readFileSync(args.review, 'utf8')) : {};
const allow = ['for illustration only', 'demo content', ...(args.allow || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)];

const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/^h\d:\s*/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rel = (p) => path.relative(path.dirname(path.resolve(outFile)), path.resolve(p));

const pages = fs.readdirSync(origDir).filter((d) => fs.existsSync(path.join(origDir, d, 'page.json')));
const results = [];
// --scope: every scoped page must have been captured on both sides (a skipped page can't pass silently)
(args.scope || '').split(',').map((x) => x.trim()).filter(Boolean).map(slugOf).filter((slug) => !pages.includes(slug))
  .forEach((slug) => results.push({ slug, demoSlug: map[slug] || slug, checks: [{ name: 'page exists', ok: false, detail: 'scoped page has no original capture' }] }));

// provenance corpus: word 4-grams of every captured original page (copy may move between pages)
const cjk = (t) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(t);
const grams = (t) => {
  const n = norm(t);
  const w = n.split(' ').filter(Boolean);
  const units = cjk(n) && w.length < 4 ? Array.from(n.replace(/\s/g, '')) : w;
  const join = cjk(n) && w.length < 4 ? '' : ' ';
  return units.length < 4 ? [units.join(join)] : units.slice(0, -3).map((_, i) => units.slice(i, i + 4).join(join));
};
const corpus = new Set(pages.flatMap((slug) => {
  const o = JSON.parse(fs.readFileSync(path.join(origDir, slug, 'page.json')));
  return [...o.sections.flatMap((x) => [...(x.texts || []), ...x.headings]), ...(o.footer?.texts || [])].flatMap(grams);
}));
const whole = new Set(pages.flatMap((slug) => {
  const o = JSON.parse(fs.readFileSync(path.join(origDir, slug, 'page.json')));
  return [...o.sections.flatMap((x) => [...(x.texts || []), ...(x.labels || []), ...x.headings]), ...(o.header?.items || []), ...(o.footer?.links || [])].map(norm);
}));
const wholeText = [...whole].join(' | ');
// short text (headings, labels) must appear verbatim on the original; longer copy needs half its 4-grams
const fromOriginal = (t) => {
  const n = norm(t);
  if (!n) return false;
  if (!cjk(n) && n.split(' ').length < 6) return whole.has(n) || wholeText.includes(n);
  const g = grams(t);
  return g.filter((x) => corpus.has(x)).length / g.length >= 0.5;
};
// fidelity checks only the SC can waive (reason "SC: ..."), so the agent can't wave its own misses through
const FIDELITY = new Set(['functionality', 'text', 'media', 'buttons', 'forms & inputs', 'headings', 'header items', 'header layout', 'footer links', 'side rail', 'carousels', 'layout', 'provenance', 'section count', 'review', 'brand look', 'media source']);

const headerChecks = (o, d) => {
  const oh = o.header || {};
  const dh = d.header || {};
  const miss = [];
  if (oh.box && dh.box && Math.abs(dh.box.h - oh.box.h) > Math.max(24, oh.box.h * 0.25)) miss.push(`height ${oh.box.h} → ${dh.box.h}px`);
  if (oh.rows && dh.rows && oh.rows !== dh.rows) miss.push(`rows ${oh.rows} → ${dh.rows} (utility bar / sub-nav)`);
  if (oh.logo && !dh.logo) miss.push('logo missing');
  if (oh.logo && dh.logo && oh.logo.centered !== dh.logo.centered) miss.push(`logo ${oh.logo.centered ? 'centered' : 'left'} → ${dh.logo.centered ? 'centered' : 'left'}`);
  if (oh.logo && dh.logo && Math.abs(dh.logo.h - oh.logo.h) > Math.max(10, oh.logo.h * 0.35)) miss.push(`logo height ${oh.logo.h} → ${dh.logo.h}px`);
  if (oh.sticky !== undefined && dh.sticky !== undefined && oh.sticky !== dh.sticky) miss.push(`sticky ${oh.sticky} → ${dh.sticky}`);
  if ((oh.hiddenLinks || 0) >= 8 && (dh.hiddenLinks || 0) < oh.hiddenLinks * 0.5) miss.push(`mega menu / sub-nav links ${oh.hiddenLinks} → ${dh.hiddenLinks || 0}`);
  return miss;
};

const functionChecks = (oi, di) => {
  if (!oi || !di) return null;
  const miss = [];
  for (const [side, probes] of [['original', oi], ['demo', di]]) {
    if ('error' in probes) miss.push(`unverified: ${side} interactions (${probes.error})`);
    Object.entries(probes).forEach(([name, probe]) => { if (probe && typeof probe === 'object' && 'error' in probe) miss.push(`unverified: ${side} ${name} (${probe.error})`); });
  }
  if (final) ['menus', 'mobile', 'carousel', 'tabs', 'accordion'].forEach((name) => {
    if (!Object.hasOwn(oi, name) || !Object.hasOwn(di, name) || (oi[name] != null) !== (di[name] != null)) miss.push(`unverified: ${name} probe missing on one side`);
  });
  if ((oi.menus?.revealed || 0) >= 3 && (di.menus?.revealed || 0) < oi.menus.revealed * 0.8) miss.push(`menus reveal ${oi.menus.revealed} → ${di.menus?.revealed || 0} links`);
  if (oi.mobile?.hasButton && !(di.mobile?.hasButton && di.mobile.revealed > 0)) miss.push('mobile menu does not open');
  if (oi.carousel?.advances && !di.carousel?.advances) miss.push('carousel does not advance');
  if (oi.tabs?.switches && !di.tabs?.switches) miss.push('tabs do not switch');
  if (oi.accordion?.expands && !di.accordion?.expands) miss.push('accordion does not expand');
  return miss;
};

const layoutChecks = (o, d) => {
  const miss = [];
  o.sections.forEach((os, i) => {
    const h = os.headings.map(norm).find((x) => x.length > 3);
    if (!h || !os.layout) return;
    const ds = d.sections.find((x) => x.headings.map(norm).some((y) => y.includes(h.slice(0, 50)) || (h.includes(y) && y.length > 10)));
    if (!ds?.layout) return;
    const name = `#${i} "${h.slice(0, 30)}"`;
    if (os.layout.align !== ds.layout.align) miss.push(`${name} ${os.layout.align} → ${ds.layout.align}`);
    if (os.tone && ds.tone && os.tone !== ds.tone) miss.push(`${name} ${os.tone} → ${ds.tone} background`);
    if (os.bleed !== undefined && ds.bleed !== undefined && os.bleed !== ds.bleed) miss.push(`${name} full-bleed ${os.bleed} → ${ds.bleed}`);
    if (Math.abs(os.columns - ds.columns) > 1) miss.push(`${name} columns ${os.columns} → ${ds.columns}`);
    if (Math.abs(os.layout.width - ds.layout.width) > 20) miss.push(`${name} text width ${os.layout.width}% → ${ds.layout.width}%`);
  });
  return miss;
};

// ---- brand look: the demo must wear the customer's theme, not the base demo's ----
// rgb()/rgba() give 0–255 channels; Chromium serializes color-mix() results as color(srgb r g b), 0–1
const rgbOf = (c) => {
  const s = String(c || '').trim();
  const nums = (s.match(/-?[\d.]+(?:e-?\d+)?/gi) || []).map(Number);
  if (/^color\(\s*srgb\b/i.test(s)) return nums.slice(0, 3).map((v) => Math.round(v * 255));
  if (/^rgba?\(/i.test(s)) return nums.slice(0, 3);
  return [];
};
// CIE76 ΔE in Lab: ~2 is barely visible, > 12 reads as a different colour
const deltaE = (c1, c2) => {
  const lab = (c) => {
    const [r, g, b] = rgbOf(c).map((v) => { const s = v / 255; return s > 0.04045 ? ((s + 0.055) / 1.055) ** 2.4 : s / 12.92; });
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : (7.787 * t) + (16 / 116));
    const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
    const y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
    const z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
    return [(116 * y) - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [a, b] = [lab(c1), lab(c2)];
  return Math.round(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
};
const fam = (f) => String(f || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/(variable|vf|web|regular|pro|text|display)$/g, '');
const sameFont = (a, b) => { const [x, y] = [fam(a), fam(b)]; return !x || !y || x === y || x.includes(y) || y.includes(x); };
const BASE_FONTS = ['montserrat', 'ebgaramond', 'roboto', 'jetbrainsmono'];
const fontMap = Object.fromEntries((args['font-map'] || '').split(',').filter(Boolean).map((m) => m.split('=').map(fam)));
const brandChecks = (ob, db) => {
  if (!ob || !db) return null;
  const miss = [];
  const font = (a, b, label) => {
    const base = BASE_FONTS.includes(fam(b)) && fam(a) !== fam(b);
    if (!base && (sameFont(a, b) || (fontMap[fam(a)] && fontMap[fam(a)] === fam(b)))) return;
    miss.push(`${label} ${a} → ${b}${base ? ' (base demo font)' : ''}`);
  };
  font(ob.bodyFont, db.bodyFont, 'body font');
  font(ob.headingFont, db.headingFont, 'heading font');
  font(ob.h1Font, db.h1Font, 'H1 font');
  const color = (label, a, b, max = 12) => { if (a && b && rgbOf(a).length === 3 && rgbOf(b).length === 3 && deltaE(a, b) > max) miss.push(`${label} ${a} → ${b} (ΔE ${deltaE(a, b)})`); };
  color('text colour', ob.text, db.text);
  color('link colour', ob.link, db.link);
  color('header background', ob.headerBg, db.headerBg);
  if (ob.cta && !db.cta) miss.push('no visible CTA button');
  if (ob.cta && db.cta) {
    font(ob.cta.font, db.cta.font, 'CTA font');
    color('CTA fill', ob.cta.bg, db.cta.bg);
    if (!ob.cta.bg && db.cta.bg) miss.push(`CTA is outlined/text on the original, filled ${db.cta.bg} on the demo`);
    if (ob.cta.bg && !db.cta.bg) miss.push(`CTA filled ${ob.cta.bg} on the original, not filled on the demo`);
    color('CTA text', ob.cta.color, db.cta.color);
    const pill = (c) => c.radius >= c.height / 2 - 1;
    if (pill(ob.cta) !== pill(db.cta) || (!pill(ob.cta) && Math.abs(ob.cta.radius - db.cta.radius) > Math.max(4, ob.cta.radius * 0.5))) miss.push(`CTA corners ${ob.cta.radius}px → ${db.cta.radius}px`);
    if (ob.cta.transform !== db.cta.transform) miss.push(`CTA text-transform ${ob.cta.transform} → ${db.cta.transform}`);
  }
  if (ob.h1Transform && db.h1Transform && ob.h1Transform !== db.h1Transform) miss.push(`H1 text-transform ${ob.h1Transform} → ${db.h1Transform}`);
  if (ob.h1Weight && db.h1Weight && Math.abs(ob.h1Weight - db.h1Weight) >= 300) miss.push(`H1 weight ${ob.h1Weight} → ${db.h1Weight}`);
  if (ob.logo && !db.logo) miss.push('no logo in the header');
  if (ob.logo?.h && db.logo?.h && Math.abs((ob.logo.w / ob.logo.h) - (db.logo.w / db.logo.h)) > Math.max(0.5, (ob.logo.w / ob.logo.h) * 0.25)) miss.push(`logo proportions ${ob.logo.w}×${ob.logo.h} → ${db.logo.w}×${db.logo.h} (not the customer's logo?)`);
  return miss;
};
// ---- media source: the demo shows the customer's own media, uploaded to the demo site ----
// baseMedia: DA media hashes used by the base demo (parity.mjs collects them); DA names media by content
// hash, so a base stock image keeps its hash even when it's re-uploaded
const baseMedia = args['base-media'] && fs.existsSync(args['base-media']) ? new Set(JSON.parse(fs.readFileSync(args['base-media'], 'utf8'))) : new Set();
const mediaChecks = (oImages, dImages, originalHosts) => {
  if (!dImages) return null;
  const miss = [];
  const hashOf = (src) => src.match(/media_([0-9a-f]{20,})/)?.[1];
  const stock = dImages.filter((s) => baseMedia.has(hashOf(s)));
  const hot = dImages.filter((s) => originalHosts.has(s.split('/')[0]));
  const base = dImages.filter((s) => /main--demo--scdemos|\/scdemos\/demo\//.test(s));
  if (stock.length) miss.push(`${stock.length} base demo stock image(s): ${stock.slice(0, 3).join(', ')}`);
  if (hot.length) miss.push(`${hot.length} image(s) hotlinked from the customer's site (upload them): ${hot.slice(0, 3).join(', ')}`);
  if (base.length) miss.push(`${base.length} image(s) served from the base demo: ${base.slice(0, 3).join(', ')}`);
  return miss;
};

pages.forEach((slug) => {
  const demoSlug = map[slug] || slug;
  const o = JSON.parse(fs.readFileSync(path.join(origDir, slug, 'page.json')));
  const dPath = path.join(demoDir, demoSlug, 'page.json');
  if (!fs.existsSync(dPath)) {
    results.push({ slug, demoSlug, checks: [{ name: 'page exists', ok: false, detail: 'missing demo capture' }] });
    return;
  }
  const d = JSON.parse(fs.readFileSync(dPath));
  const isNotFound = (p) => p.status === 404 || /404|not found|doesn['’]?t exist|does not exist|cannot be found|introuvable|n['’]existe pas|nicht gefunden|existiert nicht|no encontrad|no existe|non trovat|não encontrad|見つか|存在しません|お探しのページ|不存在|未找到|找不到|찾을 수 없|존재하지|غير موجود|لم يتم العثور/iu.test([p.title || '', ...p.sections.flatMap((s) => s.headings).filter((h) => /^H1:/i.test(h))].join(' '));
  const notFound = notFoundPages.has(slug) || o.status === 404 || d.status === 404;
  const originalNotFound = isNotFound(o);
  const demoNotFound = isNotFound(d);
  const sum = (p, k) => p.sections.reduce((a, s) => a + (Array.isArray(s[k]) ? s[k].length : s[k]), 0);
  // substring match on the first ~60 chars: originals often split one visual heading across elements
  // (styled spans, line breaks) or wrap body copy inside the heading element
  const demoHeadings = d.sections.flatMap((s) => s.headings).map(norm).join(' | ');
  const key = (h) => (norm(h).length > 60 ? norm(h).slice(0, 60).replace(/\s\S*$/, '') : norm(h));
  const demoList = d.sections.flatMap((s) => s.headings).map(norm);
  const found = (h) => demoHeadings.includes(key(h)) || demoList.some((x) => x.length >= 15 && norm(h).startsWith(x));
  const missingHeadings = o.sections.flatMap((s) => s.headings).filter((h) => key(h) && !found(h));
  const oHeader = (o.header?.items || []).map(norm).filter((t) => t.length > 1);
  const dHeaderText = [...(d.header?.items || []), ...(d.rail?.items || [])].map(norm).join(' | ');
  const missingHeader = oHeader.filter((t) => !dHeaderText.includes(t));
  const oFooter = (o.footer?.links || []).map(norm);
  const dFooter = (d.footer?.links || []).map(norm).join(' | ');
  const missingFooter = oFooter.filter((t) => t && !dFooter.includes(t));
  const checks = [
    { name: 'side rail', ok: !o.rail || !!d.rail, detail: o.rail ? `original rail: ${o.rail.items.slice(0, 8).join(', ')}` : 'n/a' },
    { name: 'header items', ok: missingHeader.length === 0, detail: missingHeader.length ? `missing: ${missingHeader.join(', ')}` : 'all present' },
    { name: 'footer links', ok: missingFooter.length === 0, detail: missingFooter.length ? `missing: ${missingFooter.join(', ')}` : 'all present' },
    // originals nest sections arbitrarily (AEM Sites grids, wrappers); only flag a demo that collapsed the page
    { name: 'section count', ok: d.sections.length >= Math.ceil(o.sections.length * 0.5), detail: `${o.sections.length} → ${d.sections.length} (needs ≥ 50%)` },
    { name: 'headings', ok: missingHeadings.length === 0, detail: missingHeadings.length ? `missing: ${missingHeadings.join(' · ')}` : 'all present' },
    { name: 'forms & inputs', ok: sum(d, 'forms') >= sum(o, 'forms') && sum(d, 'inputs') >= sum(o, 'inputs'), detail: `forms ${sum(o, 'forms')} → ${sum(d, 'forms')}, inputs ${sum(o, 'inputs')} → ${sum(d, 'inputs')}` },
    { name: 'buttons', ok: sum(d, 'buttons') >= Math.ceil(sum(o, 'buttons') * 0.8), detail: `${sum(o, 'buttons')} → ${sum(d, 'buttons')} (visible CTAs, needs ≥ 80%)` },
    { name: 'media', ok: sum(d, 'images') >= Math.ceil(sum(o, 'images') * 0.9), detail: `${sum(o, 'images')} → ${sum(d, 'images')} (needs ≥ 90%)` },
    // content parity (P4): the demo carries at least 80% of the original's visible copy
    { name: 'text', ok: sum(d, 'textChars') >= Math.ceil(sum(o, 'textChars') * 0.8), detail: `${sum(o, 'textChars')} → ${sum(d, 'textChars')} chars (needs ≥ 80%)` },
    {
      name: 'color scheme',
      ok: !d.declaredScheme || d.declaredScheme === 'auto' || d.theme === d.declaredScheme,
      detail: `declared ${d.declaredScheme || 'none (follows OS)'} → rendered ${d.theme} (bg ${d.bodyBg})`,
    },
    {
      name: 'readability',
      ok: (d.lowContrast || []).length === 0,
      detail: (d.lowContrast || []).map((x) => `"${x.t}" ${x.ratio}:1`).join(' · ') || 'no text below 3:1',
    },
    { name: 'health', ok: (d.errors || []).length === 0, detail: (d.errors || []).slice(0, 3).join(' | ') || 'no errors' },
  ];
  const hdr = headerChecks(o, d);
  checks.push({ name: 'header layout', ok: !hdr.length, detail: hdr.join(' · ') || `height ${o.header?.box?.h}px, ${o.header?.rows} rows, logo ${o.header?.logo?.centered ? 'centered' : 'left'}` });
  const oCar = o.sections.filter((x) => x.carousel).length;
  const dCar = d.sections.filter((x) => x.carousel).length;
  checks.push({ name: 'carousels', ok: dCar >= oCar, detail: `${oCar} → ${dCar}` });
  const fn = functionChecks(o.interactions, d.interactions);
  if (fn) checks.push({ name: 'functionality', ok: !fn.length, detail: fn.join(' · ') || 'menus, mobile menu, carousel, tabs and accordion respond like the original' });
  else if (final) checks.push({ name: 'functionality', ok: false, detail: 'unverified: capture both sites with --interact for the final sweep' });
  const lay = layoutChecks(o, d);
  checks.push({ name: 'layout', ok: !lay.length, detail: lay.slice(0, 6).join(' · ') || 'alignment, tone, bleed, columns and width match' });
  const brand = brandChecks(o.brand, d.brand);
  if (brand) checks.push({ name: 'brand look', ok: !brand.length, detail: brand.slice(0, 6).join(' · ') || 'fonts, colours, CTA shape, H1 style and logo match the original' });
  else if (final) checks.push({ name: 'brand look', ok: false, detail: 'capture both sites again (captures without brand data)' });
  const hosts = new Set([(() => { try { return new URL(o.url).host; } catch { return ''; } })()].filter(Boolean).flatMap((h) => [h, h.replace(/^www\./, ''), `www.${h.replace(/^www\./, '')}`]));
  const media = mediaChecks(o.brand?.images, d.brand?.images, hosts);
  if (media) checks.push({ name: 'media source', ok: !media.length, detail: media.join(' · ') || `${d.brand.images.length} images, all the customer's media on the demo site` });
  // the demo always answers a missing URL with a real 404 page (health.mjs requires it), even when the
  // customer's site redirects it home: then only the demo side is judged
  const synthetic = notFoundPages.has(slug);
  const statusesOk = [o.status, d.status].every((s) => Number.isInteger(s) && s >= 100 && s <= 599);
  const nfOk = synthetic && !originalNotFound ? d.status === 404 && demoNotFound
    : originalNotFound === demoNotFound && (o.status !== 404 || d.status === 404);
  if (notFound) checks.push({ name: 'not found page', ok: statusesOk && nfOk, detail: `original HTTP ${o.status} (${originalNotFound ? 'not found' : 'no not-found page / redirects home'}) → demo HTTP ${d.status} (${demoNotFound ? 'not found' : 'not a not-found page'})` });
  const dTexts = [...d.sections.flatMap((x) => x.texts || []), ...d.sections.flatMap((x) => x.labels || []), ...d.sections.flatMap((x) => x.headings).map((h) => h.replace(/^H\d:\s*/, '')).filter((h) => h.split(/\s+/).length >= 3)];
  if (dTexts.length) {
    const invented = dTexts.filter((t) => !allow.some((a) => t.toLowerCase().includes(a)) && !(notFound ? (() => {
      const texts = [...o.sections.flatMap((s) => [...(s.texts || []), ...(s.labels || []), ...s.headings]), ...(o.header?.items || []), ...(o.footer?.texts || []), ...(o.footer?.links || [])];
      const n = norm(t);
      if (!n) return false;
      if (!cjk(n) && n.split(' ').length < 6) return texts.map(norm).some((x) => x.includes(n));
      const own = new Set(texts.flatMap(grams));
      const g = grams(t);
      return g.filter((x) => own.has(x)).length / g.length >= 0.5;
    })() : fromOriginal(t)));
    checks.push({
      name: 'provenance',
      ok: invented.length === 0,
      detail: invented.length ? `${invented.length}/${dTexts.length} text blocks not on the original: ${invented.slice(0, 4).map((t) => `"${t.slice(0, 60)}"`).join(' · ')}` : `${dTexts.length} text blocks, all from the original`,
    });
  }
  if (final) {
    const v = review[slug];
    // "waived" is only valid with the SC's approval in the note ("SC: …")
    const okVerdict = v && (v.verdict === 'match' || (v.verdict === 'waived' && /SC:/.test(v.note || '')));
    checks.push({ name: 'review', ok: !!okVerdict && String(v.note || '').length > 20, detail: v ? `${v.verdict}: ${v.note}` : 'no by-eye verdict in review.json' });
  }
  if (notFound && !originalNotFound) {
    const keep = new Set(['not found page', 'header items', 'header layout', 'footer links', 'side rail', 'brand look', 'media source', 'color scheme', 'readability', 'health', 'review']);
    for (let i = checks.length - 1; i >= 0; i -= 1) if (!keep.has(checks[i].name)) checks.splice(i, 1);
  }
  // explicit, reasoned exceptions only (closest-possible alternative, last resort): reported, never silent
  checks.forEach((c) => {
    const reason = waivers[slug]?.[c.name] || waivers['*']?.[c.name];
    if (!c.ok && reason && FIDELITY.has(c.name) && !/^SC:/i.test(reason)) c.detail += ' · waiver ignored: fidelity checks need the SC approval ("SC: ...")';
    else if (!c.ok && reason) Object.assign(c, { ok: true, waived: reason, detail: `${c.detail} · WAIVED: ${reason}` });
  });
  results.push({ slug, demoSlug, o, d, checks });
});

const failed = results.filter((r) => r.checks.some((c) => !c.ok));
const row = (s) => (s ? `<td><b>${esc(s.bg)}</b> · cols ${s.columns} · ${s.textChars} chars · ${s.links} links · ${s.buttons} btn · ${s.images} img${s.forms ? ` · ${s.forms} form` : ''}<br><small>${s.headings.map(esc).join('<br>')}</small></td>` : '<td class="miss">—</td>');
const html = `<!doctype html><meta charset="utf-8"><title>Fidelity report</title>
<style>body{font:14px system-ui;margin:24px;color:#222}h2{margin-top:48px}.ok{color:#0a7a3e}.bad{color:#b00020}
table{border-collapse:collapse;width:100%;margin:12px 0}td,th{border:1px solid #ddd;padding:6px;vertical-align:top;font-size:12px}
.shots{display:grid;grid-template-columns:1fr 1fr;gap:16px}.shots img{width:100%;border:1px solid #ccc}.miss{background:#fff1f1}</style>
<h1>Fidelity report</h1><p>${results.length - failed.length}/${results.length} pages pass. Original: <code>${esc(origDir)}</code> · Demo: <code>${esc(demoDir)}</code></p>
${results.map((r) => `<h2>${esc(r.slug)} ${r.checks.every((c) => c.ok) ? '<span class="ok">PASS</span>' : '<span class="bad">FAIL</span>'}</h2>
<table><tr><th>check</th><th>result</th><th>detail</th></tr>${r.checks.map((c) => `<tr><td>${c.name}</td><td class="${c.ok ? 'ok' : 'bad'}">${c.waived ? 'waived' : (c.ok ? 'pass' : 'FAIL')}</td><td>${esc(c.detail)}</td></tr>`).join('')}</table>
${r.o ? `<table><tr><th>#</th><th>original section</th><th>demo section</th></tr>${Array.from({ length: Math.max(r.o.sections.length, r.d.sections.length) }, (_, i) => `<tr><td>${i}</td>${row(r.o.sections[i])}${row(r.d.sections[i])}</tr>`).join('')}</table>
<div class="shots"><div><b>original</b><img loading="lazy" src="${esc(rel(path.join(origDir, r.slug, 'full.png')))}"></div><div><b>demo</b><img loading="lazy" src="${esc(rel(path.join(demoDir, r.demoSlug, 'full.png')))}"></div></div>` : ''}`).join('')}`;
fs.writeFileSync(outFile, html);
if (args.json) fs.writeFileSync(args.json, JSON.stringify(results.map((r) => ({ slug: r.slug, demoSlug: r.demoSlug, checks: r.checks.map(({ name, ok, detail, waived }) => ({ name, ok, detail, waived })) })), null, 2));
// by-eye review template: one verdict per page after looking at both screenshots and every section
const tpl = path.join(path.dirname(path.resolve(outFile)), 'review.template.json');
fs.writeFileSync(tpl, JSON.stringify(Object.fromEntries(results.map((r) => [r.slug, review[r.slug] || { verdict: 'match | mismatch | waived', note: 'what you compared and what differs (header, each section, footer, 1440 + 390)' }])), null, 2));
console.log(`${results.length - failed.length}/${results.length} pages pass → ${outFile}`);
results.forEach((r) => r.checks.filter((c) => c.waived).forEach((c) => console.log(`WAIVED ${r.slug}: ${c.name}: ${c.waived}`)));
failed.forEach((r) => console.log(`FAIL ${r.slug}: ${r.checks.filter((c) => !c.ok).map((c) => `${c.name} (${c.detail})`).join('; ')}`));
process.exit(failed.length ? 1 : 0);
