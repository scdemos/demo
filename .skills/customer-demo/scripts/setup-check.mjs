#!/usr/bin/env node
/*
 * customer-demo: one-command setup check for the machine and harness (phase 0).
 *
 *   node .skills/customer-demo/scripts/setup-check.mjs [--fix] [--integrated-browser]
 *   node .skills/customer-demo/scripts/setup-check.mjs --self-test
 *
 * Checks Node, repo lint tooling, git, playwright-core + a launchable browser, AEM CLI,
 * EMA MCP and a sign-in route. With --fix it runs npm ci for missing/stale repo dependencies
 * and installs browser tooling into ~/.cache/customer-demo, without changing package files.
 */
import { execSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const CACHE = path.join(os.homedir(), '.cache', 'customer-demo');
const NODE_RANGE = '^20.19.0 || ^22.13.0 || >=24';
const sh = (cmd) => {
  try { return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 }).toString().trim(); } catch { return null; }
};
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function supportedNode(version) {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  return (major === 20 && minor >= 19) || (major === 22 && minor >= 13) || major >= 24;
}

function resolvePlaywright() {
  for (const base of [process.cwd(), CACHE]) {
    try { return createRequire(path.join(base, 'noop.js')).resolve('playwright-core'); } catch { /* next */ }
  }
  return null;
}

function lockedPackagesCurrent(lock, root = process.cwd()) {
  return Object.entries(lock.packages || {}).filter(([key, value]) => key.startsWith('node_modules/') && !value.link).every(([key, value]) => {
    const installed = readJson(path.join(root, key, 'package.json'));
    return !installed && value.optional ? true : installed?.version === value.version;
  });
}

function dependenciesCurrent() {
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');
  if (!pkg || !lock || !fs.existsSync('node_modules')) return false;
  const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const versionsMatch = names.every((name) => {
    const key = `node_modules/${name}`;
    return lock.packages?.[key]?.version && readJson(path.join(key, 'package.json'))?.version === lock.packages[key].version;
  });
  // The repo deliberately permits legacy peer ranges; those are not a stale install.
  return versionsMatch && lockedPackagesCurrent(lock) && sh('npm ls --include=dev --depth=0 --json') !== null;
}

function install(cmd) {
  console.log(`setup: ${cmd}`);
  // Skip prepare hooks: husky must not change the shared clone's hooks in a worktree.
  try { execSync(cmd, { stdio: 'inherit', timeout: 600000 }); } catch { /* report the gap below */ }
}

async function main() {
  const fix = process.argv.includes('--fix');
  const rows = [];
  const add = (ok, item, detail, howTo = '') => rows.push({ ok, item, detail, howTo });
  const nodeOk = supportedNode(process.version);
  add(nodeOk, `Node ${NODE_RANGE}`, process.version, 'install a supported Node release (for example: nvm install 24)');
  const git = sh('git --version');
  add(!!git, 'git', git || 'missing', 'install git');
  add(!!sh('git ls-remote https://github.com/scdemos/demo HEAD'), 'GitHub reachable', 'scdemos/demo', 'check network / VPN');

  let deps = dependenciesCurrent();
  if (!deps && fix && nodeOk) {
    install('npm ci --ignore-scripts');
    deps = dependenciesCurrent();
  }
  add(deps, 'Repo dependencies', deps ? 'installed and match the lockfile' : 'missing or stale', 'use a supported Node release, then npm ci --ignore-scripts (or --fix)');
  const localBins = ['eslint', 'stylelint'].every((name) => fs.existsSync(path.join('node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name)));
  const bins = localBins && sh('npm exec --no-install -- eslint --version') && sh('npm exec --no-install -- stylelint --version');
  const lintScript = !!readJson('package.json')?.scripts?.lint;
  if (fix && bins && lintScript && nodeOk) {
    console.log('setup: npm run lint (lint findings do not block setup)');
    try { execSync('npm run lint', { stdio: 'inherit', timeout: 600000 }); } catch { /* any lint exit code is fine once both binaries resolve */ }
  }
  add(!!bins && lintScript, 'npm run lint', bins && lintScript ? 'eslint and stylelint resolve' : 'lint script or binaries missing', 'npm ci --ignore-scripts, then npm run lint');

  let pw = resolvePlaywright();
  if (!pw && fix && nodeOk) {
    fs.mkdirSync(CACHE, { recursive: true });
    if (!fs.existsSync(path.join(CACHE, 'package.json'))) fs.writeFileSync(path.join(CACHE, 'package.json'), '{"private":true}');
    install(`npm i --prefix "${CACHE}" --no-save playwright-core@1`);
    pw = resolvePlaywright();
  }
  add(!!pw, 'playwright-core', pw ? 'resolvable' : 'missing', 'node .skills/customer-demo/scripts/setup-check.mjs --fix');

  let hasBrowser = false;
  let browserDetail = 'no launchable browser';
  if (pw) {
    const { chromium } = await import(pathToFileURL(pw).href).then((m) => m.default || m);
    const exe = chromium.executablePath();
    if (!fs.existsSync(exe) && fix && nodeOk) install(`"${process.execPath}" "${path.join(path.dirname(pw), 'cli.js')}" install chromium`);
    try {
      const { launchChromium } = await import('./lib/pw.mjs');
      const browser = await launchChromium({ headless: true, timeout: 15000 });
      await browser.close();
      hasBrowser = true;
      browserDetail = 'launchChromium launched (bundled or installed browser)';
    } catch (e) { browserDetail = e.message.split('\n')[0]; }
  }
  add(hasBrowser, 'Chromium / Chrome', browserDetail, 'node .skills/customer-demo/scripts/setup-check.mjs --fix (or install Chrome and set CHROME_PATH)');

  const aem = sh('aem --version') || sh('npx --no-install aem --version');
  add(!!aem, 'AEM CLI (aem up)', aem || 'missing', 'npm i -g @adobe/aem-cli');
  add(!!sh('npm view lighthouse@12 version'), 'Lighthouse (npx lighthouse@12)', 'reachable via npx', 'npm registry access needed');

  const mcp = readJson('.mcp.json');
  add(!!mcp?.mcpServers?.['adobe-aem-ema'], 'EMA MCP (default engine)', 'EMA is the default migration engine', 'configure adobe-aem-ema in the project .mcp.json and enable it in the harness');
  const integrated = process.argv.includes('--integrated-browser')
    || process.env.CUSTOMER_DEMO_INTEGRATED_BROWSER === '1' || !!process.env.FJSTUDIO_ARTIFACTS_DIR;
  const token = !!(process.env.DA_TOKEN || process.env.AEM_ADMIN_TOKEN);
  const route = token ? 'DA_TOKEN / AEM_ADMIN_TOKEN set (never printed)'
    : (integrated ? 'integrated browser: sign in to da.live, then use browser/site-tab.js'
      : (hasBrowser ? 'launchChromium: open a headed da.live tab, sign in, then use browser/site-tab.js' : 'no browser or token route found'));
  add(token || integrated || hasBrowser, 'DA / AEM sign-in route', route,
    'enable the harness browser (--integrated-browser), or run --fix and open da.live in a headed browser; headless runs need DA_TOKEN / AEM_ADMIN_TOKEN');

  rows.forEach((r) => console.log(`${r.ok ? '✅' : '❌'} ${r.item.padEnd(32)} ${r.detail}${r.ok ? '' : `\n   → ${r.howTo}`}`));
  const blocking = rows.filter((r) => !r.ok);
  console.log(blocking.length ? `\n${blocking.length} blocking gap(s). Run with --fix for dependencies and browser tooling.` : '\nready');
  process.exitCode = blocking.length ? 1 : 0;
}

if (process.argv.includes('--self-test')) {
  const cases = [
    ['18.20.8', false], ['20.18.3', false], ['20.19.0', true], ['20.20.0', true],
    ['21.7.3', false], ['22.12.0', false], ['22.13.0', true], ['22.14.0', true],
    ['23.11.0', false], ['24.0.0', true], ['25.0.0', true],
  ];
  cases.forEach(([version, expected]) => assert.equal(supportedNode(version), expected, version));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'customer-demo-setup-'));
  try {
    const lock = { packages: { 'node_modules/tool': { version: '1.0.0' }, 'node_modules/optional': { version: '1.0.0', optional: true } } };
    assert.equal(lockedPackagesCurrent(lock, root), false); // missing required package
    fs.mkdirSync(path.join(root, 'node_modules/tool'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules/tool/package.json'), '{"version":"0.9.0"}');
    assert.equal(lockedPackagesCurrent(lock, root), false); // stale package
    fs.writeFileSync(path.join(root, 'node_modules/tool/package.json'), '{"version":"1.0.0"}');
    assert.equal(lockedPackagesCurrent(lock, root), true); // missing optional platform package is fine
    lock.packages['node_modules/tool/node_modules/child'] = { version: '1.0.0' };
    assert.equal(lockedPackagesCurrent(lock, root), false); // missing transitive package
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  console.log(`setup-check self-test: ${cases.length} Node engine boundaries and 4 dependency fixtures passed`);
} else {
  await main();
}
