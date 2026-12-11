// CloneIt clone job: creates a demo from the template site, as the CloneIt page used to do in the browser.
// The job runs in slices (CloneJob, a Durable Object, runs one slice per alarm and stores the state between
// them), so it keeps going when the caller goes away and every slice stays small. Every slice can run again
// after a failure: copies, config writes and bulk jobs are safe to repeat.
// Phases: repo → config → list → copy → codesync → publish → permissions → registry → done. Code sync starts
// with the config and runs while the content is copied; files are listed and copied several at a time.
// It talks to AEM only through deps.platform (platform.js, the template's platform), never with URLs.

import { updateRegistry } from './registry.js';
import { platformOf } from './platform.js';

const LIST_PER_SLICE = 40; // DA folder listings per slice
const COPY_PER_SLICE = 48; // files per slice (up to 3 calls each)
const PARALLEL = 8; // listings or file copies at a time
const BULK_CHUNK = 400; // paths per bulk preview/publish job
const BULK_POLLS = 180; // job polls, 2s apart
const CODE_SYNC_TRIES = 40; // code checks, 3s apart
const RECENT = 60; // progress lines kept for the status (more than a copy slice)
const RATE_LIMIT_WAIT = 3 * 60 * 1000; // waiting for AEM without getting anywhere: the copy stops, other phases fail
// the template's working folders, never copied; a template's sheet row can skip more (its skip column)
export const ALWAYS_SKIPPED = ['drafts', 'demo-docs'];

/** Whether a template path ("en/internal", "de/index" for de/index.html) is one the clone leaves out. */
export function isSkipped(path, skip = []) {
  return [...ALWAYS_SKIPPED, ...skip].some((s) => path === s || path.startsWith(`${s}/`));
}
const SITE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// demo-registry holds the admin-only sheets (templates, demos, backups): never a demo
const RESERVED_NAMES = ['admin', 'api', 'config', 'main', 'live', 'preview', 'status', 'job', 'demo-registry'];

const codeError = (code, status = 400, extra = {}) => Object.assign(new Error(code), { code, status, ...extra });
/** How long to wait after an error with retryAfter: what AEM asked for, or 5s, 15s, then 30s when it failed for now. */
function waitFor(e, waited = 0) {
  if (!e.transient) return e.retryAfter;
  if (waited < 5000) return 5000;
  return waited < 20000 ? 15000 : 30000;
}
// whether waiting once more would take the job past the time it waits for AEM in a row
const waitedOut = (job, e) => (job.waited || 0) + waitFor(e, job.waited) > RATE_LIMIT_WAIT;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Runs fn on every item, at most `limit` at a time; results in item order. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/* ---------- input ---------- */

/** "acme.com/en" → "https://acme.com/en"; '' when not a web URL. */
export function normalizeCustomerUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return '';
    return url.href.replace(/\/$/, '');
  } catch {
    return '';
  }
}

/** Error code for a site name that can't be a demo, or '' when it can. */
export function siteNameError(site, templates) {
  if (!site) return 'site_required';
  if (site.length > 50 || !SITE_RE.test(site)) return 'invalid_site_name';
  if ([].concat(templates).includes(site)) return 'site_name_is_template';
  if (RESERVED_NAMES.includes(site)) return 'site_name_reserved';
  return '';
}

/**
 * The name is free only when AEM has no site config and the site has no content. A site config whose code
 * is the demo's own repo is from an earlier, interrupted run (or AEM Code Sync's default): that one may be
 * resumed, and so may its content when allowContent is set (the requester's own failed run). Any other
 * answer stops the clone.
 */
export async function checkNameFree(site, { platform, allowContent = false }) {
  const check = (where, promise) => promise.catch((e) => {
    throw codeError(`name_check_failed_${where}_${e.upstreamStatus || 'error'}`, 502);
  });
  const [config, items] = await Promise.all([
    check('aem', platform.siteConfig(site)),
    check('content', platform.listContent(site, '')),
  ]);
  if (config && config.code?.repo !== site) throw codeError('site_exists', 409);
  // a Helix 6 demo's config is never taken over by a clone into DA
  if (config && platformOf(config) === 'hlx6' && platform.name !== 'hlx6') throw codeError('site_exists', 409);
  if (items.length && !allowContent) throw codeError('da_folder_exists', 409);
}

/* ---------- site and DA config ---------- */

function rewriteBaselineRefs(value, { org, template, site }) {
  const json = JSON.stringify(value)
    .split(`${org}/${template}/`).join(`${org}/${site}/`)
    .split(`main--${template}--${org}`).join(`main--${site}--${org}`);
  return JSON.parse(json);
}

/**
 * Site config for the new site: content from its own folder, code from its own repo. Roles: the requester
 * as admin, plus the template's technical accounts so automation keeps working. Nobody else may preview or
 * publish it until the requester shares it with them as an editor (share.js adds them to author and publish).
 * Helix 6 (its roles decide who edits): the template's admins are admins too, and it gets the template's editor config.
 */
export function buildNewSiteConfig(baselineConfig, {
  org, template, site, email, contentSource, now = new Date(),
}) {
  const hlx6 = platformOf(baselineConfig) === 'hlx6';
  const ts = now.toISOString();
  const config = {
    version: baselineConfig.version ?? 1,
    name: site,
    created: ts,
    lastModified: ts,
    content: { source: contentSource },
    code: {
      ...(baselineConfig.code || {}),
      owner: org,
      repo: site,
      source: { type: 'github', url: `https://github.com/${org}/${site}` },
    },
  };
  const ctx = { org, template, site };
  if (baselineConfig.sidekick && Object.keys(baselineConfig.sidekick).length) {
    config.sidekick = rewriteBaselineRefs(baselineConfig.sidekick, ctx);
    delete config.sidekick.previewHost;
    delete config.sidekick.liveHost;
  }
  if (baselineConfig.headers && Object.keys(baselineConfig.headers).length) config.headers = { ...baselineConfig.headers };
  if (baselineConfig.robots?.txt) {
    // never point a demo's robots.txt at the template's sitemap host
    config.robots = { txt: `${baselineConfig.robots.txt.replace(/^Sitemap:.*$/gim, '').trim()}\n` };
  }
  if (baselineConfig.public && Object.keys(baselineConfig.public).length) {
    const pub = rewriteBaselineRefs(baselineConfig.public, ctx);
    // products come from the template's Edge Commerce catalog: keep the new site's product routing on it
    const bus = baselineConfig.public.mixerConfig?.backends?.adobe_productbus;
    if (bus && pub.mixerConfig?.backends?.adobe_productbus) pub.mixerConfig.backends.adobe_productbus = { ...bus };
    // content mappings into another program's DAM are template-specific
    delete pub.paths;
    delete pub.xwalk;
    config.public = pub;
  }
  const baseRoles = baselineConfig.access?.admin?.role || {};
  const role = hlx6
    ? { admin: [...new Set([email, ...(baseRoles.admin || [])].filter(Boolean))] }
    : { admin: [email].filter(Boolean) };
  Object.entries(baseRoles).forEach(([name, members]) => {
    (members || []).filter((m) => /@techacct\.adobe\.com$/i.test(m)).forEach((m) => {
      role[name] = [...new Set([...(role[name] || []), m])];
    });
  });
  if (role.admin.length) config.access = { admin: { role } };
  if (hlx6 && baselineConfig.editor?.da) {
    // apps that take the site as query parameters (?org=scdemos&site=<template>) open the new site too
    const editor = JSON.stringify(baselineConfig.editor.da)
      .replace(new RegExp(`([?&]org=${esc(org)}&site=)${esc(template)}(?=[&#"]|$)`, 'g'), `$1${site}`);
    config.editor = {
      da: JSON.parse(rewriteDaConfig(editor, {
        org, template, site, email,
      })),
    };
  }
  return config;
}

/**
 * Every DA config sheet for the new site: template references → new site, and publish approvers → the
 * requester only, so the template's approvers never get emails about this demo.
 */
export function rewriteDaConfig(configJson, {
  org, template, site, email,
}) {
  const rewritten = configJson
    .replace(new RegExp(`${esc(`${org}/${template}`)}(?![a-z0-9-])`, 'g'), `${org}/${site}`)
    .replace(new RegExp(esc(`main--${template}--${org}`), 'g'), `main--${site}--${org}`);
  let cfg;
  try { cfg = JSON.parse(rewritten); } catch { return rewritten; }
  const sheet = cfg['publish-workflow-config'];
  const approvers = email ? [{
    pattern: '/*', approvers: email, cc: '', notifyonreject: 'true',
  }] : [];
  if (sheet && Array.isArray(sheet.data)) {
    sheet.data = approvers;
    sheet.total = sheet.data.length;
    sheet.limit = sheet.data.length;
  } else if (Array.isArray(sheet)) {
    // a site config's editor.da keeps each sheet as its rows
    cfg['publish-workflow-config'] = approvers;
  }
  return JSON.stringify(cfg);
}

/**
 * Copied pages and sheets keep absolute links to the template's content (fromBase, e.g. its content.da.live
 * folder), which needs a sign-in: point them at the new site's copy (toBase). Links to the template's
 * aem.page and aem.live hosts move too; aem.network links stay (the template's Edge Commerce catalog,
 * which every demo shows).
 */
export function rewriteContentRefs(text, {
  org, template, site, fromBase, toBase,
}) {
  return text
    .split(fromBase).join(toBase)
    .replace(new RegExp(`(//[a-z0-9-]+--)${esc(template)}(--${esc(org)}\\.aem\\.(?:page|live)\\b)`, 'g'), `$1${site}$2`);
}

/** DA file paths → site paths: "index.html" → "/", "en/index.html" → "/en/", "en/a.html" → "/en/a". */
export function daPathsToApiPaths(files) {
  return files.map((f) => (f.endsWith('.html')
    ? `/${f.slice(0, -5)}`.replace(/(^|\/)index$/, '$1')
    : `/${f}`.replace(/\/+/g, '/')));
}

/**
 * Source paths of a redirects sheet (DA's JSON of /redirects.json): what AEM reads, the "redirects" or
 * "default" sheet of a multi-sheet file, rows with a source path and a destination. Previewing a source path
 * makes AEM apply its redirect on preview; a bulk preview of the sheet alone doesn't for paths without a page.
 */
export function redirectSources(text) {
  let sheet;
  try { sheet = JSON.parse(text); } catch { return []; }
  if (!sheet || typeof sheet !== 'object') return [];
  const rows = Array.isArray(sheet.data) ? sheet.data : (sheet.redirects || sheet.default)?.data;
  if (!Array.isArray(rows)) return [];
  const paths = rows.map((row) => {
    const lower = Object.fromEntries(Object.entries(row || {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '').trim()]));
    if (!lower.destination || !(lower.source || '').startsWith('/')) return '';
    return lower.source.replace(/[?#].*$/, '');
  });
  return [...new Set(paths.filter(Boolean))];
}

/* ---------- job ---------- */

export function newJob({
  site, githubUser, customerSite = '', email, preview = true, publish = preview, template, skip = [],
  platform = 'helix5', templateRepo = '', external = false,
}, now = Date.now()) {
  return {
    site,
    template,
    skip,
    // the template's platform, and the repo the demo is made from when the template runs another one's code
    platform,
    templateRepo,
    githubUser,
    // a requester outside Adobe (audience.js): no team check, no access to the template
    external: !!external,
    customerSite,
    email,
    preview,
    publish,
    status: 'running',
    phase: 'repo',
    percent: 3,
    message: 'Creating the repository',
    count: '',
    recent: [],
    lines: 0,
    attempts: 0,
    startedAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    result: {},
  };
}

/** What a caller sees: no working lists (files to copy, bulk job state). */
export function publicView(job) {
  const view = {
    action: job.action || 'clone',
    site: job.site,
    status: job.status,
    phase: job.phase,
    percent: job.percent,
    message: job.message,
    count: job.count,
    recent: job.recent,
    lines: job.lines || 0,
    requester: job.email,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
  };
  // a delete names whose demo it was (they may follow it too); a clone, what it was made from
  if (job.action === 'delete') view.demoRequester = job.demoRequester || '';
  else Object.assign(view, { template: job.template, skip: job.skip || [], platform: job.platform, templateRepo: job.templateRepo, customerSite: job.customerSite, ...pubOptions(job) });
  if (job.status === 'done') view.result = job.result;
  if (job.status === 'failed') Object.assign(view, { error: job.error, details: job.details || {} });
  return view;
}

function progress(job, percent, message, count = '', line = '') {
  Object.assign(job, { percent, message, count });
  if (line) addLine(job, line);
}

/** Progress lines: the last RECENT of them, and how many there were (callers show each line once). */
function addLine(job, line) {
  job.recent = [...job.recent, line].slice(-RECENT);
  job.lines = (job.lines || 0) + 1;
}

function busy(job, ms) {
  const line = `AEM is busy: waiting ${Math.ceil(ms / 1000)}s`;
  progress(job, job.percent, line, job.count, line);
}

function next(job, phase) {
  job.phase = phase;
  return 0;
}

/* ----- repo ----- */

async function phaseRepo(job, deps) {
  const args = {
    site: job.site, githubUser: job.githubUser, email: job.email, external: !!job.external,
  };
  let repo;
  let resumed = false;
  try {
    repo = await deps.provision(args);
  } catch (e) {
    // a demo repo from an earlier, interrupted run: continue with it (provision refuses repos it didn't create)
    if (e.status !== 409 || e.message !== 'repo_exists') throw e;
    resumed = true;
    repo = await deps.provision({ ...args, resume: true });
  }
  // a resumed repo was matched by its (editable) description only, so it doesn't make this caller the owner
  job.repoCreated = !resumed;
  job.repoId = repo.repoId || null;
  (repo.steps || []).forEach((st) => progress(job, 8, st, '', `GitHub: ${st}`));
  if (!repo.codeSync?.added) {
    throw codeError('code_sync_not_added', 502, { final: true, details: { reason: repo.codeSync?.reason || '' } });
  }
  job.result.repoUrl = repo.repoUrl;
  progress(job, 10, 'Copying the DA config');
  return next(job, 'config');
}

/* ----- list ----- */

async function phaseList(job, deps) {
  const { list } = job;
  const prefix = `${deps.org}/${deps.template}`;
  const batch = list.queue.slice(0, LIST_PER_SLICE);
  const listings = await mapLimit(batch, PARALLEL, async ({ path: bp, optional }) => {
    try {
      return await deps.platform.listContent(deps.template, bp);
    } catch (e) {
      // a page's hidden asset folder (".name") may not exist
      if (!optional) throw e;
      return [];
    }
  });
  list.queue = list.queue.slice(batch.length);
  batch.forEach(({ path: bp }, n) => {
    listings[n].forEach((item) => {
      const isFile = item.lastModified != null && (item.ext || /\.(html|json|png|jpg|jpeg|gif|svg|webp|pdf)$/i.test(item.name || ''));
      const isFolder = !item.ext && !item.lastModified && item.name && item.name !== '.DS_Store';
      const itemPath = (item.path || '').replace(/^\/+/, '');
      const rel = itemPath.startsWith(prefix)
        ? itemPath.slice(prefix.length).replace(/^\/+/, '')
        : (bp ? `${bp}/${item.name}` : (item.name || itemPath));
      // skipped paths are from the template's root (/drafts is skipped, /en/drafts isn't); a page by its
      // path without .html, any other file with its extension
      const skipPath = (isFolder ? (bp ? `${bp}/${item.name}` : item.name) : rel.replace(/\.html$/, '')) || '';
      if (skipPath && isSkipped(skipPath.toLowerCase(), deps.skip)) return;
      if (isFile) {
        list.files.push(rel || item.name);
        // the page's attachments live in a hidden folder next to it, which DA doesn't list (the Source Bus does)
        if (item.ext === 'html' && !deps.platform.listsHiddenFolders) list.queue.push({ path: bp ? `${bp}/.${item.name}` : `.${item.name}`, optional: true });
      } else if (isFolder) {
        list.queue.push({ path: bp ? `${bp}/${item.name}` : item.name });
      }
    });
  });
  progress(job, 15, 'Discovering files', `${list.files.length} found`);
  if (list.queue.length) return 0;
  if (!list.files.length) throw codeError('no_content', 502, { final: true });
  job.copy = {
    files: list.files, index: 0, copied: [], failed: [],
  };
  delete job.list;
  return next(job, 'copy');
}

/* ----- copy ----- */

async function copyFile(path, deps, ctx) {
  const p = deps.platform;
  // a platform that rewrote the links on the way says so (Helix 6 reads the file and writes it again)
  if (await p.copyContent(deps.template, path, ctx.site)) return;
  if (!/\.(html|json)$/.test(path)) return;
  const original = await p.readContent(ctx.site, path);
  if (original == null) return;
  const rewritten = rewriteContentRefs(original, ctx);
  if (rewritten !== original) await p.writeContent(ctx.site, path, rewritten);
}

async function phaseCopy(job, deps) {
  const { copy } = job;
  const ctx = {
    org: deps.org,
    template: deps.template,
    site: job.site,
    fromBase: deps.platform.contentBase(deps.template),
    toBase: deps.platform.contentBase(job.site),
  };
  if (!copy.index) await keepOwnConfig(job, deps);
  const batch = copy.files.slice(copy.index, copy.index + COPY_PER_SLICE);
  // one failing file shouldn't stop the rest of the site from being copied; one AEM refused or failed for now
  // (an error with retryAfter) is copied again after the wait
  const ok = await mapLimit(batch, PARALLEL, (file) => copyFile(file, deps, ctx).then(() => true, (e) => {
    deps.log?.(e.message);
    return e.retryAfter != null ? e : false;
  }));
  // the Source Bus doesn't know the site (anymore): AEM Code Sync may have replaced its config
  if (ok.some((r) => r?.notReady)) await keepOwnConfig(job, deps);
  const refused = (n) => ok[n]?.retryAfter != null;
  // the refused files go right after the others, so the next slice starts with them
  copy.files.splice(copy.index, batch.length, ...batch.filter((f, n) => !refused(n)), ...batch.filter((f, n) => refused(n)));
  batch.forEach((file, n) => {
    if (refused(n)) return;
    const into = ok[n] ? copy.copied : copy.failed;
    if (!into.includes(file)) into.push(file);
    copy.index += 1;
    progress(job, 15 + Math.floor((copy.index / copy.files.length) * 45), file, `${copy.index} / ${copy.files.length}`, file);
  });
  if (ok.includes(true)) delete copy.waited;
  if (batch.some((f, n) => refused(n))) {
    const wait = Math.max(...ok.filter((r) => r?.retryAfter != null).map((r) => waitFor(r, copy.waited)));
    copy.waited = (copy.waited || 0) + wait;
    if (copy.waited <= RATE_LIMIT_WAIT) {
      busy(job, wait);
      return wait;
    }
    // AEM keeps refusing: the demo is incomplete, every file not copied yet counts as failed
    copy.failed.push(...copy.files.slice(copy.index).filter((f) => !copy.failed.includes(f)));
    copy.index = copy.files.length;
    job.result.copyStopped = true;
    addLine(job, 'AEM kept refusing requests: the copy stopped');
  }
  if (copy.index < copy.files.length) return 0;
  if (!copy.copied.length) throw codeError('no_content', 502, { final: true });
  job.result.copyFailed = copy.failed;
  const paths = daPathsToApiPaths(copy.copied);
  // the redirects sheet's sources too: AEM applies a redirect on preview only once its source was previewed
  if (copy.copied.includes('redirects.json')) {
    const sources = redirectSources(await deps.platform.readContent(job.site, 'redirects.json').catch(() => null))
      .filter((p) => !paths.includes(p));
    paths.push(...sources);
    // Helix 6 previews a source without a page as 404, though the redirect works: not a failure there. Helix 5
    // previews it as 200 once its redirect is in place, so a 404 there is one
    if (deps.platform.name === 'hlx6') job.redirectSources = sources;
  }
  job.result.contentPaths = paths;
  delete job.copy;
  progress(job, 62, 'Syncing code to AEM');
  return next(job, 'codesync');
}

/* ----- config: DA config, AEM site config, query index ----- */

/** Creates (or replaces) the new site's config from the template's; true when it has the template's editor config. */
async function saveSiteConfig(job, deps) {
  const { org, template, platform: p } = deps;
  const base = await p.siteConfig(template);
  if (!base) throw codeError('template_config_missing', 502, { final: true });
  const config = buildNewSiteConfig(base, {
    org, template, site: job.site, email: job.email, contentSource: p.contentSource(job.site), now: new Date(deps.now()),
  });
  await p.saveSiteConfig(job.site, config);
  // Helix 6: the clone gets the template's stored files, not the pages its content overlay makes (json2html)
  if (platformOf(base) === 'hlx6' && base.content?.overlay) job.result.overlaySkipped = true;
  return !!config.editor;
}

/**
 * Helix 6: AEM Code Sync gives a new repo a default site config (content in DA), sometimes after the clone wrote
 * its own. Then the clone's goes back, before more is written to or previewed from the wrong place.
 */
async function keepOwnConfig(job, deps) {
  const p = deps.platform;
  if (p.name !== 'hlx6') return;
  if (platformOf(await p.siteConfig(job.site).catch(() => null)) !== 'hlx6') await saveSiteConfig(job, deps);
}

async function phaseConfig(job, deps) {
  const { org, template, platform: p } = deps;
  const { site, email } = job;
  const ctx = {
    org, template, site, email,
  };

  // the editor's config (DA: every sheet), best effort as before
  job.result.daConfigCopied = false;
  const contentConfig = await p.contentConfig(template);
  if (contentConfig.trim()) {
    job.result.daConfigCopied = await p.saveContentConfig(site, rewriteDaConfig(contentConfig, ctx));
    if (!job.result.daConfigCopied) deps.log?.('content config not copied');
  }

  progress(job, 11, 'Creating the site config');
  // a Helix 6 site has the editor's config in its site config
  if (await saveSiteConfig(job, deps)) job.result.daConfigCopied = true;

  progress(job, 12, 'Copying the query index config');
  const queryIndex = {
    copied: false, verified: false, skippedNoBaseline: false, error: null,
  };
  const yaml = await p.queryIndex(template);
  if (!yaml.trim()) {
    queryIndex.skippedNoBaseline = true;
  } else {
    try {
      await p.saveQueryIndex(site, yaml);
      queryIndex.copied = true;
      for (let i = 0; i < 6 && !queryIndex.verified; i += 1) {
        if (i) await deps.sleep(700);
        queryIndex.verified = !!(await p.queryIndex(site)).trim();
      }
    } catch (e) {
      queryIndex.error = e.message;
    }
  }
  job.result.queryIndex = queryIndex;
  // a full code sync (the template commit predates the repo's Code Sync membership); it runs while the
  // content is copied
  await p.syncCode(site).catch(() => {});
  job.codesync = { started: true, tries: 0 };
  job.list = { queue: [{ path: '' }], files: [] };
  progress(job, 15, 'Discovering files');
  return next(job, 'list');
}

/* ----- code sync ----- */

async function phaseCodeSync(job, deps) {
  const p = deps.platform;
  if (!job.codesync.started) {
    // a full sync: the template commit predates the repo's Code Sync membership
    await p.syncCode(job.site).catch(() => {});
    job.codesync.started = true;
  }
  const ready = await p.codeReady(job.site);
  if (!ready && job.codesync.tries < CODE_SYNC_TRIES - 1) {
    job.codesync.tries += 1;
    progress(job, 62, `Waiting for AEM Code Sync (${job.codesync.tries * 3}s)`);
    return 3000;
  }
  await keepOwnConfig(job, deps);
  job.result.codeSynced = ready;
  delete job.codesync;
  const { preview, publish } = pubOptions(job);
  if (!preview) {
    // the caller previews and publishes later (result.contentPaths)
    job.result.publish = { skipped: true };
    progress(job, 99, 'Giving you edit access in DA');
    return next(job, 'permissions');
  }
  job.pub = {
    stage: 'preview', andPublish: publish, paths: job.result.contentPaths, chunk: 0, job: null, polls: 0, preview: { ok: [], failed: [] },
  };
  return next(job, 'publish');
}

/* ----- preview + publish ----- */

/**
 * What a job previews and publishes. Publishing needs the preview. Jobs from before the preview option had
 * only `publish`, and false skipped both.
 */
export function pubOptions(job) {
  const preview = job.preview ?? job.publish !== false;
  return { preview, publish: preview && job.publish !== false };
}

function pubProgress(job, done) {
  const { pub } = job;
  const live = pub.stage === 'publish';
  const total = pub.paths.length || 1;
  // without publishing, previewing takes the whole range
  const [from, to] = live ? [82, 99] : [64, pub.andPublish === false ? 99 : 82];
  const pct = from + Math.floor((Math.min(done, total) / total) * (to - from));
  const verb = live ? 'Publishing' : 'Previewing';
  progress(job, pct, `${verb} ${pub.paths.length} pages and assets`, `${Math.min(done, total)} / ${pub.paths.length}`);
}

/** Moves to the next stage: preview → retry (5xx once) → publish → done. */
function nextStage(job) {
  const { pub } = job;
  if (pub.stage === 'preview' || pub.stage === 'retry') {
    if (pub.stage === 'preview') {
      pub.previewDone = { ok: pub.preview.ok, failed: pub.preview.failed };
    } else {
      // previews that failed with 5xx were tried once more
      pub.previewDone.ok.push(...pub.preview.ok);
      pub.previewDone.failed = [...pub.previewDone.failed.filter((f) => f.status < 500), ...pub.preview.failed];
    }
    const transient = pub.previewDone.failed.filter((f) => f.status >= 500).map((f) => f.path);
    if (pub.stage === 'preview' && transient.length) {
      Object.assign(pub, {
        stage: 'retry', paths: transient, chunk: 0, preview: { ok: [], failed: [] },
      });
      return;
    }
    if (pub.andPublish === false) {
      pub.stage = 'done';
      return;
    }
    // hidden DA attachment folders ("/.name/…") are previewed but never published: live doesn't serve them
    const publishable = pub.previewDone.ok.filter((p) => !/(^|\/)\.[^/]+\//.test(p));
    Object.assign(pub, {
      stage: 'publish', paths: publishable, chunk: 0, preview: { ok: [], failed: [] },
    });
    return;
  }
  pub.stage = 'done';
}

async function phasePublish(job, deps) {
  const { pub } = job;
  const p = deps.platform;
  const topic = pub.stage === 'publish' ? 'publish' : 'preview';
  try {
    if (!pub.job) {
      const paths = pub.paths.slice(pub.chunk * BULK_CHUNK, (pub.chunk + 1) * BULK_CHUNK);
      if (!paths.length) {
        nextStage(job);
      } else {
        pub.job = await p.startBulk(job.site, topic, paths);
        pub.polls = 0;
        pubProgress(job, pub.chunk * BULK_CHUNK);
        if (pub.chunk === 0) addLine(job, `${topic === 'publish' ? 'Publishing' : 'Previewing'} in bulk (one AEM job)`);
        return 2000;
      }
    } else {
      const d = await p.bulkJob(job.site, topic, pub.job);
      if (!d.done) {
        pub.polls += 1;
        if (pub.polls >= BULK_POLLS) throw new Error(`${topic} job did not finish in time`);
        if (d.processed != null) pubProgress(job, pub.chunk * BULK_CHUNK + d.processed);
        return 2000;
      }
      const { resources } = d;
      const redirectOnly = (x) => x.status === 404 && job.redirectSources?.includes(x.path);
      pub.preview.ok.push(...resources.filter((x) => x.status === 200).map((x) => x.path));
      pub.preview.failed.push(...resources.filter((x) => x.status !== 200 && !redirectOnly(x)).map((x) => ({ path: x.path, status: x.status })));
      pub.job = null;
      pub.chunk += 1;
      if (pub.chunk * BULK_CHUNK >= pub.paths.length) {
        if (pub.stage === 'publish') {
          pub.published = { ok: pub.preview.ok, failed: pub.preview.failed };
        }
        nextStage(job);
      }
    }
  } catch (e) {
    // AEM refuses requests for now: the job comes back after the wait (advance), until it waited long enough
    if (e.retryAfter != null && !waitedOut(job, e)) throw e;
    // automatic publish is best effort: the result says so and the manual Bulk app is the fallback
    deps.log?.(e.message);
    job.result.publish = { error: e.message };
    delete job.pub;
    progress(job, 99, 'Giving you edit access in DA');
    return next(job, 'permissions');
  }
  if (pub.stage !== 'done') return 0;
  job.result.publish = {
    previewed: pub.previewDone.ok.length,
    published: pub.published?.ok.length || 0,
    failed: [
      ...pub.previewDone.failed.map((f) => `preview ${f.path} (${f.status})`),
      ...(pub.published?.failed || []).map((f) => `publish ${f.path} (${f.status})`),
    ],
    ...(pub.andPublish === false ? { publishSkipped: true } : {}),
  };
  delete job.pub;
  // on Helix 6 a bulk publish updates only the sitemap: the query indexes are built once everything is live
  if (p.buildIndex && job.result.publish.published && job.result.queryIndex?.copied) {
    await p.buildIndex(job.site).catch((e) => { job.result.queryIndex.buildError = e.message; });
  }
  progress(job, 99, 'Giving you edit access in DA');
  return next(job, 'permissions');
}

/* ----- permissions, registry ----- */

async function phasePermissions(job, deps) {
  try {
    job.result.permissions = await deps.grantPermissions({ site: job.site, email: job.email, external: !!job.external });
  } catch (e) {
    job.result.permissions = { error: e.message };
  }
  progress(job, 99, 'Adding the demo to the registry');
  return next(job, 'registry');
}

/** Audit log: one row per created demo in DA <org>/demo-registry/demos.json (best effort). */
async function phaseRegistry(job, deps) {
  const p = deps.platform;
  try {
    await updateRegistry(p, (sheet) => {
      // a retried slice mustn't add the row twice
      if (sheet.data.some((row) => row.site === job.site && row.date === job.startedAt)) return false;
      sheet.data.push({
        date: job.startedAt,
        site: job.site,
        template: deps.template,
        customer: job.customerSite,
        requester: job.email,
        repo: `https://github.com/${deps.org}/${job.site}`,
      });
      return true;
    }, { wait: deps.sleep });
  } catch (e) {
    deps.log?.(`registry: ${e.message}`);
  }
  const { org } = deps;
  Object.assign(job.result, {
    site: job.site,
    previewUrl: `https://main--${job.site}--${org}.aem.page/`,
    liveUrl: `https://main--${job.site}--${org}.aem.live/`,
    daUrl: p.editorUrl(job.site),
    repoUrl: job.result.repoUrl || `https://github.com/${org}/${job.site}`,
    customerSite: job.customerSite,
  });
  job.status = 'done';
  progress(job, 100, 'Done');
  return next(job, 'done');
}

const PHASES = {
  repo: phaseRepo,
  list: phaseList,
  copy: phaseCopy,
  config: phaseConfig,
  codesync: phaseCodeSync,
  publish: phasePublish,
  permissions: phasePermissions,
  registry: phaseRegistry,
};

/**
 * Runs one slice of the job (mutates it). Returns the delay in ms before the next slice, or null when the
 * job has ended. Throws when the slice failed: the caller retries it or fails the job.
 */
export async function advance(job, deps) {
  if (job.status !== 'running') return null;
  const run = PHASES[job.phase];
  if (!run) throw codeError(`unknown_phase_${job.phase}`, 500, { final: true });
  let delay;
  try {
    delay = await run(job, deps);
    delete job.waited;
  } catch (e) {
    delay = retryLater(job, e);
  }
  job.updatedAt = new Date(deps.now()).toISOString();
  return job.status === 'running' ? delay : null;
}

/**
 * AEM refuses requests (rate limit) or fails for now (an error with retryAfter): the slice of a clone or delete
 * ends and runs again after the wait this returns, for a few minutes at most. Any other error is thrown again.
 */
export function retryLater(job, e) {
  if (e.retryAfter == null) throw e;
  if (waitedOut(job, e)) throw codeError('rate_limited', 503, { final: true });
  const delay = waitFor(e, job.waited);
  job.waited = (job.waited || 0) + delay;
  busy(job, delay);
  return delay;
}

/**
 * Who to record as the demo's owner (may delete it) once this clone created its repo: { email, repoId } of that
 * very repo, so a later demo of the same name isn't theirs. Else null.
 * Never from the GitHub repo description, which repo maintainers can edit.
 */
export function ownerToRecord(job) {
  return job.action !== 'delete' && job.repoCreated && job.repoId ? { email: job.email, repoId: job.repoId } : null;
}

/** Ends the job with an error: code (e.g. github_user_not_in_team_x) plus details for the caller. */
export function failJob(job, err, now = Date.now()) {
  job.status = 'failed';
  job.error = err.code || err.message || String(err);
  job.details = { ...(err.details || {}), ...(err.extra?.repoUrl ? { repoUrl: err.extra.repoUrl } : {}), phase: job.phase };
  job.message = 'Failed';
  job.updatedAt = new Date(now).toISOString();
  ['list', 'copy', 'codesync', 'pub', 'waiting'].forEach((k) => delete job[k]);
}
