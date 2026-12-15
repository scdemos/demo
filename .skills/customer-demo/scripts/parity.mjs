#!/usr/bin/env node
/*
 * customer-demo: final parity loop — the definition of done for a migration (SKILL.md phase 12).
 *
 *   node parity.mjs [--run .customer-demo/run.json] [--original https://customer.com/section]
 *                   [--scope "/,/about=/about-us"] [--demo http://localhost:3000] [--out fid]
 *                   [--pages "/about"] [--no-404] [--recapture-original] [--headed] [--review fid/review.json] [--site <slug>]
 *
 * The scope always includes a synthetic missing path (shown as "404"); --no-404 skips it.
 * Scope comes from the run state (`scope: [{ original, demo }]`, `customerUrl`) or --scope
 * ("<original path>=<demo path>", demo defaults to the same path). For each page and for both widths
 * (1440 and 390 px) it captures the original (once; reused unless --recapture-original) and the demo
 * on localhost (always fresh, with --interact, light scheme like the original), runs compare.mjs
 * --final (which includes "brand look": fonts, colours, CTA shape, logo; and "media source": no base
 * stock images, no hotlinks; the base demo's media hashes are cached in <out>/base-media.json), plus a dark-OS pass at 1440 that only counts color scheme + readability, and writes:
 *   <out>/parity.json   { complete, iteration, pages: [{ original, demo, columns, fails }] }
 *   <out>/parity.md     the parity matrix (page × design, content, look & feel, functionality)
 *                       and the FIX LIST: every failing check with its evidence, page by page
 * It updates run.json (`phases.parity`, `parity`) and exits 0 only when every page passes everything.
 * Loop: fix what the fix list says → rerun with --pages "<failed pages>" → repeat (max 3 rounds per
 * page, then the SC decides). Never say the migration is complete while this exits non-zero.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { HERE, parseArgs } from './lib/site.mjs';
import { demoUrl } from './lib/dev.mjs';

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-'));
  const mock = path.join(tmp, 'mock.mjs');
  fs.writeFileSync(mock, `
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const config = JSON.parse(fs.readFileSync(process.env.PARITY_FIXTURE, 'utf8'));
const slug = (p) => p === '/' ? 'home' : p.replace(/^\\/|\\/$/g, '').replace(/\\//g, '_');
globalThis.fetch = async () => ({ status: 200, text: async () => '<title>Fixture</title>', json: async () => ({ data: [] }) });
cp.execFileSync = (exe, list) => {
  const script = path.basename(list[0]);
  const a = Object.fromEntries(list.slice(1).flatMap((v, i, all) => v.startsWith('--') ? [[v.slice(2), all[i + 1]]] : []));
  fs.appendFileSync(config.events, JSON.stringify({ script, a }) + '\\n');
  const dark = a.scheme === 'dark' || /dark/.test(a.json || '');
  if (script === 'capture.mjs') {
    if (config.captureFail === 'all' || config.captureFail === (dark ? 'dark' : /orig/.test(a.out) ? 'original' : 'demo')) throw new Error('fake capture failure');
    for (const p of a.pages.split(',')) {
      if ((dark && config.darkCaptureMissing) || (config.captureMissing && p === config.captureMissing)) continue;
      const dir = path.join(a.out, slug(p));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'full.png'), 'fixture');
      fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ url: new URL(p, a.base).href }));
    }
  } else if (script === 'compare.mjs') {
    if (config.compareMissing === 'all' || (dark && config.compareMissing === 'dark')) return '';
    const results = a.map.split(',').map((m) => {
      const [slug, demoSlug] = m.split('=');
      return { slug, demoSlug, checks: ['header items', 'headings', 'color scheme', 'readability', 'functionality'].map((name) => ({ name, ok: true, detail: 'fixture' })) };
    }).filter((r) => !(config.omit === r.slug || (dark && config.darkOmit === r.slug)));
    fs.writeFileSync(a.json, JSON.stringify(results));
    if (config.compareFail === 'all' || (dark && config.compareFail === 'dark')) throw new Error('fake compare failure');
  }
  return '';
};
syncBuiltinESMExports();
`);
  const cases = [
    ['faithful round', {}, true],
    ['404 pair required', {}, true],
    ['404 opt-out', { no404: true }, true],
    ['all captures fail (end-to-end)', { captureFail: 'all', stale: true }, false],
    ['original capture fails', { captureFail: 'original' }, false],
    ['demo capture fails', { captureFail: 'demo' }, false],
    ['compare exits nonzero with passing JSON', { compareFail: 'all' }, false],
    ['stale compare JSON is rejected', { compareMissing: 'all', stale: true }, false],
    ['missing page result', { omit: 'about' }, false, 'not captured'],
    ['missing page capture', { captureMissing: '/about' }, false, 'not captured'],
    ['dark capture fails', { captureFail: 'dark' }, false],
    ['dark capture missing', { darkCaptureMissing: true }, false, 'not captured'],
    ['dark JSON missing', { compareMissing: 'dark', stale: true }, false],
    ['dark compare exits nonzero', { compareFail: 'dark' }, false],
    ['dark page missing', { darkOmit: 'about' }, false, 'not captured'],
    ['subset keeps unrun scope failing', { subset: true }, false, 'not captured'],
    ['subset merges same run', { subset: true, prior: 'same' }, true],
    ['changed original drops prior results', { subset: true, prior: 'original' }, false],
    ['changed demo drops prior results', { subset: true, prior: 'demo' }, false],
    ['changed mapping drops prior results', { subset: true, prior: 'scope' }, false],
    ['original URL cache mismatch is recaptured', { wrongCache: true }, true],
    ['deep base and font substitutes reach children', { deep: true }, true],
  ];
  let bad = 0;
  const self = fileURLToPath(import.meta.url);
  cases.forEach(([name, opts, expected, detail], i) => {
    const out = path.join(tmp, String(i));
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'base-media.json'), '[]');
    const events = path.join(out, 'events.jsonl');
    const config = path.join(out, 'fixture.json');
    fs.writeFileSync(config, JSON.stringify({ ...opts, events }));
    const original = opts.deep ? 'https://customer.example/institutional/us/en' : 'https://customer.example';
    const scope = opts.deep ? [{ original: '/institutional/us/en/about', demo: '/about' }] : [{ original: '/', demo: '/' }, { original: '/about', demo: '/about' }];
    const runFile = path.join(out, 'run.json');
    fs.writeFileSync(runFile, JSON.stringify({ customerUrl: original, scope, brand: { fontSubstitutes: { 'customer font': 'open font' } } }));
    if (opts.stale) ['compare-1440.json', 'compare-390.json', 'compare-dark.json'].forEach((f) => fs.writeFileSync(path.join(out, f), JSON.stringify([{ slug: 'home', checks: [] }, { slug: 'about', checks: [] }])));
    const command = ['--import', mock, self, '--run', runFile, '--demo', 'https://demo.example', '--out', out, ...(opts.subset ? ['--pages', '/'] : []), ...(opts.no404 ? ['--no-404'] : [])];
    if (opts.prior) {
      // Seed a real passing report, then alter only its run binding.
      execFileSync(process.execPath, ['--import', mock, self, '--run', runFile, '--demo', 'https://demo.example', '--out', out], { env: { ...process.env, PARITY_FIXTURE: config } });
      const priorFile = path.join(out, 'parity.json');
      const prior = JSON.parse(fs.readFileSync(priorFile, 'utf8'));
      if (opts.prior === 'original') prior.original = 'https://another.example';
      if (opts.prior === 'demo') prior.demo = 'https://another-demo.example';
      if (opts.prior === 'scope') prior.scopeFingerprint = 'different';
      fs.writeFileSync(priorFile, JSON.stringify(prior));
    }
    if (opts.wrongCache) [1440, 390].forEach((w) => {
      const dir = path.join(out, `orig-${w}`, 'home');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'full.png'), 'old');
      fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ url: 'https://old.example/' }));
    });
    let status = 0;
    try { execFileSync(process.execPath, command, { env: { ...process.env, PARITY_FIXTURE: config }, stdio: 'pipe' }); } catch (e) { status = e.status; }
    const report = fs.existsSync(path.join(out, 'parity.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'parity.json'), 'utf8')) : null;
    const calls = fs.readFileSync(events, 'utf8').trim().split('\n').map((x) => JSON.parse(x));
    const ok = report?.complete === expected && status === (expected ? 0 : 1)
      && (!detail || report.pages.some((p) => p.fails.some((f) => f.detail.includes(detail))))
      && (opts.no404 ? report.pages.every((p) => p.name !== '404') : report.pages.some((p) => p.name === '404'))
      && (!opts.wrongCache || calls.some((c) => c.script === 'capture.mjs' && /orig/.test(c.a.out) && c.a.pages.split(',').includes('/')))
      && (!opts.deep || (calls.filter((c) => c.script === 'capture.mjs' && /orig/.test(c.a.out)).every((c) => c.a.base === 'https://customer.example' && c.a.pages.split(',').includes(scope[0].original))
        && calls.some((c) => c.script === 'compare.mjs' && c.a['font-map'] === 'customer font=open font')));
    if (!ok) bad += 1;
    console.log(`${ok ? '✅' : '❌'} ${name}: exit ${status}, complete:${report?.complete}`);
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(bad ? `${bad} self-test case(s) misbehave` : `all ${cases.length} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

const args = parseArgs(process.argv.slice(2));
if (args['self-test']) selfTest();
const runFile = args.run || '.customer-demo/run.json';
const run = fs.existsSync(runFile) ? JSON.parse(fs.readFileSync(runFile, 'utf8')) : {};
const original = (args.original || run.customerUrl || '').replace(/\/$/, '');
const demo = new URL(await demoUrl(args)).origin;
const out = args.out || 'fid';
const requestedScope = args.scope
  ? args.scope.split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const [o, d] = x.split('='); return { original: o, demo: d || o }; })
  : (run.scope || []).map((x) => ({ original: x.original, demo: x.demo || x.original }));
if (!original || !requestedScope.length) {
  console.error('usage: node parity.mjs --original <customer url> --scope "/,/a=/b" (or a run state with customerUrl + scope)');
  process.exit(2);
}
const notFoundPath = '/customer-demo-404-check-7f3a';
const scope = requestedScope.map((p) => ({ original: new URL(p.original, `${original}/`).pathname, demo: new URL(p.demo, `${demo}/`).pathname }));
if (args['no-404'] !== 'true' && !scope.some((p) => p.original === notFoundPath)) scope.push({ original: notFoundPath, demo: notFoundPath, name: '404' });
const scopeFingerprint = createHash('sha256').update(JSON.stringify([...scope].sort((a, b) => a.original.localeCompare(b.original)))).digest('hex');
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const captured = (dir, p, base) => readJson(path.join(dir, slug(p), 'page.json'))?.url === new URL(p, base).href && fs.existsSync(path.join(dir, slug(p), 'full.png'));
const only = new Set((args.pages || '').split(',').map((x) => x.trim()).filter(Boolean));
const pages = only.size ? scope.filter((p) => p.name === '404' || only.has(p.original) || only.has(p.demo)) : scope;
const slug = (p) => (p === '/' ? 'home' : p.replace(/^\/|\/$/g, '').replace(/\//g, '_'));
const node = (script, list) => {
  try {
    return { ok: true, out: execFileSync(process.execPath, [path.join(HERE, '..', script), ...list], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) { return { ok: false, out: `${e.stdout || ''}${e.stderr || ''}` }; }
};

// the demo is judged on local code: localhost must be up (aem up) and serve THIS demo, not another project
const site = args.site || run.site;
const title = async (url) => ((await (await fetch(url, { signal: AbortSignal.timeout(15000) })).text()).match(/<title>([^<]*)<\/title>/i)?.[1] || '').trim();
try {
  const r = await fetch(`${demo}/`, { signal: AbortSignal.timeout(10000) });
  if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
  if (site && /localhost|127\.0\.0\.1/.test(demo)) {
    const [local, remote] = await Promise.all([title(`${demo}${scope[0].demo}`), title(`https://main--${site}--scdemos.aem.page${scope[0].demo}`)]);
    if (local !== remote) {
      console.error(`❌ ${demo} serves "${local}", but scdemos/${site} is "${remote}": another project is on that port. Stop it, or run aem up in the demo repo on another port and pass --demo http://localhost:<port>`);
      process.exit(2);
    }
  }
} catch (e) {
  console.error(`❌ ${demo} isn't answering (${e.message}). Start the dev server in the demo repo: aem up`);
  process.exit(2);
}

// which matrix column each compare check belongs to
const COLUMN = {
  'header layout': 'design', 'header items': 'design', 'footer links': 'design', 'side rail': 'design', layout: 'design', carousels: 'design', 'section count': 'design',
  headings: 'content', text: 'content', media: 'content', provenance: 'content', buttons: 'content', 'forms & inputs': 'content', 'page exists': 'content', 'not found page': 'content',
  'color scheme': 'look & feel', readability: 'look & feel', review: 'look & feel', 'brand look': 'look & feel', 'media source': 'look & feel',
  functionality: 'functionality', health: 'functionality',
};
const COLUMNS = ['design', 'content', 'look & feel', 'functionality'];

// base demo media (DA content hashes): a demo image with one of these hashes is base stock, not the customer's.
// Collected once from the base site's published pages and cached.
const baseMediaFile = path.join(out, 'base-media.json');
if (!fs.existsSync(baseMediaFile)) {
  const BASE = 'https://main--demo--scdemos.aem.live';
  const hashes = new Set();
  try {
    const idx = await (await fetch(`${BASE}/query-index.json?limit=1000`, { signal: AbortSignal.timeout(20000) })).json();
    const paths = ['/', '/nav', '/footer', '/fragments/nav', '/fragments/footer', ...(idx.data || []).map((r) => r.path)];
    for (let i = 0; i < paths.length; i += 8) {
      await Promise.all(paths.slice(i, i + 8).map(async (p) => {
        const r = await fetch(`${BASE}${p === '/' ? '/index' : p}.plain.html`, { signal: AbortSignal.timeout(15000) }).catch(() => null);
        if (r?.ok) [...(await r.text()).matchAll(/media_([0-9a-f]{20,})/g)].forEach((m) => hashes.add(m[1]));
      }));
    }
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(baseMediaFile, JSON.stringify([...hashes]));
    console.log(`base demo media: ${hashes.size} images from ${paths.length} pages (cached in ${baseMediaFile})`);
  } catch (e) { console.log(`⚠️ couldn't read the base demo's media (${e.message}): the media-source check only catches hotlinks this round`); }
}

const map = pages.map((p) => `${slug(p.original)}=${slug(p.demo)}`).join(',');
const fontMap = Object.entries(run.brand?.fontSubstitutes || {}).map(([a, b]) => `${a}=${b}`).join(',');
const results = new Map(pages.map((p) => [slug(p.original), { ...p, fails: [] }]));
const fail = (p, width, check, detail, column = 'functionality') => results.get(slug(p.original)).fails.push({ width, check, column, detail, evidence: `${out}/fidelity-${width === '1440 dark' ? 'dark' : width}.html#${slug(p.original)}` });
const collect = (width, json, command, d, dark = false) => {
  const rows = readJson(json);
  pages.forEach((p) => {
    // compare exits 1 when checks fail. A nonzero exit is a broken command only when no report came
    // back or the report has no failing check to explain it (the dark pass then filters to its checks)
    const explained = Array.isArray(rows) && rows.some((x) => x?.checks?.some((c) => c?.ok === false));
    if (!command.ok && !explained) fail(p, width, 'compare', `compare command failed: ${command.out.split('\n').slice(-5).join(' ')}`);
    if (!captured(d, p.demo, demo)) fail(p, width, 'page exists', 'not captured: missing or mismatched demo capture', 'content');
    const matches = Array.isArray(rows) ? rows.filter((r) => r?.slug === slug(p.original)) : [];
    const r = matches[0];
    if (matches.length !== 1 || r.demoSlug !== slug(p.demo) || !Array.isArray(r.checks) || !r.checks.length || r.checks.some((c) => !c || typeof c.ok !== 'boolean')) {
      fail(p, width, 'page exists', 'not captured: no valid fresh comparison for this page', 'content');
      return;
    }
    const required = dark ? ['color scheme', 'readability'] : COLUMNS;
    required.forEach((c) => {
      if (!r.checks.some((x) => (dark ? x.name : COLUMN[x.name]) === c)) fail(p, width, 'unverified', `not captured: comparison has no ${c} result`, dark ? 'look & feel' : c);
    });
    r.checks.filter((c) => !c.ok && (!dark || ['page exists', 'color scheme', 'readability'].includes(c.name)))
      .forEach((c) => fail(p, width, c.name, c.detail, COLUMN[c.name] || 'design'));
  });
};
fs.mkdirSync(out, { recursive: true });
for (const width of [1440, 390]) {
  const o = path.join(out, `orig-${width}`);
  const d = path.join(out, `demo-${width}`);
  const missingOrig = pages.filter((p) => args['recapture-original'] === 'true' || !captured(o, p.original, original));
  missingOrig.forEach((p) => fs.rmSync(path.join(o, slug(p.original)), { recursive: true, force: true }));
  pages.forEach((p) => fs.rmSync(path.join(d, slug(p.demo)), { recursive: true, force: true }));
  const json = path.join(out, `compare-${width}.json`);
  const html = path.join(out, `fidelity-${width}.html`);
  [json, html].forEach((file) => fs.rmSync(file, { force: true }));
  if (missingOrig.length) {
    console.log(`capturing original ${width}px: ${missingOrig.map((p) => p.original).join(', ')}`);
    const r = node('capture.mjs', ['--base', new URL(original).origin, '--pages', missingOrig.map((p) => p.original).join(','), '--out', o, '--width', String(width), '--interact', ...(args.headed === 'false' ? [] : ['--headed'])]);
    if (!r.ok) missingOrig.forEach((p) => fail(p, width, 'capture', `original capture command failed: ${r.out.split('\n').slice(-5).join(' ')}`));
  }
  console.log(`capturing demo ${width}px (${demo}): ${pages.map((p) => p.demo).join(', ')}`);
  const rd = node('capture.mjs', ['--base', demo, '--pages', pages.map((p) => p.demo).join(','), '--out', d, '--width', String(width), '--interact']);
  if (!rd.ok) pages.forEach((p) => fail(p, width, 'capture', `demo capture command failed: ${rd.out.split('\n').slice(-5).join(' ')}`));
  const staged = path.join(out, `.stage-${width}`);
  fs.rmSync(staged, { recursive: true, force: true });
  fs.mkdirSync(staged, { recursive: true });
  pages.forEach((p) => {
    if (captured(o, p.original, original)) fs.cpSync(path.join(o, slug(p.original)), path.join(staged, slug(p.original)), { recursive: true });
    else fail(p, width, 'page exists', 'not captured: missing or mismatched original capture', 'content');
  });
  const rc = node('compare.mjs', ['--original', staged, '--demo', d, '--out', html, '--map', map, '--final', '--json', json,
    '--scope', pages.map((p) => p.original).join(','), '--not-found', notFoundPath, '--font-map', fontMap, '--base-media', baseMediaFile, ...(args.review ? ['--review', args.review] : []), ...(args.waivers ? ['--waivers', args.waivers] : [])]);
  collect(width, json, rc, d);
}

// dark OS: missing evidence fails; only scheme, readability and page existence count here.
{
  const d = path.join(out, 'demo-1440-dark');
  pages.forEach((p) => fs.rmSync(path.join(d, slug(p.demo)), { recursive: true, force: true }));
  const json = path.join(out, 'compare-dark.json');
  const html = path.join(out, 'fidelity-dark.html');
  [json, html].forEach((file) => fs.rmSync(file, { force: true }));
  console.log(`capturing demo 1440px on a dark OS: ${pages.map((p) => p.demo).join(', ')}`);
  const rd = node('capture.mjs', ['--base', demo, '--pages', pages.map((p) => p.demo).join(','), '--out', d, '--width', '1440', '--scheme', 'dark']);
  if (!rd.ok) pages.forEach((p) => fail(p, '1440 dark', 'capture', `dark capture command failed: ${rd.out.split('\n').slice(-5).join(' ')}`));
  const rc = node('compare.mjs', ['--original', path.join(out, '.stage-1440'), '--demo', d, '--out', html, '--map', map, '--json', json]);
  collect('1440 dark', json, rc, d, true);
}

// merge with earlier rounds (pages not rerun keep their last result)
const parityFile = path.join(out, 'parity.json');
const cached = readJson(parityFile);
const prev = cached?.original === original && cached.demo === demo && cached.scopeFingerprint === scopeFingerprint && Array.isArray(cached.pages) ? cached : { pages: [], iteration: 0 };
const merged = new Map(prev.pages.filter((p) => p && scope.some((s) => s.original === p.original && s.demo === p.demo) && Array.isArray(p.fails) && COLUMNS.every((c) => ['pass', 'fail'].includes(p.columns?.[c]))).map((p) => [p.original, p]));
results.forEach((r) => {
  const before = merged.get(r.original);
  const columns = Object.fromEntries(COLUMNS.map((c) => [c, r.fails.some((f) => f.column === c) ? 'fail' : 'pass']));
  merged.set(r.original, { ...r, columns, rounds: (before?.rounds || 0) + 1 });
});
const all = scope.map((p) => merged.get(p.original) || { ...p, columns: Object.fromEntries(COLUMNS.map((c) => [c, 'fail'])), fails: [{ check: 'page exists', column: 'content', width: 'all', detail: 'not captured: page has no results for this run', evidence: '' }], rounds: 0 });
const complete = all.every((p) => !p.fails.length && COLUMNS.every((c) => p.columns[c] === 'pass'));
const parity = { complete, iteration: prev.iteration + 1, at: new Date().toISOString(), original, demo, scopeFingerprint, pages: all };
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(parityFile, JSON.stringify(parity, null, 2));

const icon = (v) => ({ pass: '✅', fail: '❌' }[v] || '⏳');
const md = [`# Parity: ${complete ? 'COMPLETE ✅' : 'NOT COMPLETE ❌'} (round ${parity.iteration}, ${parity.at})`, '',
  `Original: ${original} · Demo: ${demo} · widths 1440 + 390 (+ dark OS at 1440) · interactions exercised`, '',
  `| page | ${COLUMNS.join(' | ')} | rounds |`, `|---|${COLUMNS.map(() => '---').join('|')}|---|`,
  ...all.map((p) => `| ${p.name || p.original}${p.demo !== p.original ? ` → ${p.demo}` : ''} | ${COLUMNS.map((c) => icon(p.columns[c])).join(' | ')} | ${p.rounds} |`), '',
  '## Fix list', '', ...(all.some((p) => p.fails.length) ? all.filter((p) => p.fails.length).flatMap((p) => [`### ${p.name || p.original}${p.rounds >= 3 ? ' — 3 rounds: ask the SC' : ''}`,
    ...p.fails.map((f) => `- [ ] **${f.column} · ${f.check} @${f.width}px**: ${f.detail} (${f.evidence})`), '']) : ['Nothing left to fix.'])];
fs.writeFileSync(path.join(out, 'parity.md'), md.join('\n'));

if (fs.existsSync(runFile) || run.scope) {
  run.phases = { ...(run.phases || {}), parity: complete ? 'done' : 'running' };
  run.parity = { complete, iteration: parity.iteration, failing: all.filter((p) => p.fails.length).map((p) => p.original) };
  fs.mkdirSync(path.dirname(runFile), { recursive: true });
  fs.writeFileSync(runFile, JSON.stringify(run, null, 2));
}
console.log(md.slice(0, 6 + all.length).join('\n'));
console.log(complete ? '\n✅ parity complete: the migration may be reported as done' : `\n❌ not complete: work through ${out}/parity.md (fix list), then rerun with --pages "${all.filter((p) => p.fails.length).map((p) => p.original).join(',')}"`);
process.exit(complete ? 0 : 1);
