#!/usr/bin/env node
/*
 * customer-demo: Lighthouse gate, the last pass before sign-off (SKILL.md phase 10a).
 *
 *   node lighthouse.mjs [--run .customer-demo/run.json] [--site <slug>] [--scope "/,/about"]
 *                       [--base https://main--<slug>--scdemos.aem.live] [--runs 3] [--out fid]
 *                       [--pages "/about"] [--target 100]
 *   node lighthouse.mjs --self-test
 *
 * For every scoped demo page, on the PUBLISHED site (aem.live: CDN, compression and caching like
 * the SC's demo; never localhost or aem.page, whose preview overlay costs points), runs Lighthouse
 * for **mobile** (default emulation) and **desktop** (--preset=desktop). Performance is the median
 * of --runs runs (it varies); the other categories come from the same median run.
 *   Must be ≥ --target (100): Performance, Accessibility, Best Practices. SEO is reported only
 *   (demo sites are noindex on purpose).
 * Writes <out>/lighthouse.json and <out>/lighthouse.md (scores + the failing audits per page and
 * form factor = the fix list), updates run.json (`phases.lighthouse`), exits 0 only when every page
 * reaches the target on both form factors.
 * Needs playwright-core, bundled Chromium or installed Chrome, and npx access to lighthouse@12.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { launchChromium } from './lib/pw.mjs';
import { parseArgs } from './lib/site.mjs';

const GATED = ['performance', 'accessibility', 'best-practices'];
const FACTORS = ['mobile', 'desktop'];
const validResult = (r, target) => r?.ok === true && !r.error && Number.isInteger(r.runs) && r.runs > 0
  && Array.isArray(r.perfRuns) && r.perfRuns.length === r.runs && r.perfRuns.every((s) => Number.isFinite(s) && s >= 0 && s <= 100)
  && GATED.every((c) => Number.isFinite(r.scores?.[c]) && r.scores[c] >= target && r.scores[c] <= 100);
const mergeResults = (prior, fresh, scope, binding, target) => {
  const same = prior?.original === binding.original && prior.demo === binding.demo && prior.scopeFingerprint === binding.scopeFingerprint;
  const merged = new Map((same && Array.isArray(prior.results) ? prior.results : []).map((r) => [`${r.page}|${r.factor}`, r]));
  fresh.forEach((r) => merged.set(`${r.page}|${r.factor}`, r));
  return scope.flatMap((p) => FACTORS.map((factor) => {
    const r = merged.get(`${p.demo}|${factor}`) || { page: p.demo, factor, error: 'not run for current scope' };
    return { ...r, ok: !!validResult(r, target) };
  }));
};
const fingerprint = (scope) => createHash('sha256').update(JSON.stringify([...scope].sort((a, b) => a.original.localeCompare(b.original)))).digest('hex');
function selfTest() {
  const scope = [{ original: '/', demo: '/' }, { original: '/about', demo: '/about-us' }];
  const binding = { original: 'https://customer.example', demo: 'https://demo.example', scopeFingerprint: fingerprint(scope) };
  const passing = (page, factor) => ({ page, factor, ok: true, scores: { performance: 100, accessibility: 100, 'best-practices': 100, seo: 50 }, runs: 1, perfRuns: [100] });
  const all = scope.flatMap((p) => FACTORS.map((f) => passing(p.demo, f)));
  const cases = [
    ['full scope passes', { ...binding, results: [] }, all, true],
    ['subset without prior is incomplete', { ...binding, results: [] }, all.slice(0, 2), false],
    ['subset merges prior pages and form factors', { ...binding, results: all }, all.slice(0, 1), true],
    ['new failure replaces prior pass', { ...binding, results: all }, [{ ...all[0], ok: false, error: 'failed' }], false],
    ['changed original drops cached results', { ...binding, original: 'https://another.example', results: all }, all.slice(0, 2), false],
    ['changed demo drops cached results', { ...binding, demo: 'https://another-demo.example', results: all }, all.slice(0, 2), false],
    ['changed mapping drops cached results', { ...binding, scopeFingerprint: fingerprint([{ original: '/other', demo: '/about-us' }]), results: all }, all.slice(0, 2), false],
    ['missing form factor is incomplete', { ...binding, results: all.slice(0, 3) }, [], false],
    ['forged passing flag fails', { ...binding, results: all.map((r) => ({ ...r, scores: { ...r.scores, performance: 40 } })) }, [], false],
    ['missing scores fail', { ...binding, results: all.map((r) => ({ ...r, scores: {} })) }, [], false],
    ['invalid scores fail', { ...binding, results: all.map((r) => ({ ...r, scores: { ...r.scores, performance: null } })) }, [], false],
    ['missing runs fail', { ...binding, results: all.map((r) => ({ ...r, runs: 0 })) }, [], false],
    ['higher target invalidates cached scores', { ...binding, results: all.map((r) => ({ ...r, scores: { ...r.scores, performance: 95 } })) }, [], false],
  ];
  let bad = 0;
  cases.forEach(([name, prior, fresh, expected]) => {
    const merged = mergeResults(prior, fresh, scope, binding, 100);
    const complete = merged.length === scope.length * FACTORS.length && merged.every((r) => validResult(r, 100));
    const ok = complete === expected && merged.length === scope.length * FACTORS.length;
    if (!ok) bad += 1;
    console.log(`${ok ? '✅' : '❌'} ${name}: complete:${complete}, ${merged.length}/${scope.length * FACTORS.length} results`);
  });
  console.log(bad ? `${bad} self-test case(s) misbehave` : `all ${cases.length} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

const args = parseArgs(process.argv.slice(2));
if (args['self-test']) selfTest();
const runFile = args.run || '.customer-demo/run.json';
const run = fs.existsSync(runFile) ? JSON.parse(fs.readFileSync(runFile, 'utf8')) : {};
const site = args.site || run.site;
const base = (args.base || (site ? `https://main--${site}--scdemos.aem.live` : '')).replace(/\/$/, '');
const scope = args.scope ? args.scope.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
  const [o, d] = x.split('=');
  const p = (run.scope || []).find((r) => (r.demo || r.original) === o);
  return { original: p?.original || o, demo: d || o };
}) : (run.scope || []).map((p) => ({ original: p.original, demo: p.demo || p.original }));
const binding = { original: (args.original || run.customerUrl || '').replace(/\/$/, ''), demo: base ? new URL(base).origin : '', scopeFingerprint: fingerprint(scope) };
const reportFile = path.join(args.out || 'fid', 'lighthouse.json');
let prior;
try { prior = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch { prior = null; }
const only = new Set((args.pages || '').split(',').map((x) => x.trim()).filter(Boolean));
const pages = only.size ? scope.filter((p) => only.has(p.original) || only.has(p.demo)) : scope;
const runs = Number(args.runs || 3);
const target = Number(args.target || 100);
const out = args.out || 'fid';
if (!base || !pages.length || !Number.isInteger(runs) || runs < 1 || !Number.isFinite(target) || target < 0 || target > 100) {
  console.error('usage: node lighthouse.mjs --site <slug> --scope "/,/a" (or a run state with site + scope)');
  process.exit(2);
}
if (/localhost|aem\.page/.test(base)) console.warn(`⚠️  ${base}: score the published aem.live site; preview and localhost aren't representative`);

const browser = await launchChromium({ headless: true, args: ['--enable-automation'] });
let chromePath;
try {
  const cdp = await browser.newBrowserCDPSession();
  const command = await cdp.send('Browser.getBrowserCommandLine');
  [chromePath] = command.arguments;
} finally { await browser.close(); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-'));

function lighthouse(url, factor) {
  const file = path.join(tmp, `r-${Date.now()}.json`);
  try {
    execFileSync('npx', ['-y', 'lighthouse@12', url, '--quiet', '--output=json', `--output-path=${file}`,
      '--only-categories=performance,accessibility,best-practices,seo', '--chrome-flags=--headless=new --no-sandbox',
      ...(factor === 'desktop' ? ['--preset=desktop'] : [])], { env: { ...process.env, CHROME_PATH: chromePath }, stdio: 'ignore', timeout: 180000 });
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { error: e.message.split('\n')[0] };
  }
}

const fresh = [];
for (const p of pages) {
  for (const factor of FACTORS) {
    const reports = [];
    for (let i = 0; i < runs; i += 1) {
      const r = lighthouse(new URL(p.demo, `${base}/`).href, factor);
      if (!r.error && !r.runtimeError && GATED.every((c) => Number.isFinite(r.categories?.[c]?.score) && r.categories[c].score >= 0 && r.categories[c].score <= 1 && Array.isArray(r.categories[c].auditRefs)) && r.audits) reports.push(r);
    }
    if (!reports.length) {
      fresh.push({ page: p.demo, factor, error: 'lighthouse failed on every run' });
      console.log(`❌ ${p.demo} ${factor}: lighthouse failed`);
      continue;
    }
    reports.sort((a, b) => a.categories.performance.score - b.categories.performance.score);
    const median = reports[Math.floor(reports.length / 2)];
    const scores = Object.fromEntries(['performance', 'accessibility', 'best-practices', 'seo'].map((c) => [c, Math.round((median.categories[c]?.score ?? 0) * 100)]));
    // the fix list: every audit pulling a gated category below 100
    const failing = GATED.flatMap((c) => median.categories[c].auditRefs
      .filter((ref) => ref.weight > 0 && median.audits[ref.id]?.score !== null && median.audits[ref.id]?.score < 1)
      .map((ref) => {
        const au = median.audits[ref.id];
        // where it happens: element selectors (a11y) or URLs (cookies, issues), first 3
        const where = (au.details?.items || []).slice(0, 3).map((it) => it.node?.selector || it.url || it.source?.url || '').filter(Boolean);
        return { category: c, id: ref.id, title: au.title, display: au.displayValue || '', where };
      }));
    const ok = GATED.every((c) => scores[c] >= target);
    fresh.push({ page: p.demo, factor, scores, ok, runs: reports.length, perfRuns: reports.map((r) => Math.round(r.categories.performance.score * 100)), failing });
    console.log(`${ok ? '✅' : '❌'} ${p.demo} ${factor}: perf ${scores.performance} (runs ${reports.map((r) => Math.round(r.categories.performance.score * 100)).join('/')}) · a11y ${scores.accessibility} · bp ${scores['best-practices']} · seo ${scores.seo} (not gated)`);
  }
}
fs.rmSync(tmp, { recursive: true, force: true });

const results = mergeResults(prior, fresh, scope, binding, target);
const complete = results.length === scope.length * FACTORS.length && results.every((r) => validResult(r, target));
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(reportFile, JSON.stringify({ complete, target, base, ...binding, at: new Date().toISOString(), results }, null, 2));
const md = [`# Lighthouse: ${complete ? 'PASS ✅' : 'FAIL ❌'} (target ${target}; Performance, Accessibility, Best Practices; SEO not gated)`, '',
  `Site: ${base} · median of ${runs} runs per page and form factor`, '',
  '| page | form factor | performance | accessibility | best practices | seo |', '|---|---|---|---|---|---|',
  ...results.map((r) => (r.error ? `| ${r.page} | ${r.factor} | ❌ ${r.error} | | | |`
    : `| ${r.page} | ${r.factor} | ${r.scores.performance} | ${r.scores.accessibility} | ${r.scores['best-practices']} | ${r.scores.seo} |`)), '',
  '## Fix list', '', ...results.filter((r) => r.error).map((r) => `- [ ] ${r.page} (${r.factor}): ${r.error}`), ...(results.some((r) => r.failing?.length) ? results.filter((r) => r.failing?.length).flatMap((r) => [`### ${r.page} (${r.factor})`,
    ...r.failing.map((f) => `- [ ] **${f.category} · ${f.title}**${f.display ? ` (${f.display})` : ''} \`${f.id}\`${f.where.length ? ` → ${f.where.map((w) => `\`${w}\``).join(', ')}` : ''}`), '']) : ['Nothing left to fix.'])];
fs.writeFileSync(path.join(out, 'lighthouse.md'), md.join('\n'));
if (fs.existsSync(runFile)) {
  run.phases = { ...(run.phases || {}), lighthouse: complete ? 'done' : 'running' };
  run.lighthouse = { complete, failing: results.filter((r) => !r.ok).map((r) => `${r.page} ${r.factor}`) };
  fs.writeFileSync(runFile, JSON.stringify(run, null, 2));
}
console.log(complete ? `\n✅ every page reaches ${target} on mobile and desktop (SEO excluded)` : `\n❌ work through ${out}/lighthouse.md, publish, then rerun with --pages "${[...new Set(results.filter((r) => !r.ok).map((r) => r.page))].join(',')}"`);
process.exit(complete ? 0 : 1);
