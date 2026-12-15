#!/usr/bin/env node
/*
 * customer-demo: check a message before it goes to EMA (the adobe-aem-ema chat agent).
 *
 *   node ema-message-check.mjs ema/03-content-fixes.held.md [--site <slug>]   # exit 1 on any FAIL
 *   node ema-message-check.mjs --next [--dir ema]     # the next held message to send (lowest NN), checked
 *   node ema-message-check.mjs --self-test
 *
 * Messages live in ema/NN-<topic>.held.md while an EMA turn runs, and are renamed .sent.md once sent
 * (SKILL.md phase 5, references/ema-brief.md). Rules:
 *  - FAIL replay trigger: EMA drops (busy) or reruns (idle, catalog/ exists) a message that pairs a replay
 *    verb (repeat, redo, rerun, restart, run again, do again) with a catalog word (analysis, analyze,
 *    templating, template discovery, tuning, name templates, block cataloging, catalog blocks, block
 *    identification) in one sentence, even negated ("don't repeat the analysis"). Reword it.
 *  - FAIL publish/push request: the SC publishes, syncs and pushes after review, never EMA.
 *  - FAIL wrong site: a scdemos site other than --site (or the base demo) is named as the target.
 *  - FAIL auto-migration: submit_auto_migration creates a new site; EMA chat on this site only.
 *  - WARN size: over 6000 characters (EMA follows short, numbered lists better; split it).
 */
import fs from 'node:fs';
import path from 'node:path';

const REPLAY = /\b(repeat(?:ing|ed)?|re-?do(?:ing)?|re-?run(?:ning)?|restart(?:ing|ed)?|(?:run|running|do|doing)\b[^.!?\n]{0,60}?\bagain)\b/i;
const CATALOG = /\b(analys[ie]s|analy[sz]e|analy[sz]ing|page analysis|templating|template discovery|tuning|name templates|block catalog(?:u?ing)?|catalog(?:ue)? blocks|block identification)\b/i;
const PUBLISH = /\b(please |now |then |and )?(publish|push to (?:main|origin|github)|git push|push_content_to_da|sync (?:it |the content )?to da)\b/i;
const NEGATED = /\b(don'?t|do not|never|no|without|not)\b[^.!?\n]{0,40}$/i;

export function checkMessage(body, { site } = {}) {
  const out = [];
  const sentences = body.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  sentences.forEach((s) => {
    if (REPLAY.test(s) && CATALOG.test(s)) {
      out.push(['FAIL', 'ema:replay-trigger', `"${s.slice(0, 120)}" pairs "${s.match(REPLAY)[0]}" with "${s.match(CATALOG)[0]}": EMA treats it as a replay command (even negated). Name the concrete change instead, e.g. "change the hero on /about to …"`]);
    }
    const pub = s.match(PUBLISH);
    if (pub && !NEGATED.test(s.slice(0, pub.index))) {
      out.push(['FAIL', 'ema:publish', `"${s.slice(0, 120)}" asks EMA to ${pub[2]}: the SC reviews, syncs, publishes and pushes. Say "don't publish, sync or push" instead`]);
    }
    if (/submit_auto_migration|auto[- ]migration/i.test(s) && !NEGATED.test(s.slice(0, s.search(/submit_auto_migration|auto[- ]migration/i)))) {
      out.push(['FAIL', 'ema:auto-migration', `"${s.slice(0, 120)}": auto migration creates a new site and can't reuse this one. Use the chat on the demo site`]);
    }
  });
  const sites = [...body.matchAll(/main--([a-z0-9-]+)--scdemos|scdemos\/([a-z0-9-]+)/gi)].map((m) => (m[1] || m[2]).toLowerCase());
  const foreign = [...new Set(sites.filter((s) => s !== site && !(site && s === 'demo' && /backup|base|block library|don'?t|never/i.test(body))))];
  if (site && foreign.length) out.push(['FAIL', 'ema:wrong-site', `names other scdemos site(s) ${foreign.join(', ')}; this run is scdemos/${site}`]);
  if (body.length > 6000) out.push(['WARN', 'ema:size', `${body.length} characters: split it into numbered messages EMA can finish one at a time`]);
  return out;
}

function selfTest() {
  const cases = [
    ['replay negated', "Don't repeat the analysis, just fix the hero.", true],
    ['replay run again', 'Run the template discovery again for /en/cars.', true],
    ['clean fix', 'On /en/finance, use the cards block with the stats variant for the 3 figures. Keep the slugs.', false],
    ['publish ask', 'When done, publish the pages.', true],
    ["don't publish", "Don't publish, sync or push: I review first.", false],
    ['auto migration', 'Use submit_auto_migration for the rest of the site.', true],
    ['wrong site', 'Write the nav to main--other--scdemos.aem.page/fragments/nav.', true],
    ['own site', 'Write the nav to main--acme--scdemos.aem.page/fragments/nav.', false],
  ];
  let bad = 0;
  cases.forEach(([name, msg, expectFail]) => {
    const failed = checkMessage(msg, { site: 'acme' }).some((r) => r[0] === 'FAIL');
    if (failed !== expectFail) bad += 1;
    console.log(`${failed === expectFail ? 'ok  ' : 'BAD '} ${name.padEnd(16)} expected ${expectFail ? 'FAIL' : 'no FAIL'}, got ${failed ? 'FAIL' : 'no FAIL'}`);
  });
  console.log(bad ? `\n${bad} self-test case(s) wrong` : `\nall ${cases.length} self-test cases behave`);
  process.exit(bad ? 1 : 0);
}

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
if (argv.includes('--self-test')) selfTest();
let file = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
if (argv.includes('--next')) {
  const dir = opt('dir') || 'ema';
  const held = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d+-.*\.held\.md$/.test(f)).sort() : [];
  if (!held.length) { console.log('no held messages'); process.exit(0); }
  file = path.join(dir, held[0]);
  console.log(`next: ${file}${held.length > 1 ? ` (${held.length - 1} more held: re-read them against this one before sending)` : ''}`);
}
if (!file) {
  console.error('usage: node ema-message-check.mjs <message file> [--site <slug>] | --next [--dir ema] | --self-test');
  process.exit(2);
}
let site = opt('site');
if (!site && fs.existsSync('.customer-demo/run.json')) site = JSON.parse(fs.readFileSync('.customer-demo/run.json', 'utf8')).site;
const findings = checkMessage(fs.readFileSync(file, 'utf8'), { site });
findings.forEach(([s, id, d]) => console.log(`${s === 'FAIL' ? '❌' : '⚠️'} ${id}: ${d}`));
if (!findings.some((f) => f[0] === 'FAIL')) console.log(`✅ ${file} is safe to send${site ? ` to the scdemos/${site} session` : ''}`);
process.exit(findings.some((f) => f[0] === 'FAIL') ? 1 : 0);
