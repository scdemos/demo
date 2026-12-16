/*
 * customer-demo: local server state shared by dev-server, capture, parity and health.
 * Plain Node; a PID alone is not ownership (it may have been reused).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function repoRoot() {
  let dir = process.cwd();
  while (!fs.existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('run this script inside a git repository');
    dir = parent;
  }
  return dir;
}

export function repoRemote(root = repoRoot()) {
  return execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

export function serverFile(root = repoRoot()) {
  return path.join(root, '.customer-demo', 'dev-server.json');
}

export function readServer(root = repoRoot()) {
  try { return JSON.parse(fs.readFileSync(serverFile(root), 'utf8')); } catch { return null; }
}

/** OS process creation time, stored with the PID so --stop rejects reused PIDs. */
export function processStamp(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return '';
  try {
    if (process.platform === 'win32') {
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}

export function serverAlive(state, root = repoRoot()) {
  if (!state || !Number.isInteger(state.pid) || state.pid <= 0
    || !Number.isInteger(state.port) || state.port < 1 || state.port > 65535
    || state.url !== `http://localhost:${state.port}`
    || !state.processStartedAt) return false;
  try { process.kill(state.pid, 0); } catch { return false; }
  return processStamp(state.pid) === state.processStartedAt && state.repo === repoRemote(root);
}

export async function serverReady(url) {
  try {
    const r = await fetch(`${url}/scripts/aem.js`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
    await r.body?.cancel();
    return r.status === 200;
  } catch { return false; }
}

/** Explicit --demo, then this repo's live managed server, then the legacy local URL. */
export async function demoUrl(args = {}) {
  if (args.demo) return args.demo;
  try {
    const root = repoRoot();
    const state = readServer(root);
    if (serverAlive(state, root) && await serverReady(state.url)) return state.url;
  } catch { /* no git root or no managed server */ }
  return 'http://localhost:3000';
}
