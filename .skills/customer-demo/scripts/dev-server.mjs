#!/usr/bin/env node
/*
 * customer-demo: start this repo's local server without assuming port 3000 is free.
 *
 *   node dev-server.mjs [--port 3000] [--status | --stop]
 *
 * Checks both loopback families, starts a detached AEM CLI in the repo root, and waits
 * for /scripts/aem.js. State and output: .customer-demo/dev-server.json and dev-server.log.
 * --status prints only a verified server URL; --stop signals only the recorded process.
 * A process creation timestamp prevents an old state file from targeting a reused PID.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './lib/site.mjs';
import { repoRoot, repoRemote, serverFile, readServer, processStamp, serverAlive, serverReady } from './lib/dev.mjs';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function freeOn(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', (e) => resolve(host === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(e.code)));
    probe.listen({ port, host, ipv6Only: true, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

export async function firstFreePort(start) {
  for (let port = start; port <= 65535; port += 1) {
    const free = await Promise.all(['127.0.0.1', '::1'].map((host) => freeOn(port, host)));
    if (free.every(Boolean)) return port;
  }
  throw new Error(`no free loopback port at or above ${start}`);
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const root = repoRoot();
  const file = serverFile(root);
  const dir = path.dirname(file);
  if (args.status && args.stop) throw new Error('choose --status or --stop, not both');
  const recorded = readServer(root);
  if (args.status) {
    if (!serverAlive(recorded, root) || !await serverReady(recorded.url)) return 1;
    console.log(recorded.url);
    return 0;
  }
  if (args.stop) {
    if (!serverAlive(recorded, root)) {
      console.error('no owned server is alive; nothing was stopped');
      return 1;
    }
    process.kill(recorded.pid, 'SIGTERM');
    fs.unlinkSync(file);
    console.log(`stopped recorded server ${recorded.pid} (${recorded.url})`);
    return 0;
  }
  if (serverAlive(recorded, root)) {
    if (!await serverReady(recorded.url)) throw new Error('the recorded server is alive but not ready; inspect dev-server.log or use --stop');
    console.log(recorded.url);
    return 0;
  }
  const start = Number(args.port || 3000);
  if (!Number.isInteger(start) || start < 1 || start > 65535) throw new Error('--port must be an integer from 1 to 65535');
  fs.mkdirSync(dir, { recursive: true });
  // Refuse concurrent starts instead of racing to overwrite the ownership record.
  const lock = path.join(dir, 'dev-server.lock');
  const lockFd = fs.openSync(lock, 'wx');
  fs.closeSync(lockFd);
  let child;
  let done = false;
  const interrupt = () => { if (child?.pid) process.kill(child.pid, 'SIGTERM'); process.exitCode = 1; };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const current = readServer(root);
    if (serverAlive(current, root)) {
      if (!await serverReady(current.url)) throw new Error('the recorded server is alive but not ready; inspect dev-server.log or use --stop');
      done = true;
      console.log(current.url);
      return 0;
    }
    const repo = repoRemote(root);
    const port = await firstFreePort(start);
    const log = path.join(dir, 'dev-server.log');
    const fd = fs.openSync(log, 'a');
    let spawnError;
    let exited = false;
    try {
      child = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['-y', '@adobe/aem-cli', 'up', '--no-open', '--port', String(port)], {
        cwd: root, detached: true, stdio: ['ignore', fd, fd], shell: process.platform === 'win32',
      });
    } finally { fs.closeSync(fd); }
    child.once('error', (e) => { spawnError = e; });
    child.once('exit', () => { exited = true; });
    const url = `http://localhost:${port}`;
    console.error(`starting ${url}; output: ${log}`);
    const deadline = Date.now() + 180000;
    let ready = false;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (exited || process.exitCode === 1) throw new Error(`server stopped during startup; see ${log}`);
      if (await serverReady(url)) { ready = true; break; }
      await sleep(500);
    }
    if (!ready) throw new Error(`server did not become ready within 180 seconds; see ${log}`);
    const stamp = processStamp(child.pid);
    if (!stamp || exited) throw new Error('could not verify the server process; refusing to record it');
    const state = { port, url, pid: child.pid, repo, startedAt: new Date().toISOString(), processStartedAt: stamp };
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state, null, 2));
    fs.renameSync(temp, file);
    child.unref();
    done = true;
    console.log(url);
    return 0;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    if (!done && child?.pid && child.exitCode === null) {
      try { process.kill(child.pid, 'SIGTERM'); } catch { /* already exited */ }
    }
    fs.unlinkSync(lock);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
