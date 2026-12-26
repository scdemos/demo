// Demo admin app (opened from da.live, demo admins only).
// Backup and reset run here with the admin's own Adobe token: DA (admin.da.live) copies and deletes,
// the Admin API (admin.hlx.page) previews and publishes. A Helix 6 template uses the Helix 6 API
// (api.aem.live) for both and keeps its backup in a Helix 6 site. Deleting a CloneIt demo goes through the
// CloneIt worker (DELETE /clones/<site>), whose technical account administers every demo site.
import { renderDashboard, summarize } from './dashboard.js';

const DA_SDK_URL = 'https://da.live/nx/utils/sdk.js';
const DA = 'https://admin.da.live';
const HELIX = 'https://admin.hlx.page';
const API = 'https://api.aem.live';
const ORG = 'scdemos';
// the Helix 6 site with the backups of the Helix 6 templates, a folder each (demo admins only)
const BACKUP_SITE = 'demo-backup';
const demosCount = (n) => `${n} ${n === 1 ? 'demo' : 'demos'}`;
// Backup and reset work on one template site at a time (useTemplate). Org-wide admin files live in
// demo-registry (admins only), each template's backup in its own folder there.
let SITE = '';
let ROOT = '';
let BACKUP = '';
let INFO = '';
let HLX6 = false;
// one row per backup, reset or demo delete, org-wide: in demo-registry next to the demo and template sheets
const OPS = `/${ORG}/demo-registry/demo-admin-operations.json`;
const OPS_MAX = 200;
// top-level folders the backup leaves out (and reset leaves alone); a Helix 6 site lists its trash too
const SKIP = new Set(['drafts', '.trash']);
// pages and sheets are previewed and published; media is served from DA
const PUBLISHABLE = new Set(['html', 'json']);
const BULK_MAX = 1000;
const params = new URLSearchParams(window.location.search);
const LOCAL_HOSTS = ['localhost', '127.0.0.1'];
const PREVIEW_RE = /^[a-z][a-z0-9-]{0,43}$/;

/**
 * ?worker=<branch> uses that branch's Preview of the worker (workers/cloneit_token/README.md, "Branch Previews").
 * ?worker=<url> is honored only for local testing: a page served locally talking to a local worker.
 */
function workerUrl() {
  const fallback = 'https://demo.bbird.live/cloneit';
  const preview = params.get('worker') || '';
  if (PREVIEW_RE.test(preview)) return `https://${preview}-demo-cloneit-token.aem-poc-lab.workers.dev/cloneit`;
  if (!LOCAL_HOSTS.includes(window.location.hostname)) return fallback;
  try {
    const u = new URL(params.get('worker') || '');
    if (u.protocol !== 'http:' || !LOCAL_HOSTS.includes(u.hostname) || u.username || u.password) return fallback;
    return `${u.origin}${u.pathname.replace(/\/$/, '')}`;
  } catch {
    return fallback;
  }
}
const WORKER = workerUrl();

const TRY_AGAIN = 'Try again in a few minutes. If it keeps failing, report code';
const MESSAGES = {
  sign_in_required: 'Open this page from da.live while signed in with your Adobe account.',
  token_not_accepted: 'Open this page from da.live while signed in with your Adobe account.',
  token_invalid: 'Your Adobe sign-in expired. Reload the page.',
  user_not_allowed: 'Only demo admins can use this page.',
  demo_admins_only: 'Only demo admins can use this page.',
  no_backup: 'There\'s no backup yet. Back up the demo first.',
  templates_not_configured: 'No template sites are set up yet (demo-registry/templates).',
  site_is_protected: 'This site is protected and can\'t be deleted.',
  not_a_cloneit_demo: 'This site wasn\'t created with CloneIt, so it can\'t be deleted here.',
  content_source_not_the_demo_folder: 'This site shares content with another site, so it can\'t be deleted here.',
  code_not_the_demo_repo: 'This site isn\'t set up like a CloneIt demo, so it can\'t be deleted here.',
  invalid_site_name: 'That isn\'t a valid demo name.',
  clone_in_progress: 'This demo is still being created. Delete it once CloneIt has finished.',
  delete_in_progress: 'This demo is already being deleted.',
  unpublish_failed: 'Some pages didn\'t unpublish, so nothing was deleted for good. Try the delete again.',
  unpreview_failed: 'Some pages didn\'t unpreview, so nothing was deleted for good. Try the delete again.',
  content_not_deleted: 'The demo\'s content is taking long to delete. Try the delete again.',
  repo_changed: 'The demo\'s GitHub repo was replaced while it was being deleted, so the delete stopped. Check the demo before deleting it again.',
  invalid_email: 'Enter one email address.',
  cannot_share_with_requester: 'That\'s the person who made the demo: they have it already.',
  github_user_only_for_editors: 'Only editors get GitHub access: pick Editor, or leave GitHub username empty.',
  invalid_github_user: 'That isn\'t a valid GitHub username.',
  github_user_shared_with_someone_else: 'That GitHub account is already shared with someone else on this demo.',
  not_demo_requester: 'This demo can\'t be shared from here.',
  still_a_partner: 'They\'re on the partners list again, so they keep their access.',
  partners_sheet_missing: 'The partners list is missing, so nobody\'s access was changed.',
  partners_sheet_unreadable: 'The partners list can\'t be read as a sheet, so nobody\'s access was changed.',
  partners_sheet_incomplete: 'The partners list has fewer rows than it says, so nobody\'s access was changed. Open and save it.',
  partners_sheet_empty: 'The partners list is empty, so nobody\'s access was changed.',
  partners_sheet_invalid_row: 'The partners list has a row without a valid email or @domain, so nobody\'s access was changed. Fix that row first.',
};
// errors without their own message, by prefix
const KINDS = [
  ['github_repo_delete', 'Couldn\'t delete the GitHub repo.'],
  ['github_', 'Couldn\'t reach GitHub.'],
  ['org_config_', 'Couldn\'t update the permissions.'],
  ['template_roles_', 'Couldn\'t update the template\'s roles.'],
  ['template_config_', 'Couldn\'t read a template\'s settings.'],
  ['partners_read_failed', 'Couldn\'t read the partners list.'],
  ['content_delete', 'Couldn\'t delete the demo\'s content.'],
  ['site_config', 'Couldn\'t update the site settings.'],
  ['bulk_job', 'Couldn\'t start publishing changes.'],
  ['scan_', 'Couldn\'t check the demo\'s pages.'],
  ['job_read', 'Couldn\'t check the demo\'s pages.'],
];
/** A message an admin can act on; unexpected errors keep a short code to pass on. */
function say(error) {
  const code = String(error || '');
  if (MESSAGES[code]) return MESSAGES[code];
  const kind = KINDS.find(([prefix]) => code.startsWith(prefix));
  if (kind) return `${kind[1]} ${TRY_AGAIN} ${code.split(':')[0]}.`;
  // the app's own errors are already sentences
  if (/\s/.test(code)) return code;
  return `Something went wrong. ${TRY_AGAIN} ${code || 'unknown'}.`;
}
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

let token = '';
let email = '';
let busy = false;
// the Backup and reset tab loads when it's first opened; its controls stay locked until then
let backupLoaded = false;
// how many demos are live, once the clones are listed
let live = '…';

/* ---------- small UI helpers ---------- */

function setStatus(text, error = false) {
  const el = $('status');
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('error', error);
}

/** Not signed in, or not a demo admin: nothing here is for them. */
function deny(error) {
  $('tools').hidden = true;
  setStatus(say(error.message), true);
}

/** A progress list: step(text) adds a line and returns a function that updates it. */
function progress(id) {
  const ol = $(id);
  ol.replaceChildren();
  ol.hidden = false;
  return (text) => {
    const li = document.createElement('li');
    li.textContent = text;
    ol.append(li);
    return (next, state = '') => {
      li.textContent = next;
      li.className = state;
    };
  };
}

/** Asks for confirmation; with `typed`, the admin has to type it first. Resolves true on confirm. */
function confirmAction({
  title, text, typed = '', action,
}) {
  const dialog = $('confirm');
  const input = $('confirm-input');
  const ok = $('confirm-ok');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-label').textContent = typed ? `Type ${typed} to confirm` : '';
  $('confirm-label').hidden = !typed;
  input.hidden = !typed;
  input.value = '';
  ok.textContent = action;
  ok.className = typed ? 'danger' : '';
  ok.disabled = !!typed;
  input.oninput = () => { ok.disabled = input.value.trim() !== typed; };
  // Enter in the field confirms (the form's first button is Cancel)
  input.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!ok.disabled) ok.click();
  };
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

// what an operation locks: every action and the template choice (tabs and the demo filter stay usable)
const CONTROLS = '#tools button:not([role="tab"]), #tools select';

function lock(on) {
  busy = on;
  document.querySelectorAll(CONTROLS).forEach((b) => {
    b.disabled = on || (!backupLoaded && !!b.closest('#panel-templates'));
  });
}

/** Points backup and reset at a template site; a Helix 6 site (the Admin API's ping says so) uses the Helix 6 API. */
async function useTemplate(site) {
  const res = await helix(`/ping/${ORG}/${site}`);
  if (!res.ok) throw new Error(`Couldn't check the template ${site} (${res.status})`);
  SITE = site;
  HLX6 = res.headers.has('x-api-upgrade-available');
  ROOT = `/${ORG}/${SITE}`;
  BACKUP = HLX6 ? `/${ORG}/${BACKUP_SITE}/${SITE}` : `/${ORG}/demo-registry/backup/${SITE}`;
  INFO = `${BACKUP}/backup-info.json`;
  $('backup-folder').textContent = BACKUP.slice(ORG.length + 1);
  // only DA leaves files out of its listings that a full backup and reset bring along
  ['backup-full', 'reset-full', 'backup-full-more', 'reset-full-more'].forEach((id) => { $(id).hidden = HLX6; });
}

/** The template sites (the worker's list); a choice only when there's more than one. */
async function loadTemplates() {
  // ?templates=test also lists the templates still in test (the worker shows them to demo admins only)
  const withTest = new URLSearchParams(window.location.search).get('templates') === 'test';
  const { templates } = await worker(`templates${withTest ? '?include=test' : ''}`, {}, 'GET');
  const select = $('template');
  select.replaceChildren(...templates.map((t) => new Option(`${t.title} (${t.site}${t.status === 'test' ? ', test' : ''})`, t.site)));
  $('template-field').hidden = templates.length < 2;
  await useTemplate(templates[0].site);
}

/**
 * Runs an operation with its progress list and adds a row to the operations log. `fn(step, notes)` returns
 * { result, comments } (default ok); `notes` collects what got done, so a stopped run still says how far it got.
 */
async function run(logId, fn, { action, target }) {
  if (busy) return;
  lock(true);
  const step = progress(logId);
  const notes = [];
  let row;
  try {
    const out = await fn(step, notes);
    row = { result: out?.result || 'ok', comments: out?.comments ?? notes.filter(Boolean).join(' ') };
  } catch (e) {
    step(`Stopped: ${say(e.message)}`)(`Stopped: ${say(e.message)}`, 'fail');
    row = { result: 'stopped', comments: [...notes.filter(Boolean), `Stopped: ${say(e.message)}`].join(' ') };
  }
  if (!await logOperation({ action, target, ...row })) {
    step('Couldn\'t add this to the operations log')('Couldn\'t add this to the operations log', 'fail');
  }
  lock(false);
}

/* ---------- Helix 6 API ---------- */

// The Helix 6 API allows 10 calls a second per site and past that refuses the site's calls for a minute
// (Fastly answers the browser's preflights, which don't count). Calls to a site start at most 2.5 a second,
// a quarter of the limit, so the template's authors and other tools have the rest. RATE counts each call
// twice, as the API counted a call and its preflight until Dec 14; the pace stayed as it was.
const RATE = 5;
const pace = new Map(); // site -> { next: when the next call may start, until: no calls before (a 429) }

/**
 * Calls the Helix 6 API for `site` at that pace. A 429 waits for the site's retry-after and tries again. A timeout,
 * server error, network error or 401 (the API answers it now and then for a token it accepts on the next call)
 * is tried again after 2 s. After three tries the call returns its last answer, or throws its network error.
 */
async function paced(site, url, init = {}) {
  const p = pace.get(site) || { next: 0, until: 0 };
  pace.set(site, p);
  for (let attempt = 0; ; attempt += 1) {
    // other calls take their turn meanwhile, and a 429 can pause the site: look again after each wait
    while (Math.max(p.next, p.until) > Date.now()) await sleep(Math.max(p.next, p.until) - Date.now());
    p.next = Date.now() + 2000 / RATE; // 400 ms
    let res;
    try {
      res = await fetch(url, { cache: 'no-store', ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
    } catch (e) {
      // a network error, or a URL Fastly refuses (a `//` in the path)
      if (attempt >= 2) throw e;
    }
    const again = !res || [401, 408, 429].includes(res.status) || res.status >= 500;
    if (!again || attempt >= 2) {
      // close to the limit (other tabs or authors call the site too): slow down
      const limit = Number(res.headers.get('x-ratelimit-limit'));
      if (limit && Number(res.headers.get('x-ratelimit-rate')) >= 0.7 * limit) p.next = Math.max(p.next, Date.now() + 1000);
      return res;
    }
    // the limit pauses the site for retry-after; anything else is tried again shortly
    p.until = Date.now() + (res?.status === 429 ? Number(res.headers.get('retry-after')) || 60 : 2) * 1000;
  }
}

/** A file or folder in a Helix 6 site's Source Bus: `path` is /<org>/<site>/<path in the site>, as in DA. */
function source(path, init) {
  const [, org, site, ...rest] = path.split('/');
  return paced(site, `${API}/${org}/sites/${site}/source/${rest.join('/')}`, init);
}

/* ---------- DA (the Source Bus for a Helix 6 template) ---------- */

function da(path, init = {}) {
  // never from the browser cache: DA sends no Cache-Control, so a re-read (the operations log, backup
  // details) could come back stale, with an old ETag that every conditional write then fails on
  return fetch(`${DA}${path}`, { cache: 'no-store', ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
}

const readFile = (path) => (HLX6 ? source(path) : da(`/source${path}`));

/** A folder's files and folders, as DA lists them: a file has an `ext`, a missing folder lists empty. */
async function daList(path) {
  if (HLX6) {
    const res = await source(`${path}/`);
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Couldn't list ${path} (${res.status})`);
    return (await res.json()).map((e) => {
      const name = e.name.replace(/\/$/, '');
      if (e.name.endsWith('/')) return { name, path: `${path}/${name}` };
      const dot = name.lastIndexOf('.');
      return {
        name: name.slice(0, dot), ext: name.slice(dot + 1), path: `${path}/${name}`, lastModified: Date.parse(e['last-modified']),
      };
    });
  }
  const items = [];
  let next = '';
  do {
    const res = await da(`/list${path}`, next ? { headers: { 'da-continuation-token': next } } : {});
    if (!res.ok) throw new Error(`Couldn't list ${path} (${res.status})`);
    items.push(...await res.json());
    next = res.headers.get('da-continuation-token') || '';
  } while (next);
  return items;
}

/** Every file under `path`, skipping the SKIP folders at the top; `folders` collects the folders. */
async function daWalk(path, top = true, folders = []) {
  const files = [];
  const items = await daList(path);
  for (const item of items) {
    if (item.ext) files.push(item);
    else if (!(top && SKIP.has(item.name))) {
      folders.push(item);
      files.push(...await daWalk(item.path, false, folders));
    }
  }
  return files;
}

/** Creates an empty folder (DA keeps a folder that has no files as a marker of its own). */
async function daCreateFolder(path) {
  const res = HLX6 ? await source(`${path}/`, { method: 'POST' }) : await da(`/source${path}`, { method: 'POST' });
  if (!res.ok) throw new Error(`Couldn't create the folder ${path} (${res.status})`);
}

/**
 * Copies a file or a whole folder; DA copies a batch per call and answers 206 while more remain. The Source Bus
 * can't copy to another site, so a Helix 6 file is read and written as it is: a PUT keeps a page's `./media_`
 * images as they are (they're in the template's media bus) and refuses images it would have to fetch.
 */
async function daCopy(from, to) {
  if (HLX6) {
    const read = await source(from);
    if (!read.ok) throw new Error(`Couldn't read ${from} (${read.status})`);
    const res = await source(to, { method: 'PUT', body: await read.blob(), headers: { 'Content-Type': read.headers.get('content-type') } });
    if (!res.ok) throw new Error(`Couldn't copy ${from} (${res.status}${res.headers.get('x-error') ? `: ${res.headers.get('x-error')}` : ''})`);
    return;
  }
  let cont = '';
  for (let i = 0; i < 500; i += 1) {
    const form = new FormData();
    form.append('destination', to);
    if (cont) form.append('continuation-token', cont);
    const res = await da(`/copy${from}`, { method: 'POST', body: form });
    if (res.status === 206) {
      cont = (await res.json()).continuationToken;
    } else if (res.ok) {
      return;
    } else {
      throw new Error(`Couldn't copy ${from} (${res.status})`);
    }
  }
  throw new Error(`Copying ${from} didn't finish`);
}

/**
 * Deletes a file or a whole folder; DA deletes a batch per call and answers 206 while more remain. The Source
 * Bus moves it to the site's trash, and needs to know a folder is one.
 */
async function daDelete(path, folder = false) {
  if (HLX6) {
    const res = await source(`${path}${folder ? '/' : ''}`, { method: 'DELETE' });
    if (res.ok || res.status === 404) return;
    throw new Error(`Couldn't delete ${path} (${res.status})`);
  }
  for (let i = 0; i < 500; i += 1) {
    const res = await da(`/source${path}`, { method: 'DELETE' });
    if (res.status === 204 || res.status === 404 || res.status === 200) return;
    if (res.status !== 206) throw new Error(`Couldn't delete ${path} (${res.status})`);
  }
  throw new Error(`Deleting ${path} didn't finish`);
}

/**
 * What to copy at the top of `path`: its folders and files (minus SKIP), plus the contents of the hidden
 * folders: `.da` (product settings such as comments and translation) and the `.<page>` folders where DA
 * keeps the images of top-level pages. DA hides those folders from listings and treats a dotted name as a
 * single file, so their contents are copied item by item. The backup's details file is never removed or
 * restored.
 */
async function topItems(path) {
  const items = (await daList(path)).filter((i) => i.ext || !SKIP.has(i.name));
  const hidden = await daList(`${path}/.da`);
  for (const page of items.filter((i) => i.ext === 'html')) {
    hidden.push(...await daList(`${path}/.${page.name}`));
  }
  return [...items, ...hidden];
}
const rel = (path, root) => path.slice(root.length) || '/';
const isHidden = (path, root) => rel(path, root).split('/').some((part) => part.startsWith('.'));

/**
 * Every file backup and reset handle under `root`, including `.da` and the hidden `.<page>` image folder
 * of every page (DA hides those folders from listings, so each one is listed by name; the Source Bus lists
 * them). `folders` collects the folders under `root` that DA lists.
 */
async function allFiles(root, folders = []) {
  const files = await daWalk(root, true, folders);
  if (HLX6) return files.filter((f) => f.path !== INFO);
  files.push(...await daWalk(`${root}/.da`, false));
  const imageFolders = files.filter((f) => f.ext === 'html')
    .map((f) => `${f.path.slice(0, f.path.lastIndexOf('/'))}/.${f.name}`);
  for (let i = 0; i < imageFolders.length; i += 10) {
    const found = await Promise.all(imageFolders.slice(i, i + 10)
      .map((folder) => daWalk(folder, false)));
    files.push(...found.flat());
  }
  return files.filter((f) => f.path !== INFO);
}

async function readBackupInfo() {
  const res = await readFile(INFO);
  if (!res.ok) return null;
  const sheet = await res.json().catch(() => null);
  return sheet?.data?.[0] || null;
}

async function writeBackupInfo(info) {
  const sheet = {
    total: 1, limit: 1, offset: 0, data: [info], ':type': 'sheet',
  };
  const blob = new Blob([JSON.stringify(sheet)], { type: 'application/json' });
  const form = new FormData();
  form.append('data', blob);
  const res = HLX6
    ? await source(INFO, { method: 'PUT', body: blob, headers: { 'Content-Type': 'application/json' } })
    : await da(`/source${INFO}`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Couldn't save the backup details (${res.status})`);
}

function showBackupInfo(info) {
  $('backup-info').textContent = info
    ? `Last backup: ${new Date(info.created).toLocaleString()} by ${info.by}, ${info.files} files.`
    : 'No backup yet.';
}

/**
 * Adds a row to the top of the operations log. Writes are conditional on the version that was read
 * (If-Match, or If-None-Match for a new log), so two admins logging at once can't overwrite each other:
 * the one that loses re-reads and tries again.
 */
async function logOperation(row) {
  const entry = {
    date: new Date().toISOString(), by: email, action: row.action, target: row.target, result: row.result, comments: row.comments,
  };
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // start a new log only when there is none; any other read problem must not overwrite the history
      const res = await da(`/source${OPS}`);
      if (!res.ok && res.status !== 404) return false;
      const sheet = res.ok ? await res.json() : { data: [] };
      // browsers get the log compressed, and DA marks the ETag of a compressed response as weak
      // (W/"…"); If-Match only accepts the strong form, so drop the prefix
      const etag = res.headers.get('ETag')?.replace(/^W\//, '');
      if (!Array.isArray(sheet?.data) || (res.ok && !etag)) return false;
      const data = [entry, ...sheet.data].slice(0, OPS_MAX);
      const form = new FormData();
      form.append('data', new Blob([JSON.stringify({
        total: data.length, limit: data.length, offset: 0, data, ':type': 'sheet',
      })], { type: 'application/json' }));
      const put = await da(`/source${OPS}`, {
        method: 'POST',
        body: form,
        headers: res.ok ? { 'If-Match': etag } : { 'If-None-Match': '*' },
      });
      if (put.ok) return true;
      if (put.status !== 412) return false;
      await sleep(300 + Math.random() * 700);
    }
  } catch {
    // fall through: the operation itself is done, only its log row is missing
  }
  return false;
}

/* ---------- preview and publish ---------- */

function helix(path, init = {}) {
  return fetch(`${HELIX}${path}`, {
    cache: 'no-store',
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
}

/** `route` (preview, live, status, …) of the template in the Admin API, or the Helix 6 API for a Helix 6 one. */
function siteApi(route, path, init = {}) {
  if (!HLX6) return helix(`/${route}/${ORG}/${SITE}/main${path}`, init);
  return paced(SITE, `${API}/${ORG}/sites/${SITE}/${route}${path}`, init.body ? { ...init, headers: { 'Content-Type': 'application/json' } } : init);
}
// a bulk job's links point at the API that runs it
const jobApi = (url) => (HLX6 ? paced(SITE, url) : helix(url.replace(HELIX, '')));

/** Starts a bulk job and waits for it; update(text) shows its progress. Returns the stopped job. */
async function bulk(kind, body, update, label) {
  // the Helix 6 API runs a bulk job on the route's root, and in the background only when asked to
  const res = HLX6
    ? await siteApi(kind, '/', { method: 'POST', body: JSON.stringify({ ...body, forceAsync: true }) })
    : await siteApi(kind, '/*', { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${label} didn't start (${res.status}${res.headers.get('x-error') ? `: ${res.headers.get('x-error')}` : ''})`);
  const { links } = await res.json();
  for (let i = 0; i < 900; i += 1) {
    await sleep(2000);
    const jr = await jobApi(links.self);
    const job = jr.ok ? await jr.json() : null;
    const p = job?.progress;
    if (p) update(`${label}: ${p.processed} of ${p.total}`);
    if (job?.state === 'stopped') {
      if (!p?.failed) return [];
      // the paths that failed, from the job's per-page results
      const dr = await jobApi(`${links.self}/details`);
      const details = dr.ok ? await dr.json() : null;
      const failed = (details?.data?.resources || []).filter((r) => r.status >= 400)
        .map((r) => ({ path: r.path, status: r.status }));
      return failed.length ? failed : body.paths.map((path) => ({ path, status: 0 }));
    }
  }
  throw new Error(`${label} is still running. Check again in a few minutes.`);
}

/**
 * Runs a bulk job over `paths` and retries the pages that failed once (failures are usually a page
 * timing out). Returns { retried, failed }: the first failures with their status, the paths that still failed.
 */
async function bulkPaths(kind, paths, update, label, extra = {}) {
  const run = async (list, text) => {
    const failed = [];
    for (let i = 0; i < list.length; i += BULK_MAX) {
      failed.push(...await bulk(kind, { paths: list.slice(i, i + BULK_MAX), ...extra }, update, text));
    }
    return failed;
  };
  const retried = await run(paths, label);
  if (!retried.length) return { retried, failed: [] };
  update(`${label}: retrying ${retried.length} pages`);
  await sleep(5000);
  const failed = (await run(retried.map((f) => f.path), `${label} (retry)`)).map((f) => f.path);
  return { retried, failed };
}

/** For the log: what was retried (with the first error status) and what still failed. */
function retryComment(what, { retried, failed }) {
  if (!retried.length) return '';
  const list = retried.map((f) => `${f.path}${f.status ? ` (${f.status})` : ''}`).join(', ');
  const outcome = failed.length ? `Still failing after the retry: ${failed.join(', ')}.` : 'All worked on the retry.';
  return `${what} failed at first and was retried for ${list}. ${outcome}`;
}

/** Web path of a DA file: /en/index.html → /en/, /en/press.html → /en/press, sheets keep .json. */
function webPath(file) {
  const path = rel(file.path, ROOT).replace(/\.html$/, '');
  return path.endsWith('/index') ? path.slice(0, -'index'.length) : path;
}

/* ---------- backup ---------- */

/**
 * How the demo and the backup differ, by each file's path in the demo. A DA copy is dated when it's
 * made, so a demo file that isn't newer than its backup copy hasn't been edited since that copy:
 * the two are the same without looking. A newer one may only have been saved again or restored
 * (both change the date, not the content), so those are `edited` and still need contentChanged().
 * Folders are compared too, as a folder can be there without any files.
 * @param {Object[]} demo the demo's files, from allFiles(ROOT)
 * @param {Object[]} saved the backup's files, from allFiles(BACKUP)
 * @param {Object[]} [demoFolders] the demo's folders
 * @param {Object[]} [savedFolders] the backup's folders
 * @returns {Object} `onlyDemo` and `onlyBackup` files, demo files `edited` after their backup copy,
 *   and `foldersOnlyDemo` and `foldersOnlyBackup`
 */
function compare(demo, saved, demoFolders = [], savedFolders = []) {
  const backedUp = new Map(saved.map((f) => [rel(f.path, BACKUP), f]));
  const inDemo = new Set(demo.map((f) => rel(f.path, ROOT)));
  const backedUpFolders = new Set(savedFolders.map((f) => rel(f.path, BACKUP)));
  const demoFolderPaths = new Set(demoFolders.map((f) => rel(f.path, ROOT)));
  return {
    onlyDemo: demo.filter((f) => !backedUp.has(rel(f.path, ROOT))),
    onlyBackup: saved.filter((f) => !inDemo.has(rel(f.path, BACKUP))),
    edited: demo.filter((f) => {
      const copy = backedUp.get(rel(f.path, ROOT));
      return copy && !(copy.lastModified >= f.lastModified);
    }),
    foldersOnlyDemo: demoFolders.filter((f) => !backedUpFolders.has(rel(f.path, ROOT))),
    foldersOnlyBackup: savedFolders.filter((f) => !demoFolderPaths.has(rel(f.path, BACKUP))),
  };
}

// files copied, removed or compared at once
const BACKUP_PARALLEL = 4;

/**
 * Runs `fn` on every item, a few at a time; `report(done)` after each one. When one fails, the
 * others started with it still finish before the error is passed on, so nothing keeps changing
 * the demo or the backup after the run stops.
 */
async function inBatches(items, fn, report) {
  let done = 0;
  for (let i = 0; i < items.length; i += BACKUP_PARALLEL) {
    const results = await Promise.allSettled(items.slice(i, i + BACKUP_PARALLEL).map(async (item) => {
      await fn(item);
      done += 1;
      report(done);
    }));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

/** Whether a demo file and its backup copy have the same content, byte for byte. */
async function sameContent(file) {
  const path = rel(file.path, ROOT);
  const [a, b] = await Promise.all([`${ROOT}${path}`, `${BACKUP}${path}`].map(async (p) => {
    const res = await readFile(p);
    if (!res.ok) throw new Error(`Couldn't read ${p} (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }));
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** The demo files of `edited` whose content differs from their backup copy. */
async function contentChanged(edited, report) {
  const changed = [];
  await inBatches(edited, async (f) => {
    if (!await sameContent(f)) changed.push(f);
  }, report);
  return changed;
}

/** The outermost of `folders`: removing a folder removes the folders in it. */
const outermost = (folders, root) => folders.filter((f) => !folders
  .some((other) => other !== f && rel(f.path, root).startsWith(`${rel(other.path, root)}/`)));

/**
 * Brings the backup up to date with the demo. By default it copies only what's new or changed.
 * `full` rebuilds it: removes the previous backup and copies every folder again. DA leaves files
 * with more than one dot in their name (photo.v2.jpg) out of its listings, so only a folder copy
 * picks them up. The image folders of top-level pages (and .da) can only be copied file by file,
 * so even a rebuild misses such files there.
 */
async function backup(step, notes, { full = false } = {}) {
  let s = step('Comparing the demo with the backup');
  const demoFolders = [];
  const demo = await allFiles(ROOT, demoFolders);
  if (!demo.length && !demoFolders.length) throw new Error('The demo is empty, so there\'s nothing to back up.');
  const savedFolders = [];
  const diff = compare(demo, await allFiles(BACKUP, savedFolders), demoFolders, savedFolders);
  // a full backup copies everything anyway, so it doesn't need to look inside edited files
  const changed = full ? [] : await contentChanged(diff.edited, (done) => {
    s(`Comparing ${done} of ${diff.edited.length} edited files`);
  });
  const copy = [...diff.onlyDemo, ...changed];
  const remove = diff.onlyBackup;
  const same = demo.length - copy.length;
  s(full
    ? `${demo.length} files in the demo`
    : `${copy.length} files to copy, ${remove.length} to remove, ${same} unchanged`, 'done');

  if (full) {
    s = step('Removing the previous backup');
    const previous = await topItems(BACKUP);
    let deleted = 0;
    try {
      await inBatches(previous, (item) => daDelete(item.path), (done) => {
        deleted = done;
        s(`Removed ${done} of ${previous.length} folders and files`);
      });
    } finally {
      notes.push(deleted === previous.length
        ? 'Removed the previous backup.'
        : `Removed ${deleted} of ${previous.length} folders and files of the previous backup.`);
    }
    s('Removed the previous backup', 'done');

    s = step('Copying the whole demo');
    const items = await topItems(ROOT);
    let copiedItems = 0;
    try {
      await inBatches(items, (item) => daCopy(item.path, `${BACKUP}${rel(item.path, ROOT)}`), (done) => {
        copiedItems = done;
        s(`Copied ${done} of ${items.length} folders and files`);
      });
    } finally {
      if (copiedItems) notes.push(`Copied ${copiedItems} of ${items.length} folders and files.`);
    }
    s('Copied the demo', 'done');
  } else {
    s = step('Copying what changed');
    let copied = 0;
    try {
      await inBatches(copy, (f) => daCopy(f.path, `${BACKUP}${rel(f.path, ROOT)}`), (done) => {
        copied = done;
        s(`Copied ${done} of ${copy.length}`);
      });
    } finally {
      // a stopped backup keeps what it copied: backing up again copies only the rest
      if (copied) notes.push(`Copied ${copied} of ${copy.length} new or changed files.`);
    }
    s(copy.length ? `Copied ${copy.length} files` : 'Nothing changed', 'done');
  }

  // a full backup removed the previous one already
  const stale = full ? [] : remove;
  s = step('Removing what the demo no longer has');
  const removed = [];
  const removeFile = async (f) => {
    await daDelete(f.path);
    removed.push(rel(f.path, BACKUP));
  };
  const report = () => s(`Removed ${removed.length} of ${stale.length}`);
  try {
    // pages last: a page's images are found through the page, so if a run stops, the next one
    // still finds the images of a page it couldn't finish removing
    await inBatches(stale.filter((f) => f.ext !== 'html'), removeFile, report);
    await inBatches(stale.filter((f) => f.ext === 'html'), removeFile, report);
  } finally {
    if (removed.length) notes.push(`Removed ${removed.length} files the demo no longer has: ${removed.join(', ')}.`);
  }
  // then the folders the demo no longer has (with anything DA doesn't list in them)
  const gone = full ? [] : outermost(diff.foldersOnlyBackup, BACKUP);
  const dropped = [];
  try {
    await inBatches(gone, async (f) => {
      await daDelete(f.path, true);
      dropped.push(rel(f.path, BACKUP));
    }, () => s(`Removed ${dropped.length} of ${gone.length} folders`));
  } finally {
    if (dropped.length) notes.push(`Removed ${dropped.length} folders the demo no longer has: ${dropped.join(', ')}.`);
  }
  s(stale.length || gone.length ? `Removed ${stale.length} files and ${gone.length} folders` : 'Nothing to remove', 'done');

  // folders the demo has with no files in them: looked up after the removals, as removing the
  // last file of a backup folder removes that folder too
  if (!full) {
    const nowFolders = [];
    await allFiles(BACKUP, nowFolders);
    const missing = compare([], [], demoFolders, nowFolders).foldersOnlyDemo;
    if (missing.length) {
      s = step('Adding folders');
      await inBatches(missing, (f) => daCreateFolder(`${BACKUP}${rel(f.path, ROOT)}`), (done) => {
        s(`Added ${done} of ${missing.length}`);
      });
      notes.push(`Added ${missing.length} folders: ${missing.map((f) => rel(f.path, ROOT)).join(', ')}.`);
      s(`Added ${missing.length} folders`, 'done');
    }
  }

  s = step('Checking the backup');
  const checkedFolders = [];
  const left = compare(demo, await allFiles(BACKUP, checkedFolders), demoFolders, checkedFolders);
  // every copy just made is newer than its demo file, so none of them should still count as edited
  const copied = new Set(copy.map((f) => f.path));
  const notCopied = left.edited.filter((f) => copied.has(f.path));
  const missing = left.onlyDemo.length + left.foldersOnlyDemo.length + notCopied.length;
  const extra = left.onlyBackup.length + left.foldersOnlyBackup.length;
  if (missing || extra) {
    throw new Error(`The backup doesn't match the demo yet (${missing} missing, ${extra} extra). Back up again.`);
  }
  const info = { created: new Date().toISOString(), by: email, files: String(demo.length) };
  await writeBackupInfo(info);
  s(`Backup ready: ${demo.length} files`, 'done');
  showBackupInfo(info);
  return {
    comments: full
      ? `Full backup of ${demo.length} files.`
      : `Backed up ${demo.length} files: copied ${copy.length} new or changed, removed ${remove.length}, ${same} unchanged.`,
  };
}

/* ---------- reset ---------- */

/**
 * The page to preview and publish again when a demo file changes: the page itself, or for an image in
 * a page's hidden `.<page>` folder, that page (it only picks up the image when it's previewed again).
 * Returns '' for files that aren't served as pages (.da settings, media of the demo's own media folders).
 */
function pageOf(path) {
  const parts = path.split('/');
  const hidden = parts.findIndex((part) => part.startsWith('.'));
  if (hidden === -1) return /\.(html|json)$/.test(path) ? webPath({ path: `${ROOT}${path}` }) : '';
  if (parts[hidden] === '.da') return '';
  const page = `${parts.slice(0, hidden).join('/')}/${parts[hidden].slice(1)}.html`;
  return webPath({ path: `${ROOT}${page}` });
}

/** Whether the live version of `page` is older than `lastModified` (ms), the DA date of a file it shows. */
async function liveIsOlder(page, lastModified) {
  const res = await siteApi('status', page);
  if (!res.ok) return true;
  const { preview, live } = await res.json();
  // when it was last previewed, and published after that (not the page's own date: a restored image is
  // newer than its page); a publish without a fresh preview only republishes the old preview.
  // The Admin API dates to the second.
  const previewed = Date.parse(preview?.lastModified || '');
  return preview?.status !== 200 || live?.status !== 200
    || !(previewed >= Math.floor(lastModified / 1000) * 1000)
    || !(Date.parse(live.lastModified || '') >= previewed);
}

/** Previews then publishes `pages`, or with `remove`, unpublishes then unpreviews them. */
async function publishPages(pages, step, notes, { remove = false } = {}) {
  if (!pages.length) return [];
  const runs = remove
    ? [['live', 'Unpublishing'], ['preview', 'Unpreviewing']]
    : [['preview', 'Previewing'], ['live', 'Publishing']];
  const failed = new Set();
  for (const [kind, label] of runs) {
    // a page whose preview failed isn't published: that would only publish its old preview again
    const todo = remove ? pages : pages.filter((p) => !failed.has(p));
    if (!todo.length) break;
    const s = step(label);
    const out = await bulkPaths(kind, todo, s, label, remove ? { delete: true } : {});
    out.failed.forEach((p) => failed.add(p));
    s(`${label}: ${todo.length - out.failed.length} of ${todo.length}`, out.failed.length ? 'fail' : 'done');
    notes.push(`${label}: ${todo.length - out.failed.length} of ${todo.length}.`, retryComment(label, out));
  }
  return [...failed];
}

/**
 * Puts the demo back to the backup. Only what differs is touched: files the demo lost or changed
 * since the backup are copied back (over the demo's file, so a page keeps its document ID and its
 * comments), files added since are removed, and only those pages are published or taken offline again.
 * When nothing differs there is nothing to do. Republishing every page is a separate action.
 */
async function reset(step, notes) {
  let s = step('Checking the backup');
  const info = await readBackupInfo();
  if (!info) throw new Error('no_backup');
  const savedFolders = [];
  const saved = await allFiles(BACKUP, savedFolders);
  if (!saved.length && !savedFolders.length) throw new Error('no_backup');
  s(`Backup from ${new Date(info.created).toLocaleString()}`, 'done');

  s = step('Comparing the demo with the backup');
  let demoFolders = [];
  let demo = await allFiles(ROOT, demoFolders);
  // backups made before .da was included have none: leave the demo's .da alone then (the Source Bus lists
  // the .da folder too)
  if (!saved.some((f) => rel(f.path, BACKUP).startsWith('/.da/'))) {
    const outsideDa = (f) => !`${rel(f.path, ROOT)}/`.startsWith('/.da/');
    demo = demo.filter(outsideDa);
    demoFolders = demoFolders.filter(outsideDa);
  }
  const diff = compare(demo, saved, demoFolders, savedFolders);
  const changed = await contentChanged(diff.edited, (done) => {
    s(`Comparing ${done} of ${diff.edited.length} edited files`);
  });
  const restore = [...diff.onlyBackup.map((f) => rel(f.path, BACKUP)), ...changed.map((f) => rel(f.path, ROOT))];
  // files with the backup's content but a newer date were restored by an earlier reset (or saved again):
  // their page is published again when its live version is older than the file, e.g. when that reset
  // stopped before publishing, or a page failed to publish
  const changedPaths = new Set(changed.map((f) => f.path));
  const same = diff.edited.filter((f) => !changedPaths.has(f.path) && pageOf(rel(f.path, ROOT)));
  const stalePages = new Set();
  await inBatches(same, async (f) => {
    const page = pageOf(rel(f.path, ROOT));
    if (await liveIsOlder(page, f.lastModified)) stalePages.add(page);
  }, (done) => s(`Checking ${done} of ${same.length} published pages`));
  const added = diff.onlyDemo;
  const addedFolders = outermost(diff.foldersOnlyDemo, ROOT);
  // empty folders of the backup; folders with files come back with their files
  const emptyFolders = diff.foldersOnlyBackup.map((f) => rel(f.path, BACKUP))
    .filter((folder) => !restore.some((path) => path.startsWith(`${folder}/`)));
  const todo = restore.length + added.length + addedFolders.length + emptyFolders.length + stalePages.size;
  s(todo
    ? `${restore.length} files to restore, ${added.length} files and ${addedFolders.length} folders added since the backup${stalePages.size ? `, ${stalePages.size} pages to publish again` : ''}`
    : `${demo.length} files, all the same as the backup`, 'done');
  if (!todo) {
    step('The demo already matches the backup')('The demo already matches the backup', 'done');
    return { comments: `The demo already matched the backup from ${info.created}: nothing to restore, publish or remove.` };
  }
  notes.push(`Reset to the backup from ${info.created}.`);

  if (restore.length) {
    s = step('Restoring');
    let restored = 0;
    try {
      await inBatches(restore, (path) => daCopy(`${BACKUP}${path}`, `${ROOT}${path}`), (done) => {
        restored = done;
        s(`Restored ${done} of ${restore.length}`);
      });
    } finally {
      if (restored) notes.push(`Restored ${restored} of ${restore.length} files: ${restore.join(', ')}.`);
    }
    s(`Restored ${restore.length} files`, 'done');
  }

  if (added.length || addedFolders.length) {
    s = step('Removing what was added since the backup');
    const removed = [];
    const removeFile = async (f) => {
      await daDelete(f.path, !f.ext);
      removed.push(rel(f.path, ROOT));
    };
    const report = () => s(`Removed ${removed.length} of ${added.length + addedFolders.length}`);
    try {
      // pages last, then folders: a page's images are found through the page, so a stopped run
      // still finds the images of a page it couldn't finish removing
      await inBatches(added.filter((f) => f.ext !== 'html'), removeFile, report);
      await inBatches(added.filter((f) => f.ext === 'html'), removeFile, report);
      await inBatches(addedFolders, removeFile, report);
    } finally {
      if (removed.length) notes.push(`Removed ${removed.length} files and folders added since the backup: ${removed.join(', ')}.`);
    }
    s(`Removed ${added.length} files and ${addedFolders.length} folders`, 'done');
  }

  // the backup's empty folders, looked up after the removals: removing the last file of a folder
  // removes that folder too
  if (savedFolders.length) {
    const nowFolders = [];
    await allFiles(ROOT, nowFolders);
    const missing = compare([], [], nowFolders, savedFolders).foldersOnlyBackup;
    if (missing.length) {
      s = step('Adding folders');
      await inBatches(missing, (f) => daCreateFolder(`${ROOT}${rel(f.path, BACKUP)}`), (done) => {
        s(`Added ${done} of ${missing.length}`);
      });
      notes.push(`Added ${missing.length} empty folders: ${missing.map((f) => rel(f.path, BACKUP)).join(', ')}.`);
      s(`Added ${missing.length} folders`, 'done');
    }
  }

  // keep going when some pages fail, so the rest is still published; report them at the end
  const republish = [...new Set([...restore.map(pageOf).filter(Boolean), ...stalePages])];
  const restoredPages = new Set(republish);
  // pages whose DA page was added since the backup go offline (pages that were live without a DA page
  // before the backup, e.g. fragments used by Target offers, are left alone)
  const offline = [...new Set(added.map((f) => rel(f.path, ROOT))
    .filter((path) => PUBLISHABLE.has(path.split('.').pop()) && !isHidden(`${ROOT}${path}`, ROOT))
    .map((path) => webPath({ path: `${ROOT}${path}` })))]
    .filter((page) => !restoredPages.has(page));
  const problems = await publishPages(republish, step, notes);
  const stillOnline = await publishPages(offline, step, notes, { remove: true });

  const advice = [];
  if (problems.length) advice.push(`These pages didn't preview or publish, even on retry: ${problems.join(', ')}. Publish them from Experience Workspace, or reset again.`);
  // their DA pages are gone, so another reset won't find them: name them
  if (stillOnline.length) advice.push(`These added pages may still be online: ${stillOnline.join(', ')}. Unpublish them with Sidekick.`);
  const end = advice.length ? `Reset finished with problems. ${advice.join(' ')}` : 'The demo matches the backup';
  step(end)(end, advice.length ? 'fail' : 'done');
  return { result: advice.length ? 'problems' : 'ok' };
}

/**
 * Previews and publishes every page and sheet of the demo (except drafts). For when the published site
 * drifted without any change in DA, e.g. a page was unpublished with Sidekick; a reset doesn't do it.
 */
async function republishAll(step, notes) {
  const s = step('Listing pages');
  // the Source Bus lists hidden folders too, which aren't served
  const pages = (await daWalk(ROOT)).filter((f) => PUBLISHABLE.has(f.ext) && !isHidden(f.path, ROOT)).map(webPath);
  s(`${pages.length} pages and sheets`, 'done');
  const problems = await publishPages(pages, step, notes);
  const advice = [];
  if (problems.length) advice.push(`These pages didn't preview or publish, even on retry: ${problems.join(', ')}.`);
  const end = advice.length ? `Finished with problems. ${advice.join(' ')}` : `Published all ${pages.length} pages and sheets`;
  step(end)(end, advice.length ? 'fail' : 'done');
  return { result: advice.length ? 'problems' : 'ok' };
}

/**
 * The full reset (the reset before it compared anything): copies every top-level folder of the backup
 * over the demo, removes the files added since, and previews and publishes every page. It's slow, and
 * it's the only way to restore files DA doesn't list, such as images with more than one dot in their
 * name, which only a full backup picks up.
 */
async function fullReset(step, notes) {
  let s = step('Checking the backup');
  const info = await readBackupInfo();
  if (!info) throw new Error('no_backup');
  const items = (await topItems(BACKUP)).filter((i) => i.path !== INFO);
  if (!items.length) throw new Error('no_backup');
  s(`Backup from ${new Date(info.created).toLocaleString()}`, 'done');

  // Copy the backup over the demo instead of deleting it first: a page that's overwritten keeps its
  // document ID, so its comments (stored by ID in .da) stay attached. Then remove what the backup doesn't have.
  s = step('Comparing the demo with the backup');
  const current = await allFiles(ROOT);
  const saved = new Set((await allFiles(BACKUP)).map((f) => rel(f.path, BACKUP)));
  // backups made before .da was included have none: leave the demo's .da alone then
  const hasDa = [...saved].some((path) => path.startsWith('/.da/'));
  const extra = current.filter((f) => !saved.has(rel(f.path, ROOT))
    && (hasDa || !rel(f.path, ROOT).startsWith('/.da/')));
  // pages added since the backup are taken offline later (pages that were live without a DA page
  // before the backup, e.g. fragments used by Target offers, are left alone)
  const before = current.filter((f) => PUBLISHABLE.has(f.ext) && !isHidden(f.path, ROOT)).map(webPath);
  s(`${extra.length} files added since the backup`, 'done');

  s = step('Restoring');
  for (const item of items) {
    s(`Restoring ${rel(item.path, BACKUP)}`);
    await daCopy(item.path, `${ROOT}${rel(item.path, BACKUP)}`);
  }
  s('Restored the backup', 'done');
  notes.push(`Restored the backup from ${info.created}.`);

  s = step('Removing files added since the backup');
  for (const file of extra) {
    s(`Removing ${rel(file.path, ROOT)}`);
    await daDelete(file.path);
  }
  s(extra.length ? `Removed ${extra.length} files` : 'Nothing to remove', 'done');
  if (extra.length) notes.push(`Removed ${extra.length} files added since the backup: ${extra.map((f) => rel(f.path, ROOT)).join(', ')}.`);

  s = step('Listing pages');
  const pages = (await daWalk(ROOT)).filter((f) => PUBLISHABLE.has(f.ext)).map(webPath);
  s(`${pages.length} pages and sheets`, 'done');

  // keep going when some pages fail, so the rest of the demo is still published; report them at the end
  s = step('Previewing');
  const preview = await bulkPaths('preview', pages, s, 'Previewing');
  s(`Previewed ${pages.length - preview.failed.length} of ${pages.length}`, preview.failed.length ? 'fail' : 'done');
  notes.push(`Previewed ${pages.length - preview.failed.length} of ${pages.length} pages and sheets.`, retryComment('Preview', preview));

  s = step('Publishing');
  const publish = await bulkPaths('live', pages, s, 'Publishing');
  s(`Published ${pages.length - publish.failed.length} of ${pages.length}`, publish.failed.length ? 'fail' : 'done');
  notes.push(`Published ${pages.length - publish.failed.length} of ${pages.length} pages and sheets.`, retryComment('Publish', publish));
  const problems = [...new Set([...preview.failed, ...publish.failed])];

  s = step('Unpublishing pages added since the backup');
  const restored = new Set(pages);
  const stale = before.filter((p) => !restored.has(p));
  let removalFailed = [];
  if (stale.length) {
    notes.push(`Pages added since the backup: ${stale.join(', ')}.`);
    const unpublished = await bulkPaths('live', stale, s, 'Unpublishing added pages', { delete: true });
    notes.push(retryComment('Unpublishing', unpublished));
    const unpreviewed = await bulkPaths('preview', stale, s, 'Unpreviewing added pages', { delete: true });
    notes.push(retryComment('Unpreviewing', unpreviewed));
    removalFailed = [...new Set([...unpublished.failed, ...unpreviewed.failed])];
  }
  if (removalFailed.length) s(`Couldn't unpublish ${removalFailed.length} of ${stale.length} added pages`, 'fail');
  else s(stale.length ? `Unpublished ${stale.length} added pages` : 'No added pages', 'done');
  const advice = [];
  if (problems.length) advice.push(`These pages didn't preview or publish, even on retry: ${problems.join(', ')}. Publish them from Experience Workspace, or reset again.`);
  // their DA pages are gone, so another reset won't find them: name them
  if (removalFailed.length) advice.push(`These added pages may still be online: ${removalFailed.join(', ')}. Unpublish them with Sidekick.`);
  const end = advice.length ? `Reset finished with problems. ${advice.join(' ')}` : 'The demo matches the backup';
  step(end)(end, problems.length || removalFailed.length ? 'fail' : 'done');
  return { result: problems.length || removalFailed.length ? 'problems' : 'ok' };
}

/* ---------- Demo clones ---------- */

async function worker(path, body = {}, method = 'POST') {
  const res = await fetch(`${WORKER}/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: ['POST', 'PUT'].includes(method) ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `http_${res.status}`), { data });
  return data;
}

/** The worker deletes the demo (DELETE /clones/<site>); this shows each thing it deleted as it goes. */
async function deleteClone(site, step, notes) {
  const path = `clones/${encodeURIComponent(site)}`;
  let job;
  try {
    job = await worker(path, {}, 'DELETE');
  } catch (e) {
    // already being deleted (e.g. the page was reloaded): follow it from where it is
    if (e.message !== 'delete_in_progress' || !e.data?.job) throw e;
    job = e.data.job;
  }
  let shown = 0;
  let current = null;
  for (let i = 0; i < 1800; i += 1) {
    const fresh = Math.min(job.lines - shown, job.recent.length);
    job.recent.slice(job.recent.length - fresh).forEach((line) => {
      (current || step(line))(line, 'done');
      current = null;
      notes.push(`${line}.`);
    });
    shown = job.lines;
    if (job.status === 'failed') throw new Error(job.error);
    if (job.status === 'done') return;
    current = current || step(job.message);
    current(job.count ? `${job.message}: ${job.count}` : job.message);
    await sleep(2000);
    // a network blip doesn't stop the delete: look again, a few times
    for (let tries = 1; ; tries += 1) {
      try {
        job = await worker(path, {}, 'GET');
        break;
      } catch (e) {
        if (tries >= 5) throw e;
        await sleep(2000);
      }
    }
  }
  throw new Error('The delete is still running. Reload the page later to see the demo gone.');
}

function cell(content) {
  const td = document.createElement('td');
  if (typeof content === 'string') td.textContent = content;
  else td.append(content);
  return td;
}

function linkTo(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = text;
  return a;
}

/**
 * Sharing a demo (the worker's /clones/<site>/share): a panel under its row with who it's shared with, each
 * removable, and a form to share it as Editor or Viewer. Opening it again closes it.
 */
/** The Share button says how many people the demo is shared with: Share, or Shared (3). */
function shareLabel(button, site, count) {
  button.textContent = count ? `Shared (${count})` : 'Share';
  button.classList.toggle('is-shared', !!count);
  button.setAttribute('aria-label', count ? `${site} is shared with ${count} ${count === 1 ? 'person' : 'people'}: manage` : `Share ${site}`);
}

function toggleShare(c, tr, button) {
  const open = tr.nextElementSibling?.classList.contains('admin-share-row');
  document.querySelectorAll('.admin-share-row').forEach((r) => {
    r.previousElementSibling?.querySelector('.admin-share-button')?.setAttribute('aria-expanded', 'false');
    r.remove();
  });
  if (open) return;
  button.setAttribute('aria-expanded', 'true');
  const row = document.createElement('tr');
  row.className = 'admin-share-row';
  const td = document.createElement('td');
  td.colSpan = tr.cells.length;
  const panel = document.createElement('div');
  panel.className = 'admin-share';
  const list = document.createElement('ul');
  list.className = 'admin-share-list';
  const note = Object.assign(document.createElement('p'), { className: 'admin-meta', role: 'status' });
  const path = `clones/${encodeURIComponent(c.site)}/share`;
  let startEdit = () => {};

  // DA can still serve the sheet from before a change for a moment, so after Share, Save or Remove the list is
  // updated from what the worker says it did, not read again
  let shares = [];
  const draw = () => {
    list.replaceChildren(...shares.map((sh) => {
        const li = document.createElement('li');
        const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary small', textContent: 'Remove' });
        remove.setAttribute('aria-label', `Stop sharing ${c.site} with ${sh.email}`);
        remove.addEventListener('click', async () => {
          remove.disabled = true;
          note.textContent = `Removing ${sh.email}…`;
          try {
            await worker(`${path}/${encodeURIComponent(sh.email)}`, {}, 'DELETE');
            shares = shares.filter((x) => x.email !== sh.email);
            draw();
          } catch (e) {
            note.textContent = say(e.message);
            remove.disabled = false;
          }
        });
        const edit = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary small', textContent: 'Edit' });
        edit.setAttribute('aria-label', `Change ${sh.email}'s access to ${c.site}`);
        edit.addEventListener('click', () => startEdit(sh));
        const buttons = document.createElement('span');
        buttons.className = 'admin-row-actions';
        buttons.append(edit, remove);
        li.append(
          Object.assign(document.createElement('span'), { textContent: sh.email }),
          Object.assign(document.createElement('span'), {
            className: 'admin-meta',
            textContent: `${sh.role === 'editor' ? 'Editor' : 'Viewer'}${sh.githubUser ? ` · GitHub ${sh.githubUser}` : ''}`,
          }),
          buttons,
        );
        return li;
    }));
    note.textContent = shares.length ? '' : `${c.site} isn't shared with anyone yet.`;
    shareLabel(button, c.site, shares.length);
  };
  // Share waits for the list: a list arriving after a share would hide it
  const load = async () => {
    note.textContent = 'Loading…';
    submit.disabled = true;
    try {
      ({ shares } = await worker(path, {}, 'GET'));
      draw();
      submit.disabled = false;
    } catch (e) {
      note.textContent = `Couldn't load who it's shared with: ${say(e.message)}`;
    }
  };

  const form = document.createElement('form');
  form.className = 'admin-share-form';
  const field = (label, input) => {
    const p = document.createElement('p');
    const id = `share-${c.site}-${label.toLowerCase().replace(/\W+/g, '-')}`;
    input.id = id;
    p.append(Object.assign(document.createElement('label'), { htmlFor: id, textContent: label }), input);
    return p;
  };
  const email = Object.assign(document.createElement('input'), {
    type: 'email', required: true, autocomplete: 'off', placeholder: 'name@company.com',
  });
  const role = document.createElement('select');
  role.append(new Option('Editor', 'editor'), new Option('Viewer', 'viewer'));
  const gh = Object.assign(document.createElement('input'), { autocomplete: 'off', placeholder: 'Optional, editors only' });
  const submit = Object.assign(document.createElement('button'), { type: 'submit', className: 'small', textContent: 'Share' });
  const cancel = Object.assign(document.createElement('button'), {
    type: 'button', className: 'secondary small', textContent: 'Cancel', hidden: true,
  });
  const syncGithub = () => { gh.disabled = role.value !== 'editor'; if (gh.disabled) gh.value = ''; };
  role.addEventListener('change', syncGithub);
  // an address outside Adobe takes a second click, in case it's a typo
  let confirmed = '';
  let askedAt = 0;
  const unconfirm = () => {
    if (!confirmed) return;
    confirmed = '';
    submit.textContent = 'Share';
    note.textContent = '';
  };
  email.addEventListener('input', unconfirm);
  // editing a share: the same form, its email fixed; saving it again sets their role (and GitHub user)
  const endEdit = () => {
    confirmed = '';
    form.reset();
    email.readOnly = false;
    submit.textContent = 'Share';
    cancel.hidden = true;
    syncGithub();
  };
  startEdit = (sh) => {
    unconfirm();
    email.value = sh.email;
    email.readOnly = true;
    role.value = sh.role;
    syncGithub();
    gh.value = sh.githubUser || '';
    submit.textContent = 'Save';
    cancel.hidden = false;
    role.focus();
  };
  cancel.addEventListener('click', endEdit);
  form.append(field('Email', email), field('Role', role), field('GitHub username', gh), submit, cancel);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // the second click of a double-click doesn't count: the warning has to be seen
    if (confirmed && Date.now() - askedAt < 800) return;
    const who = email.value.trim().toLowerCase();
    if (!email.readOnly && !who.endsWith('@adobe.com') && confirmed !== who) {
      confirmed = who;
      askedAt = Date.now();
      submit.textContent = 'Share anyway';
      note.textContent = `${who} is outside Adobe. Check the address, then click Share anyway.`;
      return;
    }
    submit.disabled = true;
    note.textContent = `${email.readOnly ? 'Saving' : 'Sharing with'} ${email.value.trim()}…`;
    try {
      const done = await worker(path, { email: email.value.trim(), role: role.value, githubUser: gh.value.trim() }, 'PUT');
      shares = [...shares.filter((x) => x.email !== done.email), { email: done.email, role: done.role, githubUser: done.githubUser || '' }]
        .sort((x, y) => x.email.localeCompare(y.email));
      endEdit();
      draw();
    } catch (err) {
      note.textContent = say(err.message);
    } finally {
      submit.disabled = false;
    }
  });

  panel.append(
    Object.assign(document.createElement('h3'), { textContent: `Shared with` }),
    list,
    note,
    form,
    Object.assign(document.createElement('p'), {
      className: 'admin-meta',
      textContent: 'Editors can change its content and config in DA, and preview and publish it; with a GitHub username they also get push on its repo. Viewers can read it in DA.',
    }),
  );
  td.append(panel);
  row.append(td);
  tr.after(row);
  load();
}

async function loadClones() {
  const status = $('clones-status');
  const table = $('clones');
  try {
    // the operations log needs to know who deletes, so the account comes first
    const [{ clones }] = await Promise.all([worker('admin/clones'), account]);
    showLive(clones.length);
    const rows = clones.map((c) => {
      const tr = document.createElement('tr');
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'danger small';
      del.textContent = 'Delete';
      del.setAttribute('aria-label', `Delete ${c.site}`);
      del.disabled = busy;
      del.addEventListener('click', async () => {
        const yes = await confirmAction({
          title: `Delete ${c.site}?`,
          text: c.repoGone
            ? `Its GitHub repo is already gone. This deletes what's left of ${c.site} (pages online, permissions, content, site) and can't be undone.`
            : `This unpublishes ${c.site}, deletes its content, site and GitHub repo, and can't be undone.`,
          typed: c.site,
          action: 'Delete demo',
        });
        if (!yes) return;
        await run('clone-log', (step, notes) => deleteClone(c.site, step, notes), { action: 'delete demo', target: c.site });
        loadClones();
        loadDashboard();
      });
      const shareButton = Object.assign(document.createElement('button'), {
        type: 'button', className: 'secondary small admin-share-button',
      });
      shareButton.setAttribute('aria-expanded', 'false');
      shareLabel(shareButton, c.site, c.shared || 0);
      shareButton.addEventListener('click', () => toggleShare(c, tr, shareButton));
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      actions.append(shareButton, del);
      const name = cell(linkTo(c.liveUrl, c.site));
      // its repo was deleted by hand (or a delete stopped after it): Delete removes what's left
      if (c.repoGone) name.append(' ', Object.assign(document.createElement('small'), { textContent: '(repo already deleted)' }));
      tr.append(
        name,
        cell(c.requester || '—'),
        cell(c.created ? new Date(c.created).toLocaleDateString() : '—'),
        cell(actions),
      );
      return tr;
    });
    table.tBodies[0].replaceChildren(...rows);
    table.hidden = !rows.length;
    status.textContent = rows.length ? demosCount(rows.length) : 'No demo clones.';
    $('clones-count').textContent = rows.length || '';
    filterClones();
  } catch (e) {
    if (e.message === 'demo_admins_only') deny(e);
    status.textContent = `Couldn't load the demos: ${say(e.message)}`;
    showLive('—');
  }
}

/** The dashboard's live demos: known once the clones are listed, before or after the rest of it. */
function showLive(value) {
  live = value;
  if ($('dash-live')) $('dash-live').textContent = value;
}

/** The dashboard, from the demo registry and the partners sheet next to it. */
async function loadDashboard() {
  const status = $('dashboard-status');
  const sheet = async (name) => {
    const res = await da(`/source/${ORG}/demo-registry/${name}.json`);
    if (res.status === 404) return [];
    // only demo admins can read demo-registry
    if (res.status === 403) throw new Error('demo_admins_only');
    if (!res.ok) throw new Error(`da_read_failed_${res.status}`);
    const json = await res.json();
    // a single sheet, or several (the first one, as the worker reads them)
    return json.data || json[json[':names']?.[0]]?.data || [];
  };
  try {
    const [registry, partners] = await Promise.all([sheet('demos'), sheet('partners')]);
    renderDashboard($('dashboard'), summarize({ registry, partners, live }));
    status.hidden = true;
  } catch (e) {
    if (e.message === 'demo_admins_only') deny(e);
    status.textContent = `Couldn't load the dashboard: ${say(e.message)}`;
    status.hidden = false;
  }
}

/**
 * People who left the partners sheet and can still read a template (the worker's /admin/partners), each with a
 * button that takes it back. Hidden when there's nobody.
 */
async function loadLeft() {
  const status = $('left-status');
  let left = [];
  const templatesOf = (access) => [...new Set(access.map((a) => (a.startsWith('/') ? a.split('/')[1] : a.split(':')[0])))].join(', ');
  // as with shares, the list is updated from what the worker says it did, not read again
  const draw = () => {
    $('left-list').replaceChildren(...left.map((p) => {
      const li = document.createElement('li');
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary small', textContent: 'Remove access', disabled: busy });
      remove.setAttribute('aria-label', `Remove ${p.email}'s template access`);
      remove.addEventListener('click', async () => {
        const yes = await confirmAction({
          title: `Remove ${p.email}'s template access?`,
          text: `This removes the read access CloneIt gave them on ${templatesOf(p.access)}. Demos they made and demos shared with them stay as they are.`,
          action: 'Remove access',
        });
        if (!yes) return;
        await run('left-log', async (step) => {
          const line = step(`Removing ${p.email}'s template access…`);
          const { removed } = await worker(`admin/partners/${encodeURIComponent(p.email)}`, {}, 'DELETE');
          line(removed.length ? `Removed ${p.email}'s template access` : `${p.email} had no template access left`, 'done');
          left = left.filter((x) => x.email !== p.email);
          return { comments: removed.join(', ') || 'Nothing left to remove' };
        }, { action: 'remove template access', target: p.email });
        draw();
      });
      li.append(
        Object.assign(document.createElement('span'), { textContent: p.email }),
        Object.assign(document.createElement('span'), { className: 'admin-meta', textContent: `Can read ${templatesOf(p.access)}` }),
        remove,
      );
      return li;
    }));
    status.textContent = left.length ? 'These people aren\'t partners anymore but can still read templates.' : 'Everyone who left the partners list has lost their template access.';
  };
  try {
    ({ left } = await worker('admin/partners', {}, 'GET'));
    draw();
    $('left').hidden = !left.length;
  } catch (e) {
    // the partners sheet doesn't decide who may come in; the worker is older than this page; and whoever isn't an
    // admin is told by the rest of the page
    if (['partners_sheet_not_used', 'http_405', 'demo_admins_only'].includes(e.message)) return;
    status.textContent = `Couldn't check who left the partners list: ${say(e.message)}`;
    $('left').hidden = false;
  }
}

/** Shows only the demos whose name or requester contains what's typed in Find a demo. */
function filterClones() {
  const query = $('clones-filter').value.trim().toLowerCase();
  // an open share panel isn't a demo: close it
  document.querySelectorAll('.admin-share-row').forEach((r) => {
    r.previousElementSibling?.querySelector('.admin-share-button')?.setAttribute('aria-expanded', 'false');
    r.remove();
  });
  const rows = [...$('clones').tBodies[0].rows];
  rows.forEach((tr) => {
    // the demo's name and its requester (the first two cells), not its date or the Delete button
    const text = [...tr.cells].slice(0, 2).map((td) => td.textContent).join(' ').toLowerCase();
    tr.hidden = !!query && !text.includes(query);
  });
  const shown = rows.filter((tr) => !tr.hidden).length;
  if (rows.length) $('clones-status').textContent = query ? `${shown} of ${demosCount(rows.length)}` : demosCount(rows.length);
}

/** Tabs: Dashboard, Demo clones, and Backup and reset (arrow keys move between them, as in a tab list). */
function setupTabs() {
  const tabs = [...document.querySelectorAll('.admin-tabs [role="tab"]')];
  const select = (tab) => {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
    if (tab.id === 'tab-templates') loadBackup();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      select(next);
      next.focus();
    });
  });
}

$('clones-filter').addEventListener('input', filterClones);
setupTabs();

/* ---------- start ---------- */

async function isDemoAdmin() {
  const res = await da(`/list/${ORG}`);
  // DA couldn't answer: that's not a no
  if (res.status === 429 || res.status >= 500) throw new Error(`da_read_failed_${res.status}`);
  const [path, actions = ''] = String(res.headers.get('x-da-actions') || '').split('=');
  return res.ok && path === '/' && actions.split(',').includes('write');
}

/** The signed-in admin's token, from da.live. */
async function signIn() {
  const { default: DA_SDK } = await import(DA_SDK_URL);
  const sdk = await Promise.race([DA_SDK, new Promise((_, no) => { setTimeout(() => no(new Error('sign_in_required')), 8000); })]);
  token = sdk.token || '';
  if (!token) throw new Error('sign_in_required');
}

// everything that needs the token waits for signedIn, then loads side by side. DA and the worker decide on
// every call what the caller may do; one that isn't a demo admin's is refused, and deny() closes the page
const signedIn = signIn();
const account = signedIn.then(() => worker('whoami')).then((me) => { email = me.email; });
let backupLoading = false;

/** Backup and reset: the templates and the last backup, loaded when the tab is opened (again after an error). */
async function loadBackup() {
  if (backupLoaded || backupLoading) return;
  backupLoading = true;
  $('backup-info').textContent = 'Loading…';
  try {
    await signedIn;
    // a backup or reset runs with the admin's own token, not through the worker: check here that they are one
    const [admin] = await Promise.all([isDemoAdmin(), account]);
    if (!admin) throw new Error('demo_admins_only');
    // only now: it sets the site backup and reset work on, and a load that failed must not change that later
    await loadTemplates();
    showBackupInfo(await readBackupInfo());
    backupLoaded = true;
    // not while a delete runs: it unlocks them when it's done
    document.querySelectorAll('#panel-templates button, #panel-templates select').forEach((b) => { b.disabled = busy; });
  } catch (e) {
    if (e.message === 'demo_admins_only') deny(e);
    $('backup-info').textContent = say(e.message);
  } finally {
    backupLoading = false;
  }
}

/**
 * Locks every control (the template choice too) from a click until its operation ends or is cancelled, so
 * nothing else starts and the template can't change while the operation reads, confirms and runs.
 */
const pinned = (fn) => async () => {
  document.querySelectorAll(CONTROLS).forEach((b) => { b.disabled = true; });
  try {
    await fn();
  } finally {
    // run() keeps them locked while it works and unlocks them when done
    if (!busy) lock(false);
  }
};

// nothing can start (or change the template again) until the template's platform and backup are known
$('template').addEventListener('change', pinned(async () => {
  try {
    await useTemplate($('template').value);
    showBackupInfo(await readBackupInfo());
  } catch (e) {
    $('template').value = SITE;
    setStatus(say(e.message), true);
  }
}));

$('backup').addEventListener('click', pinned(async () => {
  const yes = await confirmAction({
    title: `Back up ${SITE}?`,
    text: 'The backup is updated to match the demo as it is now.',
    action: 'Back up',
  });
  if (yes) run('backup-log', backup, { action: 'backup', target: SITE });
}));

$('backup-full').addEventListener('click', pinned(async () => {
  const yes = await confirmAction({
    title: `Make a full backup of ${SITE}?`,
    text: 'The previous backup is removed and every folder of the demo is copied again, so this takes longer than a regular backup. It also picks up files DA doesn\'t list, such as images with more than one dot in their name (except on top-level pages).',
    action: 'Back up everything',
  });
  if (yes) run('backup-log', (step, notes) => backup(step, notes, { full: true }), { action: 'full backup', target: SITE });
}));

$('reset').addEventListener('click', pinned(async () => {
  const info = await readBackupInfo();
  if (!info) { progress('reset-log')(say('no_backup'))(say('no_backup'), 'fail'); return; }
  const yes = await confirmAction({
    title: `Reset ${SITE}?`,
    text: `Everything that changed since the backup from ${new Date(info.created).toLocaleString()} is put back and published again, and pages added since are removed. Those changes are lost. Drafts stay as they are.`,
    typed: SITE,
    action: 'Reset demo',
  });
  if (yes) run('reset-log', reset, { action: 'reset', target: SITE });
}));

$('reset-full').addEventListener('click', pinned(async () => {
  const info = await readBackupInfo();
  if (!info) { progress('reset-log')(say('no_backup'))(say('no_backup'), 'fail'); return; }
  const yes = await confirmAction({
    title: `Make a full reset of ${SITE}?`,
    text: `Every folder of the backup from ${new Date(info.created).toLocaleString()} is copied over the demo, files added since are removed, and every page is published again. This takes much longer than a regular reset. Use it when files DA doesn't list, such as images with more than one dot in their name, need to come back.`,
    typed: SITE,
    action: 'Full reset',
  });
  if (yes) run('reset-log', fullReset, { action: 'full reset', target: SITE });
}));

$('republish').addEventListener('click', pinned(async () => {
  const yes = await confirmAction({
    title: `Republish every page of ${SITE}?`,
    text: 'Every page and sheet of the demo (except drafts) is previewed and published again as it is in DA now. This takes a few minutes.',
    action: 'Republish',
  });
  if (yes) run('reset-log', republishAll, { action: 'republish all', target: SITE });
}));

lock(false);
account.catch(deny);
signedIn.then(() => {
  loadDashboard();
  loadLeft();
  loadClones();
}, () => {});
