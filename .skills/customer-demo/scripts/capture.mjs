#!/usr/bin/env node
/*
 * customer-demo: capture pages for the fidelity gate.
 *
 *   node capture.mjs [--base <origin>] --pages "/,/contact-us" --out <dir> [--width 1440] [--headed]
 *                    [--dismiss "I agree,Accept all cookies"] [--scheme dark|light] [--interact]
 *
 * Page URLs use new URL(page, base): /absolute paths resolve from the origin, relative paths
 * resolve from the base URL, and absolute URLs are used as-is (even with a deep-link base).
 * HTTP 404 pages are captured normally and retain their response status.
 *   node capture.mjs --self-test
 *
 * --interact also uses each page like a visitor (lib/interact.mjs): header menus, carousel, tabs,
 * accordion, mobile menu. compare.mjs then requires the demo to respond at least like the original.
 *
 * --scheme emulates the OS color preference. Capture the demo with both to verify the site
 * honors its declared default (metadata `color-scheme`) and stays readable.
 *
 * For each page it writes:
 *   <dir>/<slug>/full.png          full-page screenshot (after scrolling, modals dismissed)
 *   <dir>/<slug>/sec-<n>.png       one screenshot per top-level content section
 *   <dir>/<slug>/page.json         structure from browser/inventory.js: header anatomy (rows, logo,
 *                                  sticky, mega menu), footer, rail + per-section inventory (headings,
 *                                  text blocks, alignment/width, tone, bleed, columns, carousel,
 *                                  buttons, images, forms, inputs)
 *
 * Use --headed for bot-protected originals (Akamai etc. return 403 to headless Chromium).
 * Without --base, uses --demo or this repo's managed local server (then localhost:3000).
 * Requires playwright-core and a Chromium: `node setup-check.mjs --fix` once.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { launchChromium } from './lib/pw.mjs';
import { browserFn, parseArgs } from './lib/site.mjs';
import { demoUrl } from './lib/dev.mjs';
import { interact } from './lib/interact.mjs';

const inventorySrc = browserFn('inventory');

const resolvePage = (p, base) => new URL(p, base).href;
function selfTest() {
  const base = 'https://customer.example/institutional/us/en';
  const cases = [
    ['deep base with absolute path is not duplicated', '/institutional/us/en/about', 'https://customer.example/institutional/us/en/about'],
    ['absolute page URL replaces the base', 'https://other.example/about', 'https://other.example/about'],
    ['root path replaces deep base', '/', 'https://customer.example/'],
    ['relative path uses URL resolution', 'about', 'https://customer.example/institutional/us/about'],
  ];
  let bad = 0;
  cases.forEach(([name, p, expected]) => {
    const got = resolvePage(p, base);
    const ok = got === expected;
    if (!ok) bad += 1;
    console.log(`${ok ? '✅' : '❌'} ${name}: ${got}`);
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-404-'));
  try {
    const mock = path.join(tmp, 'browser.mjs');
    fs.writeFileSync(mock, `
import { loadChromium } from '${new URL('./lib/pw.mjs', import.meta.url).href}';
const chromium = await loadChromium();
const launch = chromium.launch.bind(chromium);
chromium.launch = async (options) => {
  const browser = await launch(options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const ctx = await newContext(options);
    await ctx.route('https://customer.example/**', (route) => route.fulfill({ status: 404, contentType: 'text/html', body: '<title>Page not found</title><header><a href="/">Customer</a></header><main><section style="min-height:200px"><h1>Page not found</h1><p>The page you requested is no longer available.</p></section></main><footer><a href="/">Home</a></footer>' }));
    return ctx;
  };
  return browser;
};
`);
    execFileSync(process.execPath, ['--import', mock, fileURLToPath(import.meta.url), '--base', base, '--pages', '/customer-demo-404-check-7f3a', '--out', tmp], { stdio: 'pipe' });
    const page = JSON.parse(fs.readFileSync(path.join(tmp, 'customer-demo-404-check-7f3a/page.json'), 'utf8'));
    const ok = page.status === 404 && page.errors.length === 0 && page.url === 'https://customer.example/customer-demo-404-check-7f3a'
      && page.sections.some((s) => s.headings.includes('H1: Page not found') && s.texts.includes('The page you requested is no longer available.'));
    if (!ok) bad += 1;
    console.log(`${ok ? '✅' : '❌'} real 404 retains status and customer copy: status ${page.status}, ${page.sections.length} sections, ${page.errors.length} errors`);
  } catch (e) {
    bad += 1;
    console.log(`❌ real 404 capture: ${e.message}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(bad ? `${bad} self-test case(s) misbehave` : `all ${cases.length + 1} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

const args = parseArgs(process.argv.slice(2));
if (args['self-test']) selfTest();
const base = (args.base || await demoUrl(args)).replace(/\/$/, '');
const pages = (args.pages || '/').split(',').map((p) => p.trim());
const out = args.out || 'capture';
const width = Number(args.width || 1440);
const dismiss = (args.dismiss || 'I agree,Accept all cookies,Accept all,Accept').split(',');

const slug = (p) => (p === '/' ? 'home' : p.replace(/^\/|\/$/g, '').replace(/\//g, '_'));

const browser = await launchChromium({
  headless: args.headed !== 'true',
  args: ['--disable-blink-features=AutomationControlled'],
});
const ctx = await browser.newContext({
  viewport: { width, height: 900 },
  colorScheme: args.scheme === 'dark' ? 'dark' : 'light',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
});
await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }));

for (const p of pages) {
  const target = resolvePage(p, base);
  const dir = path.join(out, slug(p));
  fs.mkdirSync(dir, { recursive: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => {
    const expected404 = /Failed to load resource:.*status of 404/.test(m.text()) && [target, page.url()].includes(m.location().url);
    if (m.type() === 'error' && !expected404) errors.push(m.text().slice(0, 200));
  });
  page.on('response', (r) => {
    const notFound = r.status() === 404 && r.request().isNavigationRequest() && r.frame() === page.mainFrame();
    if (r.status() >= 400 && !notFound && !/analytics|beacon|collect|adobedc|demdex/.test(r.url())) errors.push(`${r.status()} ${r.url()}`);
  });
  let resp = await page.goto(target, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(3000);
  for (const name of dismiss) {
    const btn = page.getByRole('button', { name, exact: true }).first();
    if (await btn.count()) await btn.evaluate((b) => b.click()).catch(() => {});
  }
  // dismissing gates can trigger a navigation/reload: settle, then re-open the target if we left it
  await page.waitForLoadState('load').catch(() => {});
  await page.waitForTimeout(1500);
  if (!page.url().startsWith(target.replace(/\/$/, ''))) {
    // the status we report must belong to the load we screenshot
    resp = await page.goto(target, { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(2500);
  }
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 400) {
      window.scrollTo(0, y);
      await new Promise((r) => { setTimeout(r, 120); });
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(dir, 'full.png'), fullPage: true });

  const info = await page.evaluate(`(${inventorySrc})()`);
  for (let i = 0; i < info.sections.length; i += 1) {
    const { box } = info.sections[i];
    await page.screenshot({ path: path.join(dir, `sec-${i}.png`), fullPage: true, clip: { x: 0, y: box.y, width, height: Math.max(1, Math.min(box.h, 3000)) } }).catch(() => {});
  }
  // functional parity runs last: it opens menus and moves carousels, which would skew the screenshots
  const interactions = args.interact === 'true' ? await interact(page, width).catch((e) => ({ error: e.message.split('\n')[0] })) : undefined;
  fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ url: target, finalUrl: page.url(), status: resp?.status(), errors, ...info, interactions }, null, 2));
  console.log(`${p} -> ${dir} (status ${resp?.status()}, ${info.sections.length} sections, ${errors.length} errors)`);
  await page.close();
}
await browser.close();
