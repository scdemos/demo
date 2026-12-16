#!/usr/bin/env node
/*
 * customer-demo: fast render sweep, before the parity loop.
 *
 *   node health.mjs [--base <url>] [--pages "/a,/b"] [--widths 1440,390] [--out fid] [--json]
 *                   [--not-found "/x"] [--no-404]
 * The 404 page is always checked too (/customer-demo-404-check-7f3a must answer 404 and render;
 * --no-404 skips it); --not-found adds more URLs that must answer 404.
 *   node health.mjs --self-test
 *
 * Base defaults to this repo's managed dev server (then localhost:3000). Pages default
 * to demo paths in .customer-demo/run.json scope. Each page is scrolled to trigger lazy
 * content, then checked for load failures, missing blocks/images, page errors, overflow
 * and exactly one main h1. Overflow is isolated by hiding sections and their descendants.
 * Writes <out>/health.md (matrix + fix list) and health.json; exits 1 on any FAIL.
 * --json keeps progress on stderr and prints the JSON report on stdout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './lib/site.mjs';
import { demoUrl, repoRoot } from './lib/dev.mjs';
import { launchChromium } from './lib/pw.mjs';

// URLs that must answer 404 and render the site's 404 page (parity.mjs uses the same check URL)
const NOT_FOUND_CHECK = '/customer-demo-404-check-7f3a';
const NOT_FOUND = new Set();

/** Render result -> doctor-style [status, id, principle, detail, gotcha] tuples. */
export function evalHealth(result) {
  const out = [];
  const check = (ok, id, detail, fix = '') => out.push([ok ? 'PASS' : 'FAIL', `health:${id}`, 'P1', detail, fix]);
  if (result.error) check(false, 'render', result.error, 'fix navigation or rendering before parity');
  // the not-found check page (parity's 404 pair, or --not-found) must answer 404 and still render
  if (result.expectNotFound) check(result.status === 404, 'http', `HTTP ${result.status || 0} (expected 404)`, 'unknown URLs must answer 404 with the 404 page');
  else check(result.status >= 200 && result.status < 400, 'http', `HTTP ${result.status || 0}`, 'page must resolve');
  const blocks = result.unloadedBlocks || [];
  check(!blocks.length, 'blocks', blocks.length ? `unloaded blocks: ${blocks.map((b) => `${b.name} (${b.status})`).join(', ')}` : 'all blocks loaded', 'fix the block import or decoration error');
  const images = result.brokenImages || [];
  check(!images.length, 'images', images.length ? `broken images: ${images.join(', ')}` : 'no broken images', 'fix image URLs or upload missing media');
  const errors = result.pageErrors || [];
  check(!errors.length, 'pageerror', errors.length ? errors.join('; ') : 'no page errors', 'fix the client-side exception');
  const responses = result.responses || [];
  check(!responses.length, 'resources', responses.length ? responses.map((r) => `${r.status} ${r.url}`).join('; ') : 'no failed resources', 'fix the failed script, stylesheet, data or image request');
  const label = (el) => `${el.tag}${el.id ? `#${el.id}` : ''}${el.classes ? `.${el.classes.replace(/\s+/g, '.')}` : ''}${el.sectionIndex ? ` [section ${el.sectionIndex}]` : ''}${el.block ? ` [block: ${el.block}]` : ''}`;
  const culprits = (result.culprits || []).map((c) => `section ${label(c.section)} -> deepest ${label(c.element)}`);
  check(!result.overflow, 'overflow', result.overflow
    ? `${result.scrollWidth}px document > ${result.innerWidth}px viewport; ${culprits.join('; ') || 'no single section isolates overflow (check the outer page layout)'}` : 'no horizontal overflow', 'constrain the reported element at this width; do not mask overflow globally');
  check(result.h1Count === 1, 'h1', `${result.h1Count ?? 'unknown'} main h1`, 'keep exactly one main h1');
  return out;
}

function selfTest() {
  const clean = { status: 200, unloadedBlocks: [], brokenImages: [], pageErrors: [], responses: [], overflow: false, h1Count: 1 };
  const cases = [
    ['overflow', { overflow: true, scrollWidth: 1600, innerWidth: 1440 }, 'health:overflow'],
    ['unloaded block', { unloadedBlocks: [{ name: 'cards', status: 'loading' }] }, 'health:blocks'],
    ['broken image', { brokenImages: ['https://example.com/missing.png'] }, 'health:images'],
    ['pageerror', { pageErrors: ['TypeError: broken'] }, 'health:pageerror'],
    ['block decoration error', { pageErrors: ['failed to load block cards'] }, 'health:pageerror'],
    ['0 h1', { h1Count: 0 }, 'health:h1'],
    ['2 h1', { h1Count: 2 }, 'health:h1'],
    ['HTTP 404', { status: 404 }, 'health:http'],
    ['404 page answers 200', { status: 200, expectNotFound: true }, 'health:http'],
    ['failed resource', { responses: [{ status: 404, url: 'https://example.com/a.js' }] }, 'health:resources'],
    ['navigation failure', { error: 'navigation timed out' }, 'health:render'],
    ['clean page', {}, null],
  ];
  let bad = 0;
  cases.forEach(([name, patch, id]) => {
    const failures = evalHealth({ ...clean, ...patch }).filter((f) => f[0] === 'FAIL');
    const ok = id ? failures.some((f) => f[1] === id) : failures.length === 0;
    if (!ok) bad += 1;
    console.log(`${ok ? 'ok  ' : 'BAD '} ${name.padEnd(22)} expected ${id ? 'FAIL' : 'no FAIL'}, got ${failures.length ? 'FAIL' : 'no FAIL'}`);
  });
  console.log(`health self-test: ${cases.length - bad}/${cases.length} passed`);
  return bad ? 1 : 0;
}

/** Runs in the page; restore every inline style after measuring each candidate. */
function inspectPage() {
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(), id: el.id, classes: [...el.classList].join(' '),
    block: el.closest('[data-block-name], .block')?.getAttribute('data-block-name')
      || el.closest('.block')?.classList[0] || '',
  });
  const innerWidth = window.innerWidth;
  const scrollWidth = document.documentElement.scrollWidth;
  const fits = () => document.documentElement.scrollWidth <= innerWidth + 1;
  const saved = new Map();
  const hide = (el) => {
    if (!saved.has(el)) saved.set(el, el.getAttribute('style'));
    el.style.setProperty('display', 'none', 'important');
  };
  const restore = (el) => {
    const style = saved.get(el);
    if (style === null) el.removeAttribute('style');
    else el.setAttribute('style', style);
  };
  const culprits = [];
  if (!fits()) {
    const roots = [...document.querySelectorAll('main > .section, header, footer')];
    let isolated = roots.filter((root) => {
      hide(root);
      const removed = fits();
      restore(root);
      return removed;
    });
    // More than one overflowing section: show each alone to isolate independent causes.
    if (!isolated.length) {
      roots.forEach(hide);
      if (fits()) isolated = roots.filter((root) => {
        restore(root);
        const overflows = !fits();
        hide(root);
        return overflows;
      });
      roots.forEach(restore);
    }
    isolated.forEach((root) => {
      const others = roots.filter((el) => el !== root && !el.contains(root) && !root.contains(el));
      others.forEach(hide);
      const depth = (el) => { let n = 0; for (let p = el; p !== root; p = p.parentElement) n += 1; return n; };
      const descendants = [...root.querySelectorAll('*')].sort((a, b) => depth(b) - depth(a));
      const deepest = descendants.find((el) => {
        hide(el);
        const removed = fits();
        restore(el);
        return removed;
      });
      const sections = [...document.querySelectorAll('main > .section')];
      culprits.push({ section: { ...describe(root), sectionIndex: sections.indexOf(root) + 1 }, element: describe(deepest || root) });
      others.forEach(restore);
    });
  }
  return {
    unloadedBlocks: [...document.querySelectorAll('[data-block-name], .block')]
      .filter((el) => el.dataset.blockStatus !== 'loaded')
      .map((el) => ({ name: el.dataset.blockName || el.classList[0], status: el.dataset.blockStatus || 'missing', classes: [...el.classList].join(' ') })),
    brokenImages: [...document.images].filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.currentSrc || img.src || '(no src)'),
    overflow: scrollWidth > innerWidth + 1, scrollWidth, innerWidth, culprits,
    h1Count: document.querySelectorAll('main h1').length,
  };
}

async function collect(browser, base, pathname, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const result = {
    page: pathname, width, status: 0, pageErrors: [], responses: [], expectNotFound: NOT_FOUND.has(pathname),
  };
  page.on('pageerror', (e) => result.pageErrors.push(e.message));
  // aem.js and scripts.js catch block, fragment and template failures and only log them (the block
  // still reports "loaded"): those console errors are page errors too
  page.on('console', (m) => {
    if (m.type() === 'error' && /failed to load (module|block)|fragment loading failed|auto blocking failed|template loading failed/i.test(m.text())) result.pageErrors.push(m.text().slice(0, 200));
  });
  // same-origin requests that never got a response (aborted, DNS, blocked) are failed resources too
  page.on('requestfailed', (request) => {
    if (new URL(request.url()).origin === new URL(base).origin && !/ERR_ABORTED/.test(request.failure()?.errorText || '')) result.responses.push({ status: 0, url: request.url() });
  });
  const loaded = new Set();
  page.on('response', (response) => {
    const request = response.request();
    if (response.status() < 400) loaded.add(new URL(response.url()).pathname);
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) result.status = response.status();
    const type = response.headers()['content-type'] || '';
    if (response.status() >= 400 && (['script', 'stylesheet', 'image'].includes(request.resourceType())
      || /\.(?:js|css|json|plain\.html|png|jpe?g|gif|svg|webp|avif|ico)(?:[?#]|$)/i.test(response.url())
      || /(?:json|image\/)/i.test(type))) result.responses.push({ status: response.status(), url: response.url() });
  });
  try {
    const url = new URL(`${base.replace(/\/$/, '')}${pathname}`);
    url.searchParams.set('consent', 'decline');
    const response = await page.goto(url.href, { waitUntil: 'networkidle', timeout: 30000 });
    result.status = response?.status() || result.status;
    await page.evaluate(async () => {
      const deadline = Date.now() + 120000;
      for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
        if (Date.now() > deadline) throw new Error('scroll did not finish within 120 seconds');
        window.scrollTo({ top: y, behavior: 'instant' });
        await new Promise((resolve) => { setTimeout(resolve, 120); });
      }
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.waitForTimeout(800);
    Object.assign(result, await page.evaluate(inspectPage));
  } catch (e) {
    result.error = e.message;
    Object.assign(result, await page.evaluate(inspectPage).catch(() => ({})));
  } finally { await context.close(); }
  // fragments are looked up in the page's market first (/de/fragments/x, see fragmentPaths in
  // scripts/shared.js) and fall back to /fragments/x: that first 404 is expected when the fallback loaded
  result.responses = result.responses.filter((r) => {
    // same rule as fragmentPaths: <base>/<lang>/fragments/x falls back to <base>/fragments/x
    const m = r.status === 404 && new URL(r.url).pathname.match(/^(.*?)\/[a-z]{2}(?:-[a-z]{2})?(\/fragments\/.+\.plain\.html)$/);
    return !(m && loaded.has(`${m[1]}${m[2]}`));
  });
  result.findings = evalHealth(result);
  result.ok = !result.findings.some((f) => f[0] === 'FAIL');
  return result;
}

const mdText = (value) => String(value).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args['self-test']) return selfTest();
  const base = (args.base || await demoUrl(args)).replace(/\/$/, '');
  if (!/^https?:$/.test(new URL(base).protocol)) throw new Error('--base must be an HTTP(S) URL');
  let scope = [];
  if (!args.pages) {
    const file = path.join(repoRoot(), '.customer-demo', 'run.json');
    if (fs.existsSync(file)) scope = JSON.parse(fs.readFileSync(file, 'utf8')).scope || [];
  }
  const pages = [...new Set((args.pages ? args.pages.split(',') : scope.map((p) => (typeof p === 'string' ? p : p.demo || p.original)))
    .filter(Boolean).map((p) => p.trim()).filter(Boolean))];
  (args['not-found'] || '').split(',').map((p) => p.trim()).filter(Boolean).forEach((p) => NOT_FOUND.add(p));
  if (args['no-404'] !== 'true' && pages.length) NOT_FOUND.add(NOT_FOUND_CHECK);
  NOT_FOUND.forEach((p) => { if (!pages.includes(p)) pages.push(p); });
  const widths = [...new Set((args.widths || '1440,390').split(',').map(Number))];
  if (!pages.length || pages.some((p) => !p.startsWith('/') || p.startsWith('//'))) throw new Error('usage: node health.mjs --pages "/a,/b" (or .customer-demo/run.json with scope)');
  if (widths.some((w) => !Number.isInteger(w) || w < 1)) throw new Error('--widths must be positive integers, e.g. 1440,390');
  const out = args.out || 'fid';
  const results = [];
  const browser = await launchChromium({ headless: true });
  try {
    for (const pathname of pages) {
      for (const width of widths) {
        const result = await collect(browser, base, pathname, width);
        results.push(result);
        const line = `${results.length}/${pages.length * widths.length} ${result.ok ? 'OK' : 'FAIL'} ${width} ${pathname}`;
        if (args.json) console.error(line); else console.log(line);
      }
    }
  } finally { await browser.close(); }
  const complete = results.every((r) => r.ok);
  const report = { complete, base, at: new Date().toISOString(), results };
  const md = [`# Health: ${complete ? 'PASS' : 'FAIL'}`, '', `Base: ${base}`, '',
    '| page | width | result | HTTP | unloaded blocks | broken images | page errors | failed resources | overflow | main h1 |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) => `| ${mdText(r.page)} | ${r.width} | ${r.ok ? 'OK' : 'FAIL'} | ${r.status} | ${r.unloadedBlocks?.length ?? '?'} | ${r.brokenImages?.length ?? '?'} | ${r.pageErrors.length} | ${r.responses.length} | ${r.overflow ? `${r.scrollWidth}px` : 'no'} | ${r.h1Count ?? '?'} |`),
    '', '## Fix list', '', ...(complete ? ['Nothing left to fix.'] : results.filter((r) => !r.ok).flatMap((r) => [
      `### ${mdText(r.page)} (${r.width}px)`, ...r.findings.filter((f) => f[0] === 'FAIL').map((f) => `- [ ] ${mdText(f[1])}: ${mdText(f[3])}${f[4] ? ` (${mdText(f[4])})` : ''}`), '',
    ])), ''];
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'health.md'), md.join('\n'));
  fs.writeFileSync(path.join(out, 'health.json'), JSON.stringify(report, null, 2));
  if (args.json) console.log(JSON.stringify(report, null, 2));
  return complete ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
