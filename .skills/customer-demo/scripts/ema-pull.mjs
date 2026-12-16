#!/usr/bin/env node
/*
 * customer-demo: bring EMA's site code home. EMA builds in its own workspace; its download_files
 * tool returns each file under a `===== <path> (utf8|base64, N bytes) =====` header (large results
 * spill to a log file). This splits that output back into files in the repo, byte-checked.
 *
 *   node ema-pull.mjs <download_files output or spill log> [more logs] [--dry-run] [--allow "blocks/,styles/"] [--json]
 *   node ema-pull.mjs --self-test
 *
 * Writes only site code: blocks/, styles/, fonts/, templates/, favicon.ico (and scripts/ with a WARN:
 * shared.js / scripts.js changes need a reason, and never a hack for EMA's local /content preview).
 * Refuses scripts/aem.js, head.html, package.json, package-lock.json and anything outside the repo.
 * Skips EMA's working files (tools/importer/, .migration/, content/, import reports) and icons/
 * (they belong in the DA site's /icons folder: site-tab.js putIcon).
 * Exit 1 if a file's byte count doesn't match its header, or nothing was written.
 * Then: `git add -N` the new files, review `git diff`, npm run lint, reviewers (SKILL.md phase 5).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HEADER = /^={3,} (.+?) \((utf-?8|base64|text|binary)[,;]? *(\d+) bytes\) ={3,}\s*$/;
const ALLOW = ['blocks/', 'styles/', 'fonts/', 'templates/', 'scripts/', 'favicon.ico'];
const REFUSE = /^(scripts\/aem\.js|head\.html|package(-lock)?\.json|\.github\/|\.husky\/|\.skills\/|node_modules\/)/;
const SKIP = /^(tools\/importer\/|\.migration\/|content\/|migration-work\/|import-?reports?\/|catalog\/)/;

/** Parse download_files output → [{ path, encoding, bytes, body }]. */
export function parse(text) {
  const files = [];
  let cur = null;
  text.split('\n').forEach((line) => {
    const m = line.match(HEADER);
    if (m) {
      if (cur) files.push(cur);
      cur = { path: m[1].trim(), encoding: /base64|binary/.test(m[2]) ? 'base64' : 'utf8', bytes: Number(m[3]), lines: [] };
    } else if (cur) cur.lines.push(line);
  });
  if (cur) files.push(cur);
  return files.map((f) => {
    let body = f.lines.join('\n');
    // the tool separates files with a blank line; utf8 bodies are matched on their declared size
    if (f.encoding === 'utf8') {
      const buf = Buffer.from(body, 'utf8');
      if (buf.length > f.bytes) body = buf.subarray(0, f.bytes).toString('utf8');
    } else body = body.replace(/\s+/g, '');
    return { path: f.path, encoding: f.encoding, bytes: f.bytes, body };
  });
}

/** Decide what happens to one file → { action: write|skip|refuse, reason, warn? } */
export function classify(p, allow = ALLOW) {
  // one canonical form, used for the decision AND the write: no backslashes, no ./ or ../ segments
  const norm = path.posix.normalize(p);
  if (!/^[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/.test(p)) return { action: 'refuse', reason: 'file name has characters outside [A-Za-z0-9._@+-/]' };
  if (/\\|%|\0/.test(p) || norm !== p || norm.startsWith('../') || norm.startsWith('/') || path.isAbsolute(p)) return { action: 'refuse', reason: 'outside the repo or not a canonical path' };
  if (REFUSE.test(norm)) return { action: 'refuse', reason: 'protected file (AGENTS.md: do not modify)' };
  if (SKIP.test(norm)) return { action: 'skip', reason: "EMA's working files" };
  // icons live in the DA site's /icons folder (authors swap them there); a repo copy would override it
  if (/^icons\//.test(norm)) return { action: 'skip', reason: 'icons go to the DA /icons folder: site-tab.js putIcon (not git)' };
  if (!allow.some((a) => norm.startsWith(a))) return { action: 'skip', reason: `not site code (allowed: ${allow.join(' ')})` };
  if (/^scripts\/(scripts|shared)\.js$/.test(norm)) return { action: 'write', warn: `${norm} changed: keep it only with a reason; revert hacks for EMA's local /content preview` };
  return { action: 'write' };
}

function selfTest() {
  const js = 'export default function decorate(block) {\n  block.classList.add("x");\n}\n';
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
  const log = [
    `===== blocks/hero/hero.js (utf8, ${Buffer.byteLength(js)} bytes) =====`, js,
    `===== fonts/logo.png (base64, 8 bytes) =====`, png, '',
    '===== icons/logo.svg (utf8, 6 bytes) =====', '<svg/>', '',
    '===== scripts/aem.js (utf8, 3 bytes) =====', 'x()', '',
    '===== tools/importer/import.js (utf8, 2 bytes) =====', 'x;', '',
    '===== ../evil.js (utf8, 2 bytes) =====', 'x;', '',
  ].join('\n');
  const files = parse(log);
  const got = Object.fromEntries(files.map((f) => [f.path, classify(f.path).action]));
  const hero = files.find((f) => f.path === 'blocks/hero/hero.js');
  const logo = files.find((f) => f.path === 'fonts/logo.png');
  const cases = [
    ['6 files parsed', files.length === 6],
    ['icon skipped (DA)', got['icons/logo.svg'] === 'skip'],
    ['utf8 body exact', hero && Buffer.byteLength(hero.body) === hero.bytes && hero.body === js],
    ['base64 decodes', logo && Buffer.from(logo.body, 'base64').length === 8],
    ['block written', got['blocks/hero/hero.js'] === 'write'],
    ['aem.js refused', got['scripts/aem.js'] === 'refuse'],
    ['importer skipped', got['tools/importer/import.js'] === 'skip'],
    ['traversal refused', got['../evil.js'] === 'refuse'],
    ['backslash trick refused', classify('styles\\x/../.mcp.json').action === 'refuse'],
    ['dot-dot inside refused', classify('styles/../.mcp.json').action === 'refuse'],
    ['encoded refused', classify('styles/%2e%2e/x.css').action === 'refuse'],
    ['shell chars refused', classify('styles/x;echo HI;#').action === 'refuse' && classify('styles/$(id).css').action === 'refuse' && classify("styles/a b'.css").action === 'refuse'],
    ['shared.js warns', !!classify('scripts/shared.js').warn],
  ];
  // end to end into a temp repo, with a wrong byte count that must fail
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ema-pull-'));
  fs.writeFileSync(path.join(tmp, 'log.txt'), log.replace(`(utf8, ${Buffer.byteLength(js)} bytes)`, `(utf8, ${Buffer.byteLength(js) + 5} bytes)`));
  let failed = false;
  try { execFileSync(process.execPath, [fileURLToPath(import.meta.url), path.join(tmp, 'log.txt'), '--root', tmp], { stdio: 'pipe' }); } catch { failed = true; }
  cases.push(['size mismatch fails', failed]);
  // symlinks on the destination path: a folder alias onto a protected file, and a file pointing outside
  fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'scripts', 'aem.js'), 'core');
  fs.symlinkSync(path.join(tmp, 'scripts'), path.join(tmp, 'styles', 'alias'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ema-pull-out-'));
  fs.writeFileSync(path.join(outside, 'x.css'), 'keep');
  fs.symlinkSync(path.join(outside, 'x.css'), path.join(tmp, 'styles', 'site.css'));
  fs.writeFileSync(path.join(tmp, 'link.txt'), ['===== styles/alias/aem.js (utf8, 4 bytes) =====', 'evil', '', '===== styles/site.css (utf8, 4 bytes) =====', 'evil', ''].join('\n'));
  try { execFileSync(process.execPath, [fileURLToPath(import.meta.url), path.join(tmp, 'link.txt'), '--root', tmp], { stdio: 'pipe' }); } catch { /* exit 1: nothing written */ }
  cases.push(['symlinks not followed', fs.readFileSync(path.join(tmp, 'scripts', 'aem.js'), 'utf8') === 'core' && fs.readFileSync(path.join(outside, 'x.css'), 'utf8') === 'keep']);
  fs.rmSync(outside, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  let bad = 0;
  cases.forEach(([n, ok]) => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'BAD '} ${n}`); });
  console.log(bad ? `\n${bad} self-test case(s) wrong` : `\nall ${cases.length} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
if (argv.includes('--self-test')) selfTest();
const logs = argv.filter((a, i) => !a.startsWith('--') && !['--allow', '--root'].includes(argv[i - 1]));
if (!logs.length) {
  console.error('usage: node ema-pull.mjs <download_files output> [...] [--dry-run] [--allow "blocks/,styles/"] [--json] | --self-test');
  process.exit(2);
}
const root = path.resolve(opt('root') || '.');
const allow = opt('allow') ? opt('allow').split(',').map((x) => x.trim()).filter(Boolean) : ALLOW;
const dry = argv.includes('--dry-run');
const report = [];
logs.forEach((log) => parse(fs.readFileSync(log, 'utf8')).forEach((f) => {
  const c = classify(f.path, allow);
  const buf = Buffer.from(f.body, f.encoding);
  const row = { path: f.path, ...c, bytes: buf.length, expected: f.bytes };
  if (c.action === 'write' && buf.length !== f.bytes) { row.action = 'error'; row.reason = `got ${buf.length} bytes, header says ${f.bytes} (truncated output? download it again on its own)`; }
  if (row.action === 'write' && !dry) {
    const dest = path.join(root, f.path);
    // no symlink anywhere on the way (folders or the file itself): it could lead outside the repo or
    // alias a protected file
    const parts = f.path.split('/');
    const linked = parts.some((_, i) => {
      const p = path.join(root, ...parts.slice(0, i + 1));
      try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
    });
    if (!dest.startsWith(`${root}${path.sep}`) || linked) { row.action = 'refuse'; row.reason = linked ? 'a symlink on the destination path' : 'outside the repo'; } else {
      row.new = !fs.existsSync(dest);
      row.changed = row.new || !fs.readFileSync(dest).equals(buf);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }
  }
  report.push(row);
}));
const icon = { write: '✅', skip: '·', refuse: '⛔', error: '❌' };
if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  report.forEach((r) => console.log(`${icon[r.action]} ${r.path} ${r.action === 'write' ? `${r.bytes} B${r.new ? ' (new)' : r.changed === false ? ' (unchanged)' : ''}` : `— ${r.reason}`}${r.warn ? `\n   ⚠️ ${r.warn}` : ''}`));
  const n = (a) => report.filter((r) => r.action === a).length;
  console.log(`\n${dry ? 'dry run: would write' : 'wrote'} ${n('write')}, skipped ${n('skip')}, refused ${n('refuse')}, errors ${n('error')}`);
  const fresh = report.filter((r) => r.new).map((r) => r.path);
  const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  if (fresh.length) console.log(`next: git add -N -- ${fresh.map(q).join(' ')} && git diff --stat && npm run lint`);
}
process.exit(report.some((r) => r.action === 'error') || !report.some((r) => r.action === 'write') ? 1 : 0);
