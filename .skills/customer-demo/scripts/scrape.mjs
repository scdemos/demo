#!/usr/bin/env node
/*
 * customer-demo: harness-independent discovery + asset capture for the ORIGINAL site (phases 3/3b).
 * Works for server- and client-rendered sites and for CDNs that block page-JS fetches: every page is
 * rendered in a real browser, scrolled (lazy/reveal), outlined with extract-outline.js, and images
 * are captured from the browser's own network responses (no CORS, no re-fetch).
 *
 *   node scrape.mjs --base https://www.customer.com/section --pages "/,/about" --out scrape [--headed]
 *                   [--dismiss "I agree,Accept all"] [--min-width 120] [--max-images 60]
 *
 * Writes:
 *   <out>/<slug>/outline.json   ordered sections (headings, copy, lists, tables, forms, embeds, unknown widgets)
 *   <out>/<slug>/screenshot.png full page
 *   <out>/assets/<hash>.<ext>   rendered images, logos, icons and favicons, deduplicated
 *   <out>/assets/logo.svg      sanitized inline header logo, when present
 *   <out>/assets.json           [{ file, url, alt, width, pages, role? }], for upload to DA media/
 *   <out>/brand.json            computed colors (by frequency), fonts, logo candidates, favicon
 *   <out>/<slug>/design.json    browser/design.js: nav tree (dropdowns, mega menu, sub-nav), type scale,
 *                               button and card styles, container width, section bands
 *   <out>/<slug>/inventory.json browser/inventory.js: header anatomy + per-section layout, tone, carousel
 *   <out>/design.json           site-level summary: nav tree, type, buttons, cards, container (home page)
 *   <out>/repeats.json          sections that repeat on 2+ pages (same text): fragment candidates
 *
 * Use --headed when the CDN blocks headless Chromium (403 / empty page).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { launchChromium, DESKTOP_UA } from './lib/pw.mjs';
import { HERE, parseArgs, browserFn } from './lib/site.mjs';

const args = parseArgs(process.argv.slice(2));
const outlineSrc = fs.readFileSync(path.join(HERE, '../extract-outline.js'), 'utf8');
if (args['self-test']) {
  await selfTest();
  process.exit(0);
}
if (!args.base) {
  console.error('usage: node scrape.mjs --base <url> --pages "/,/a" --out <dir> [--headed]');
  process.exit(2);
}
const base = args.base;
const pages = (args.pages || '/').split(',').map((p) => p.trim()).filter(Boolean);
const out = args.out || 'scrape';
const minWidth = Number(args['min-width'] || 120);
const maxImages = Number(args['max-images'] || 60);
const dismiss = (args.dismiss || 'I agree,Accept all cookies,Accept all,Accept,Agree,OK').split(',');
// page.evaluate that survives one late navigation (gates, consent reloads)
async function evalSafe(page, fn, arg) {
  try { return await page.evaluate(fn, arg); } catch (e) {
    if (!/context was destroyed|navigation/i.test(e.message)) throw e;
    await page.waitForLoadState('load').catch(() => {});
    await page.waitForTimeout(1500);
    return page.evaluate(fn, arg);
  }
}

// Runs in the source page: inline logos have no network response, and font CSS may be cross-origin.
async function brandAssetsInPage() {
  const logo = document.querySelector('header [class*=logo i] svg, header svg[class*=logo i], header [class*=brand i] svg')
    || document.querySelector('header a[href="/"] svg')
    || [...document.querySelectorAll('header svg')].find((e) => !e.closest('button, nav, [role=button]'));
  let inlineLogo = null;
  if (logo) {
    const copy = logo.cloneNode(true);
    copy.querySelectorAll('script, foreignObject').forEach((e) => e.remove());
    [copy, ...copy.querySelectorAll('*')].forEach((e) => [...e.attributes].forEach((a) => {
      if (/^on/i.test(a.name) || (a.localName === 'href' && !/^(#|data:)/i.test(a.value.trim()))) e.removeAttributeNode(a);
    }));
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    inlineLogo = { svg: new XMLSerializer().serializeToString(copy), alt: logo.getAttribute('aria-label') || logo.querySelector('title')?.textContent || '', width: Math.round(logo.getBoundingClientRect().width) };
  }
  const favicons = [...document.querySelectorAll('link[rel~=icon i], link[rel~=apple-touch-icon i]')]
    .map((e) => e.href).filter(Boolean);
  if (!favicons.length) favicons.push(new URL('/favicon.ico', location.href).href);
  const fonts = [];
  const visited = new Set();
  const walkRules = async (rules, baseUrl) => {
    for (const rule of rules) {
      if (rule.type === CSSRule.FONT_FACE_RULE) {
        const urls = [...rule.style.getPropertyValue('src').matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]*?))\s*\)/g)]
          .map((m) => new URL(m[1] || m[2] || m[3], baseUrl).href);
        const font = {
          family: rule.style.getPropertyValue('font-family').trim().replace(/^['"]|['"]$/g, ''),
          weight: rule.style.getPropertyValue('font-weight').trim() || 'normal',
          style: rule.style.getPropertyValue('font-style').trim() || 'normal',
          src: urls,
        };
        if (urls.length && !fonts.some((f) => JSON.stringify(f) === JSON.stringify(font))) fonts.push(font);
      } else if (rule.styleSheet) {
        await walkSheet(rule.styleSheet);
      } else if (rule.cssRules) {
        await walkRules(rule.cssRules, baseUrl);
      }
    }
  };
  const walkSheet = async (sheet) => {
    if (visited.has(sheet.href || sheet)) return;
    visited.add(sheet.href || sheet);
    const baseUrl = sheet.href || document.baseURI;
    let rules;
    try { rules = sheet.cssRules; } catch {
      if (!sheet.href) return;
      try {
        const response = await fetch(sheet.href);
        if (!response.ok) return;
        const parsed = new CSSStyleSheet();
        parsed.replaceSync(await response.text());
        rules = parsed.cssRules;
      } catch { return; } // CORS or an unavailable sheet: keep the readable font faces
    }
    await walkRules(rules, baseUrl);
  };
  await Promise.all([...document.styleSheets].map(walkSheet));
  return { inlineLogo, favicons: [...new Set(favicons)], fonts };
}

function shownAssetsInPage(min) {
  const list = [];
  document.querySelectorAll('img').forEach((i) => {
    const w = i.getBoundingClientRect().width;
    const chrome = i.closest('header, footer, [class*=logo i], [class*=icon i]');
    const logo = i.closest('[class*=logo i]') || /logo/i.test(`${i.alt} ${i.currentSrc}`) || (i.closest('header') && i.closest('a')?.getAttribute('href') === '/');
    const role = logo ? 'logo' : chrome ? 'icon' : undefined;
    if ((w >= min || role) && i.currentSrc) list.push({ url: i.currentSrc, alt: i.alt || '', width: Math.round(w), role });
  });
  document.querySelectorAll('*').forEach((e) => {
    const m = getComputedStyle(e).backgroundImage.match(/url\(["']?([^"')]+)/);
    const r = e.getBoundingClientRect();
    const role = e.closest('[class*=logo i]') ? 'logo' : e.closest('[class*=icon i]') ? 'icon' : undefined;
    if (m && (r.width >= Math.max(min, 300) || role)) list.push({ url: new URL(m[1], location.href).href, alt: '', width: Math.round(r.width), role });
  });
  return list;
}

async function selfTest() {
  assert.equal(new URL('/about', 'https://customer.example/deep/link').href, 'https://customer.example/about');
  const browser = await launchChromium({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.endsWith('font.css')) return route.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '@font-face { font-family: "Customer Font"; font-weight: 700; font-style: italic; src: url(./font.woff2) format("woff2"); }' });
      return route.fulfill({ contentType: 'text/html', body: '<header><a href="/"><svg width="40" height="20" onload="bad()"><script>bad()</script><title>Customer</title><use href="https://external.example/logo.svg#x"/><use href="#local"/><image href="data:image/png;base64,AA=="/></svg></a><img class="logo" width="20" src="/logo.png"></header><link rel="icon" href="/brand.ico"><link rel="stylesheet" href="https://fonts.example/font.css"><main><h1>Fixture</h1><ul><li>Plain one</li><li>Plain two <a href="#local">jump</a></li></ul><ul><li><h3>Card one</h3><p>Card copy</p><img src="/card.png" alt="Card image"><a href="/other">Learn more</a></li><li><h3>Card two</h3><p>Second copy</p><a href="/next">Next</a></li></ul></main>' });
    });
    await page.goto('https://customer.example/deep/link');
    const brandAssets = await page.evaluate(brandAssetsInPage);
    assert.match(brandAssets.inlineLogo.svg, /Customer/);
    assert.doesNotMatch(brandAssets.inlineLogo.svg, /<script|onload|external\.example/);
    assert.match(brandAssets.inlineLogo.svg, /href="#local"/);
    assert.match(brandAssets.inlineLogo.svg, /href="data:/);
    assert.deepEqual(brandAssets.favicons, ['https://customer.example/brand.ico']);
    assert.deepEqual(brandAssets.fonts, [{ family: 'Customer Font', weight: '700', style: 'italic', src: ['https://fonts.example/font.woff2'] }]);
    const outline = await page.evaluate(`${outlineSrc}\nextractOutline();`);
    const lists = outline.sections[0].items.filter((i) => i.type === 'list');
    assert.deepEqual(lists[0].items, ['Plain one', 'Plain two jump']);
    assert.deepEqual(lists[1].items.map((i) => i.heading), ['Card one', 'Card two']);
    assert.equal(lists[1].items[0].text, 'Card copy');
    assert.deepEqual(lists[1].items[0].images, [{ src: 'https://customer.example/card.png', alt: 'Card image' }]);
    assert.deepEqual(lists[1].items[0].links, [{ text: 'Learn more', href: 'https://customer.example/other' }]);
    await page.evaluate(() => {
      document.querySelector('header').insertAdjacentHTML('afterbegin', '<button><svg><title>Menu icon</title></svg></button>');
      document.body.insertAdjacentHTML('beforeend', '<footer><img width="16" src="/icon.png"></footer>');
    });
    assert.match((await page.evaluate(brandAssetsInPage)).inlineLogo.svg, /Customer/);
    const shown = await page.evaluate(shownAssetsInPage, 120);
    assert.equal(shown.find((s) => s.url.endsWith('/logo.png'))?.role, 'logo');
    assert.equal(shown.find((s) => s.url.endsWith('/icon.png'))?.role, 'icon');
    await page.evaluate(() => document.querySelector('link[rel=icon]').remove());
    assert.deepEqual((await page.evaluate(brandAssetsInPage)).favicons, ['https://customer.example/favicon.ico']);
    console.log('scrape self-test: deep-link URLs, sanitized logo (not menu icon), small logo/icon images, favicon + fallback, cross-origin fonts, plain lists and ordered cards passed');
  } finally { await browser.close(); }
}
const slug = (p) => (p === '/' ? 'home' : p.replace(/^\/|\/$/g, '').replace(/\//g, '_'));
fs.mkdirSync(path.join(out, 'assets'), { recursive: true });

const browser = await launchChromium({ headless: args.headed !== 'true', args: ['--disable-blink-features=AutomationControlled'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: DESKTOP_UA });
await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }));

const bodies = new Map(); // url -> { buf, type }
const assets = new Map(); // hash -> asset
const truncated = new Set(); // rendered images skipped because of --max-images (a scope decision, never silent)
let brand = null;
let design = null;
const repeats = new Map(); // normalized section text -> { title, pages }
const designSrc = browserFn('design');
const inventorySrc = browserFn('inventory');

async function fetchAsset(url) {
  if (bodies.has(url)) return bodies.get(url);
  try {
    if (url.startsWith('data:')) {
      const [, type, encoding, data] = url.match(/^data:([^;,]+)(;base64)?,([\s\S]*)$/) || [];
      if (!type?.startsWith('image/')) return null;
      return { buf: Buffer.from(encoding ? data : decodeURIComponent(data), encoding ? 'base64' : 'utf8'), type };
    }
    const response = await ctx.request.get(url, { timeout: 15000 });
    const type = response.headers()['content-type'] || '';
    if (!response.ok() || !/^(image\/|application\/octet-stream)/i.test(type)) return null;
    const body = { buf: await response.body(), type };
    bodies.set(url, body);
    return body;
  } catch { return null; }
}

function saveAsset(s, body, p, fileName) {
  const hash = crypto.createHash('sha1').update(body.buf).digest('hex').slice(0, 12);
  const key = `${hash}:${s.role || 'content'}`;
  if (!assets.has(key)) {
    if (!s.role && [...assets.values()].filter((a) => !a.role).length >= maxImages) { truncated.add(s.url); return; }
    const subtype = (body.type.match(/image\/([\w.+-]+)/)?.[1] || '').toLowerCase();
    const ext = subtype === 'svg+xml' ? 'svg' : /icon/.test(subtype) ? 'ico' : subtype === 'jpeg' ? 'jpg'
      : (/^(png|webp|avif|gif|svg|jpg)$/.test(subtype) ? subtype : (new URL(s.url).pathname.match(/\.(png|webp|avif|gif|svg|ico|jpg|jpeg)$/i)?.[1] || 'jpg'));
    const file = fileName || `${hash}.${ext}`;
    fs.writeFileSync(path.join(out, 'assets', file), body.buf);
    assets.set(key, { file, url: s.url, alt: s.alt || '', width: s.width || 0, pages: [], ...(s.role ? { role: s.role } : {}) });
  }
  const a = assets.get(key);
  if (!a.pages.includes(p)) a.pages.push(p);
  if (!a.alt && s.alt) a.alt = s.alt;
}

for (const p of pages) {
  const dir = path.join(out, slug(p));
  fs.mkdirSync(dir, { recursive: true });
  const page = await ctx.newPage();
  const pending = [];
  page.on('response', (r) => {
    const type = r.headers()['content-type'] || '';
    if (r.request().resourceType() !== 'image' || !/image\/(jpe?g|png|webp|avif|gif|svg)/.test(type) || bodies.has(r.url())) return;
    pending.push(r.body().then((buf) => bodies.set(r.url(), { buf, type })).catch(() => {}));
  });
  const pageUrl = new URL(p, base).href;
  let resp;
  try {
    resp = await page.goto(pageUrl, { waitUntil: 'load', timeout: 60000 });
  } catch (e) {
    console.log(`❌ ${p}: ${e.message.split('\n')[0]}`);
    await page.close();
    continue;
  }
  await page.waitForTimeout(2500);
  for (const name of dismiss) {
    const btn = page.getByRole('button', { name, exact: true }).first();
    if (await btn.count()) await btn.evaluate((b) => b.click()).catch(() => {});
  }
  // dismissing a gate often reloads/navigates: let that finish, then return to the target if we left it
  await page.waitForTimeout(1500);
  await page.waitForLoadState('load').catch(() => {});
  if (!page.url().startsWith(pageUrl.replace(/\/$/, ''))) await page.goto(pageUrl, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1000);
  // render everything lazy / client-side: slow scroll to the bottom, wait for network to calm down
  await evalSafe(page, async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 300) {
      window.scrollTo({ top: y, behavior: 'instant' });
      await new Promise((r) => { setTimeout(r, 150); });
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await Promise.all(pending);
  await page.screenshot({ path: path.join(dir, 'screenshot.png'), fullPage: true }).catch(() => {});

  const outline = await evalSafe(page, `${outlineSrc}\nextractOutline();`);
  fs.writeFileSync(path.join(dir, 'outline.json'), JSON.stringify(outline, null, 2));
  // deep design analysis: what must look the same, not just what must be said
  const pageDesign = await evalSafe(page, `(${designSrc})()`).catch((e) => ({ error: e.message }));
  const brandAssets = await evalSafe(page, brandAssetsInPage);
  pageDesign.brand = { ...pageDesign.brand, fonts: brandAssets.fonts };
  fs.writeFileSync(path.join(dir, 'design.json'), JSON.stringify(pageDesign, null, 2));
  const inventory = await evalSafe(page, `(${inventorySrc})()`).catch((e) => ({ error: e.message }));
  fs.writeFileSync(path.join(dir, 'inventory.json'), JSON.stringify(inventory, null, 2));
  if (!design && !pageDesign.error) design = { ...pageDesign, header: inventory.header, rail: inventory.rail };
  if (design) {
    const fonts = [...design.brand.fonts, ...brandAssets.fonts];
    design.brand.fonts = fonts.filter((f, i) => fonts.findIndex((other) => JSON.stringify(other) === JSON.stringify(f)) === i);
  }

  if (brandAssets.inlineLogo) {
    const { svg, alt, width } = brandAssets.inlineLogo;
    saveAsset({ url: `${page.url()}#inline-logo`, alt, width, role: 'logo' }, { buf: Buffer.from(svg), type: 'image/svg+xml' }, p,
      [...assets.values()].some((a) => a.file === 'logo.svg') ? undefined : 'logo.svg');
  }

  // rendered images (incl. CSS backgrounds) with their displayed width + alt
  const shown = await evalSafe(page, shownAssetsInPage, minWidth);
  const candidates = [...shown, ...brandAssets.favicons.map((url) => ({ url, role: 'favicon' }))];
  for (const s of candidates) {
    // Keep content images response-only; brand candidates may be cached, inline, or not requested yet.
    const body = bodies.get(s.url) || (s.role ? await fetchAsset(s.url) : null);
    if (body) saveAsset(s, body, p);
    else if (s.role) console.log(`⚠️  ${p}: ${s.role} not saved: ${s.url}`);
  }

  if (!brand) {
    brand = await evalSafe(page, () => {
      const count = (prop) => {
        const m = new Map();
        document.querySelectorAll('body *').forEach((e) => {
          const v = getComputedStyle(e)[prop];
          if (v && !/rgba\(0, 0, 0, 0\)|transparent/.test(v)) m.set(v, (m.get(v) || 0) + 1);
        });
        return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([v, n]) => ({ v, n }));
      };
      const fonts = count('fontFamily').map((f) => f.v);
      const logo = [...document.querySelectorAll('header img, header svg, [class*=logo] img, [class*=logo] svg')].slice(0, 4)
        .map((e) => (e.tagName === 'IMG' ? e.currentSrc : 'inline-svg'));
      return {
        colors: count('color'), backgrounds: count('backgroundColor'), borders: count('borderTopColor').slice(0, 6), fonts,
        headingFont: getComputedStyle(document.querySelector('h1, h2') || document.body).fontFamily,
        radius: getComputedStyle(document.querySelector('a[class*=btn], button, [class*=button]') || document.body).borderRadius,
        logo,
        favicon: document.querySelector('link[rel*=icon]')?.href || null,
        siteName: document.querySelector('meta[property="og:site_name"]')?.content
          || document.title.split(/[|–-]/).map((t) => t.trim()).filter((t) => t.length > 3).pop() || document.title,
      };
    });
    brand.favicon = brandAssets.favicons[0];
  }
  outline.sections.forEach((s) => {
    // every string in the section (lists, tables, forms, image alts, links), not just paragraph text
    const leaves = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(leaves) : v && typeof v === 'object' ? Object.entries(v).filter(([k]) => k !== 'html').flatMap(([, x]) => leaves(x)) : []);
    const key = [s.title?.text, ...leaves(s.items)].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (key.length < 80) return;
    if (!repeats.has(key)) repeats.set(key, { title: s.title?.text || key.slice(0, 60), pages: [] });
    if (!repeats.get(key).pages.includes(p)) repeats.get(key).pages.push(p);
  });
  const counts = outline.sections.reduce((a, s) => a + s.items.length, 0);
  console.log(`${resp && resp.status() < 400 ? '✅' : '⚠️ '} ${p} (${resp?.status()}): ${outline.sections.length} sections, ${counts} items`);
  await page.close();
}

fs.writeFileSync(path.join(out, 'assets.json'), JSON.stringify([...assets.values()], null, 2));
fs.writeFileSync(path.join(out, 'brand.json'), JSON.stringify(brand, null, 2));
if (truncated.size) {
  fs.writeFileSync(path.join(out, 'assets-truncated.json'), JSON.stringify([...truncated], null, 2));
  console.log(`⚠️  ${truncated.size} rendered images not saved (--max-images ${maxImages}): see assets-truncated.json; raise the limit or record the decision`);
}
if (design) fs.writeFileSync(path.join(out, 'design.json'), JSON.stringify(design, null, 2));
const shared = [...repeats.values()].filter((r) => r.pages.length > 1);
fs.writeFileSync(path.join(out, 'repeats.json'), JSON.stringify(shared, null, 2));
if (shared.length) console.log(`${shared.length} section(s) repeat across pages → fragment candidates in repeats.json`);
console.log(`${assets.size} images → ${out}/assets (manifest assets.json), brand → ${out}/brand.json`);
await browser.close();
