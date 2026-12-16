/*
 * customer-demo: load playwright-core from the repo or from the setup-check cache
 * (~/.cache/customer-demo, installed by `setup-check.mjs --fix`), so scripts never need
 * package.json changes.
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function loadChromium() {
  for (const base of [process.cwd(), path.join(os.homedir(), '.cache', 'customer-demo')]) {
    try {
      const resolved = createRequire(path.join(base, 'noop.js')).resolve('playwright-core');
      const mod = await import(pathToFileURL(resolved).href);
      return mod.chromium || mod.default.chromium;
    } catch { /* try next */ }
  }
  console.error('playwright-core missing: run `node .skills/customer-demo/scripts/setup-check.mjs --fix`.');
  process.exit(2);
  return null;
}

/** Launch the bundled browser, or an installed Chrome/Chromium when it is missing. */
export async function launchChromium(options = {}) {
  const chromium = await loadChromium();
  try {
    const browser = await chromium.launch(options);
    console.error(`browser: ${options.executablePath || options.channel || 'bundled Chromium'}`);
    return browser;
  } catch (e) {
    if (options.executablePath || options.channel || !/Executable doesn't exist|executable.*(?:missing|not found)|ENOENT/i.test(e.message)) throw e;
  }
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean);
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...(process.platform === 'linux' ? ['google-chrome', 'chromium', 'chromium-browser']
      .flatMap((name) => (process.env.PATH || '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name))) : []),
    ...roots.flatMap((root) => [path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.win32.join(root, 'Chromium', 'Application', 'chrome.exe')]),
  ].filter(Boolean);
  for (const executablePath of new Set(candidates)) {
    try { fs.accessSync(executablePath, fs.constants.X_OK); } catch { continue; }
    try {
      const browser = await chromium.launch({ ...options, executablePath });
      console.error(`browser: ${executablePath}`);
      return browser;
    } catch { /* try the next installed browser */ }
  }
  const browser = await chromium.launch({ ...options, channel: 'chrome' });
  console.error('browser: chrome (installed channel)');
  return browser;
}

export const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
