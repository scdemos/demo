// Deleting CloneIt demos, and the Demo Admin list of them (tools/demo-admin).
// A delete runs as a job (newDeleteJob, advanceDelete) in the site's CloneJob, one step per slice; every step
// is safe to run again. The demo's requester (as the worker recorded it) or a demo admin may start it: DA
// decides, with the caller's own token, whether they are an admin (they can write the whole org). Work is done with the technical account
// and GitHub token. A site is deleted only when it is a CloneIt demo: its own scdemos repo tagged
// customer-demo, code from that repo, content in content.da.live/<org>/<site>/ (Helix 6: its own Source Bus).
// Other sites (the templates, repoless clones, MSM sites, sites sharing another site's content) are refused.

import { loadTemplates } from './templates.js';
import { hlx6, platformFor, platformOf } from './platform.js';
import { markDeleted, openDemos, readRegistry, updateRegistry } from './registry.js';
import { fromResult } from './queue-result.js';
import { retryLater } from './clone.js';
import { listShares } from './share.js';

const DA_ORIGIN = 'https://admin.da.live';
const SITE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const JOB_RE = /^job-[a-z0-9-]+$/i;
const BULK_MAX = 1000;
const JOB_POLLS = 900; // polls of one bulk job, 2s apart: 30 minutes
const DEMO_TOPIC = 'customer-demo';

export const DELETE_STEPS = ['scan', 'unpublish', 'unpreview', 'permissions', 'content', 'site', 'repo', 'registry'];

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const list = (v) => String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const orgOf = (env) => env.ORG || 'scdemos';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Branch Previews set SITE_PREFIX (ci-): they only create, grant and delete sites with that prefix. */
export const outsidePrefix = (site, env) => Boolean(env.SITE_PREFIX) && !String(site).startsWith(env.SITE_PREFIX);

/** Template sites (every row of the template sheet), PROTECTED_SITES and, on Previews, names outside the prefix. */
export function isProtected(site, env, templates) {
  return site === 'demo-registry' || templates.some((t) => t.site === site) || list(env.PROTECTED_SITES).includes(site) || outsidePrefix(site, env);
}

/** True when DA says the caller can write the whole org. */
export async function isDemoAdmin(userToken, env, fetchImpl = fetch) {
  return assertDemoAdmin(userToken, env, fetchImpl).then(() => true, () => false);
}

/**
 * Throws unless DA says the caller can write the whole org (x-da-actions: /=read,write on the org listing):
 * demo_admins_only when it says they can't, da_read_failed_<status> when it can't answer.
 */
export async function assertDemoAdmin(userToken, env, fetchImpl = fetch) {
  const res = await fetchImpl(`${DA_ORIGIN}/list/${orgOf(env)}`, { headers: { Authorization: `Bearer ${userToken}` } });
  if (res.status === 429 || res.status >= 500) throw fail(`da_read_failed_${res.status}`, 502);
  const [path, actions = ''] = String(res.headers.get('x-da-actions') || '').split('=');
  if (!res.ok || path !== '/' || !actions.split(',').includes('write')) throw fail('demo_admins_only', 403);
}

const requesterOf = (description) => /\(requested by ([^()\s]+)\)$/.exec(String(description || '').trim())?.[1] || '';

/** Every scdemos repo tagged customer-demo, from GitHub's search. */
async function searchDemoRepos(org, gh) {
  const repos = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh(`/search/repositories?q=${encodeURIComponent(`org:${org} topic:${DEMO_TOPIC}`)}&per_page=100&page=${page}`);
    if (!res.ok) throw fail(`github_search_failed_${res.status}`, 502);
    const items = res.json?.items || [];
    repos.push(...items);
    if (items.length < 100) break;
  }
  return repos;
}

/**
 * CloneIt demos: scdemos repos tagged customer-demo, newest first, protected sites left out; `shared`: how many
 * people each is shared with.
 */
export async function listClones(env, gh, adminFetch) {
  const org = orgOf(env);
  // read side by side: none needs another. The permissions sheet is only for the share counts, so it may fail
  const [templates, repos, registry, config] = await Promise.all([
    loadTemplates(env, adminFetch),
    searchDemoRepos(org, gh),
    readRegistry(platformFor({ org, adminFetch })),
    adminFetch('da', `/config/${org}/`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  const clones = [];
  repos.forEach((r) => {
    const site = String(r.name || '').toLowerCase();
    if (!SITE_RE.test(site) || isProtected(site, env, templates)) return;
    clones.push({
      site,
      requester: requesterOf(r.description),
      created: r.created_at,
      updated: r.pushed_at,
      repoUrl: r.html_url,
      liveUrl: `https://main--${site}--${org}.aem.live/`,
    });
  });
  // demos the registry still has that the search didn't find: their repo is gone (deleted by hand, or a delete
  // that stopped after it), so they're listed for what's left of them to be deleted too. Search can lag or
  // stop short, so each one's repo is looked up before it's called gone.
  const listed = new Set(clones.map((c) => c.site));
  const unlisted = [...openDemos(registry)]
    .filter(([site]) => !listed.has(site) && SITE_RE.test(site) && !isProtected(site, env, templates));
  const looked = await Promise.all(unlisted.map(async ([site, row]) => {
    const res = await gh(`/repos/${org}/${site}`);
    if (!res.ok && res.status !== 404) throw fail(`repo_read_failed_${res.status}`, 502);
    // a repo that took the name but isn't a CloneIt demo is neither listed nor deleted
    if (res.ok) {
      const topics = await gh(`/repos/${org}/${site}/topics`);
      if (!topics.ok) throw fail(`repo_topics_read_failed_${topics.status}`, 502);
      if (!(topics.json?.names || []).includes(DEMO_TOPIC)) return null;
    }
    return {
      site,
      requester: String(row.requester || ''),
      created: row.date || '',
      updated: '',
      repoUrl: res.ok ? (res.json?.html_url || `https://github.com/${org}/${site}`) : '',
      repoGone: !res.ok,
      liveUrl: `https://main--${site}--${org}.aem.live/`,
    };
  }));
  clones.push(...looked.filter(Boolean));
  // how many people each demo is shared with, from one read of the permissions sheet; left out when DA can't say
  if (config?.permissions) {
    clones.forEach((c) => { c.shared = c.requester ? listShares(config, c.site, c.requester).length : 0; });
  }
  return clones.sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

/**
 * Proves `site` is a CloneIt demo we may delete: its repo, tagged customer-demo, or once that repo is gone (e.g.
 * deleted by hand) its open row in the demo registry, which only the worker and demo admins write. Returns
 * { config, repoGone, repoId } (config null once the site config is gone).
 */
export async function assertClone(site, step, env, { gh, adminFetch }) {
  const org = orgOf(env);
  if (!SITE_RE.test(site || '') || site.length > 50) throw fail('invalid_site_name');
  if (isProtected(site, env, await loadTemplates(env, adminFetch))) throw fail('site_is_protected', 403);
  const repo = await gh(`/repos/${org}/${site}`);
  let repoId = null;
  if (repo.status === 404) {
    // the last steps only finish up: nothing of the demo is read or deleted anymore
    if (step === 'repo' || step === 'registry') return { config: null, repoGone: true, repoId: null };
    if (!openDemos(await readRegistry(platformFor({ org, adminFetch }))).has(site)) throw fail('not_a_cloneit_demo', 403);
  } else {
    if (!repo.ok) throw fail(`repo_read_failed_${repo.status}`, 502);
    const topics = await gh(`/repos/${org}/${site}/topics`);
    if (!(topics.json?.names || []).includes(DEMO_TOPIC)) throw fail('not_a_cloneit_demo', 403);
    repoId = repo.json?.id || null;
  }
  const repoGone = repo.status === 404;
  const res = await adminFetch('helix', `/config/${org}/sites/${site}.json`);
  if (res.status === 404) return { config: null, repoGone, repoId };
  if (!res.ok) throw fail(`site_config_read_failed_${res.status}`, 502);
  const config = await res.json();
  const source = String(config?.content?.source?.url || '').replace(/\/?$/, '/');
  const { owner, repo: codeRepo } = config?.code || {};
  // a site that shows another folder's content (e.g. the template's) must never be unpublished from here. A Helix 6
  // demo's content is its own Source Bus site, which the API stores as type sourcebus without a url
  const own = platformOf(config) === 'hlx6'
    ? !config.content.source.url || source === `${hlx6({ org, adminFetch }).contentSource(site).url}/`
    : source === `https://content.da.live/${org}/${site}/`;
  if (!own) throw fail('content_source_not_the_demo_folder', 409);
  if (owner !== org || codeRepo !== site) throw fail('code_not_the_demo_repo', 409);
  return { config, repoGone, repoId };
}

const helixBase = (env, site) => `/${orgOf(env)}/${site}/main`;

async function startBulk(adminFetch, path, body) {
  const res = await adminFetch('helix', path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw fail(`bulk_job_failed_${res.status}${res.headers.get('x-error') ? `: ${res.headers.get('x-error')}` : ''}`, 502);
  const { job } = await res.json();
  return { topic: job.topic, name: job.name };
}

/** How many pages the status job found online (preview or live), not counting redirects. */
async function scannedCount(env, site, job, adminFetch) {
  const [preview, live] = await Promise.all([
    scannedPaths(env, site, job, 'preview', adminFetch),
    scannedPaths(env, site, job, 'publish', adminFetch),
  ]);
  return new Set([...preview, ...live]).size;
}

/** Paths the status job found with a preview (or live) version, skipping redirects from the redirects sheet. */
async function scannedPaths(env, site, job, field, adminFetch) {
  if (!JOB_RE.test(String(job || ''))) throw fail('scan_job_required');
  const res = await adminFetch('helix', `/job${helixBase(env, site)}/status/${job}/details`);
  if (!res.ok) throw fail(`scan_job_read_failed_${res.status}`, 502);
  const details = await res.json();
  if (details.state !== 'stopped') throw fail('scan_not_finished', 409);
  const redirect = field === 'publish' ? 'publishConfigRedirectLocation' : 'previewConfigRedirectLocation';
  return (details.data?.resources || [])
    .filter((r) => r[`${field}LastModified`] && !r[redirect])
    .map((r) => r.path);
}

async function removeBulk(env, site, job, kind, adminFetch) {
  const paths = await scannedPaths(env, site, job, kind === 'live' ? 'publish' : 'preview', adminFetch);
  const jobs = [];
  for (let i = 0; i < paths.length; i += BULK_MAX) {
    jobs.push(await startBulk(adminFetch, `/${kind}${helixBase(env, site)}/*`, { paths: paths.slice(i, i + BULK_MAX), delete: true }));
  }
  return { count: paths.length, jobs };
}

/** Drops the permissions rows that belong to the site (/<site>/CONFIG, /<site>/**, …); every other row stays. */
export function withoutSiteRows(orgConfig, site) {
  const sheet = orgConfig?.permissions;
  if (!Array.isArray(sheet?.data)) throw fail('org_config_has_no_permissions_sheet', 502);
  const mine = (r) => String(r.path || '').trim().toLowerCase().startsWith(`/${site}/`);
  const removed = sheet.data.filter(mine);
  if (!removed.length) return { config: null, removed };
  const data = sheet.data.filter((r) => !mine(r));
  return { config: { ...orgConfig, permissions: { ...sheet, data, total: data.length, limit: data.length } }, removed };
}

export async function removePermissions(env, site, adminFetch, wait) {
  const path = `/config/${orgOf(env)}/`;
  const read = async () => {
    const res = await adminFetch('da', path);
    if (!res.ok) throw fail(`org_config_read_failed_${res.status}`, 502);
    return res.text();
  };
  let removed = [];
  // DA config has no conditional write: re-read just before writing and start over if anything changed
  // (CloneIt may be granting someone at the same time), then re-read after writing to check our rows are gone
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const before = await read();
    const next = withoutSiteRows(JSON.parse(before), site);
    if (!next.config) return { removed: removed.map((r) => r.path) };
    if (attempt === 3) break;
    if (await read() !== before) {
      await wait(500);
    } else {
      if (!removed.length) ({ removed } = next);
      const form = new FormData();
      form.append('config', JSON.stringify(next.config));
      const put = await adminFetch('da', path, { method: 'POST', body: form });
      if (!put.ok) throw fail(`org_config_write_failed_${put.status}`, 502);
      await wait(500);
    }
  }
  throw fail('org_config_write_not_confirmed', 502);
}

/** Deletes the site's DA folder; DA deletes a page of keys per call and answers 206 while more remain. */
async function removeContent(env, site, adminFetch) {
  const path = `/source/${orgOf(env)}/${site}`;
  for (let i = 0; i < 200; i += 1) {
    const res = await adminFetch('da', path, { method: 'DELETE' });
    if (res.status === 204 || res.status === 404) return { deleted: true };
    if (res.status !== 206) throw fail(`content_delete_failed_${res.status}`, 502);
  }
  return { deleted: false, more: true };
}

/** Runs one delete step for `site`; with `repoId`, only while the repo is still that very repo. */
export async function deleteCloneStep({
  site, step, job, repoId: expected, repoGoneAtStart = false, platform = '',
}, env, { gh, adminFetch }, wait = sleep, now = Date.now) {
  if (!DELETE_STEPS.includes(step)) throw fail('invalid_step');
  const { config, repoGone, repoId } = await assertClone(site, step, env, { gh, adminFetch });
  // the delete was allowed for one repo (or for none left): never go on against one that took its name since
  if (expected && !repoGone && repoId !== expected) throw fail('repo_changed', 409);
  if (repoGoneAtStart && !repoGone) throw fail('repo_changed', 409);
  const org = orgOf(env);
  // a Helix 6 demo's pages and content are removed through the Helix 6 API
  const api = platformOf(config) === 'hlx6' && hlx6({
    org, adminFetch, sleep: wait, now,
  });
  // without a site config the site serves nothing: there is nothing left to scan, unpublish or unpreview
  if (['scan', 'unpublish', 'unpreview'].includes(step) && !config) return { step, skipped: 'site_config_gone' };
  if (step === 'scan') {
    // the Helix 6 bulk jobs find the pages themselves
    if (api) return { step, platform: 'hlx6' };
    return { step, job: await startBulk(adminFetch, `/status${helixBase(env, site)}/*`, { paths: ['/*'], select: ['preview', 'live'] }) };
  }
  if (api && (step === 'unpublish' || step === 'unpreview')) {
    // the sheets its bulk jobs leave out: the redirects and the metadata sheets the site config names
    const sheets = ['/redirects.json', ...[].concat(config.metadata?.source || '/metadata.json').map((s) => `/${String(s).replace(/^\/+/, '')}`)];
    return { step, platform: 'hlx6', job: await api.removeAll(site, step === 'unpublish' ? 'publish' : 'preview', sheets) };
  }
  if (step === 'unpublish') return { step, ...(await removeBulk(env, site, job, 'live', adminFetch)) };
  if (step === 'unpreview') return { step, ...(await removeBulk(env, site, job, 'preview', adminFetch)) };
  if (step === 'permissions') {
    // through the org's queue (OrgConfig) when deployed, so a clone granting someone can't write back these rows
    const removed = env.ORG_CONFIG
      ? fromResult(await env.ORG_CONFIG.getByName(orgOf(env)).remove(site))
      : await removePermissions(env, site, adminFetch, wait);
    return { step, ...removed };
  }
  if (step === 'content' && api) return { step, platform: 'hlx6', ...(await api.removeContent(site)) };
  // a Helix 6 demo whose site config went away during the delete: its Source Bus doesn't answer anymore, and the
  // DA folder of that name isn't the demo's
  if (step === 'content' && platform === 'hlx6') return { step, platform: 'hlx6', left: true };
  if (step === 'content') return { step, ...(await removeContent(env, site, adminFetch)) };
  if (step === 'site') {
    if (!config) return { step, skipped: 'site_config_gone' };
    const res = await adminFetch('helix', `/config/${org}/sites/${site}.json`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw fail(`site_config_delete_failed_${res.status}`, 502);
    return { step, deleted: true };
  }
  if (step === 'registry') {
    // the registry is a log: the demo's rows stay, dated deleted, so the demo isn't listed anymore
    // best effort: the demo is gone by now; if this fails its row stays open, so Demo Admin still lists it
    // ("repo already deleted") and deleting it again finishes this
    try {
      const marked = await updateRegistry(platformFor({ org, adminFetch }), (sheet) => markDeleted(sheet, site, new Date(now()).toISOString()), { wait });
      return { step, marked };
    } catch (e) {
      return { step, marked: false, error: e.message };
    }
  }
  // step === 'repo'
  if (repoGone) return { step, skipped: 'repo_gone' };
  // GitHub deletes by name only: look at the id once more right before, to keep the window to one request
  if (expected) {
    const current = await gh(`/repos/${org}/${site}`);
    if (current.status === 404) return { step, skipped: 'repo_gone' };
    if (current.json?.id !== expected) throw fail('repo_changed', 409);
  }
  const res = await gh(`/repos/${org}/${site}`, { method: 'DELETE' });
  if (res.status === 403) throw fail(`github_repo_delete_forbidden${res.json?.message ? `: ${res.json.message}` : ''}`, 502);
  if (!res.ok && res.status !== 404) throw fail(`github_repo_delete_failed_${res.status}`, 502);
  return { step, deleted: true };
}

/** State of a bulk job started by a delete step. */
export async function jobState({ site, topic, name }, env, { gh, adminFetch }) {
  if (!['status', 'live-remove', 'preview-remove', 'live', 'preview'].includes(topic) || !JOB_RE.test(String(name || ''))) throw fail('invalid_job');
  const { config } = await assertClone(site, 'scan', env, { gh, adminFetch });
  if (platformOf(config) === 'hlx6') {
    const d = await hlx6({ org: orgOf(env), adminFetch }).bulkJob(site, topic, `${topic}/${name}`);
    // a page it couldn't remove; one that was gone already is fine
    const failed = d.done ? d.resources.filter((r) => r.status !== 204 && r.status !== 404).length : 0;
    return { state: d.done ? 'stopped' : 'running', progress: { processed: d.processed ?? 0, total: d.total ?? 0, failed } };
  }
  const res = await adminFetch('helix', `/job${helixBase(env, site)}/${topic}/${name}`);
  if (!res.ok) throw fail(`job_read_failed_${res.status}`, 502);
  const j = await res.json();
  return { state: j.state, progress: j.progress || null };
}

/* ---------- delete job: the steps above in order, with progress for the caller ---------- */

/**
 * May `email` delete the demo? Its requester as the worker recorded it for this very repo (`owner`; never the
 * editable GitHub repo description), or a demo admin. Demos without that record: demo admins only.
 */
export async function assertMayDelete(owner, email, userToken, env) {
  if (!owner || owner !== email) await assertDemoAdmin(userToken, env);
}

// phase → [percent when it starts, what it is doing, next phase]
const DELETE_PLAN = {
  scan: [5, 'Finding its pages', 'unpublish'],
  unpublish: [20, 'Unpublishing its pages', 'unpreview'],
  unpreview: [45, 'Unpreviewing its pages', 'permissions'],
  permissions: [70, 'Removing its permissions', 'content'],
  content: [75, 'Deleting its content in DA', 'site'],
  site: [90, 'Deleting the site', 'repo'],
  repo: [95, 'Deleting the GitHub repo', 'registry'],
  registry: [98, 'Marking it deleted in the demo registry', null],
};
const RECENT = 60;
const pages = (n) => `${n} page${n === 1 ? '' : 's'}`;

export function newDeleteJob({
  site, email, demoRequester = '', repoId = null, repoGone = false,
}, now = Date.now()) {
  const at = new Date(now).toISOString();
  return {
    action: 'delete',
    site,
    repoId,
    repoGone,
    email,
    demoRequester,
    status: 'running',
    phase: 'scan',
    percent: DELETE_PLAN.scan[0],
    message: DELETE_PLAN.scan[1],
    count: '',
    recent: [],
    lines: 0,
    attempts: 0,
    startedAt: at,
    updatedAt: at,
    result: {},
    waiting: [],
  };
}

function addLine(job, line) {
  job.recent = [...job.recent, line].slice(-RECENT);
  job.lines = (job.lines || 0) + 1;
}

/** What the job's current step is doing. */
const phaseMessage = (job) => (job.platform === 'hlx6' && job.phase === 'content'
  ? 'Deleting its content in the Source Bus'
  : DELETE_PLAN[job.phase][1]);

/** Ends the current step with `line` and moves on; the last step ends the job. */
function finishStep(job, line) {
  addLine(job, line);
  job.count = '';
  const nextPhase = DELETE_PLAN[job.phase][2];
  if (!nextPhase) {
    Object.assign(job, { status: 'done', percent: 100, message: `${job.site} is deleted` });
    addLine(job, job.message);
    delete job.waiting;
    return null;
  }
  job.phase = nextPhase;
  [job.percent] = DELETE_PLAN[nextPhase];
  job.message = phaseMessage(job);
  return 0;
}

const finalFail = (msg, details) => Object.assign(fail(msg, 502), { final: true, details });

/**
 * Runs one slice of a delete (mutates the job): one step, or one look at a bulk job it waits for.
 * Returns the delay before the next slice, or null once the job has ended. Throws when the slice failed.
 */
export async function advanceDelete(job, deps) {
  try {
    const delay = await deleteSlice(job, deps);
    // after waiting for AEM, say again what the step does
    if (job.waited && job.status === 'running') job.message = phaseMessage(job);
    delete job.waited;
    return delay;
  } catch (e) {
    return retryLater(job, e);
  }
}

async function deleteSlice(job, {
  env, gh, adminFetch, wait = sleep, now = Date.now,
}) {
  if (job.status !== 'running') return null;
  const deps = { gh, adminFetch };
  const { site, phase } = job;
  if (!DELETE_PLAN[phase]) throw finalFail(`unknown_phase_${phase}`);
  job.updatedAt = new Date(now()).toISOString();

  if (job.waiting?.length) {
    const [w] = job.waiting;
    const st = await jobState({ site, topic: w.topic, name: w.name }, env, deps);
    const p = st.progress;
    if (p) job.count = `${p.processed} / ${p.total}`;
    if (st.state !== 'stopped') {
      // a job that never ends (AEM lost its run): stop instead of asking forever
      job.polls = (job.polls || 0) + 1;
      if (job.polls > JOB_POLLS) throw finalFail(`${phase}_job_stuck`);
      return 2000;
    }
    delete job.polls;
    // stop before anything is deleted for good while pages may still be online
    if (p?.failed) throw finalFail(`${phase}_failed`, { failed: p.failed });
    job.waiting.shift();
    if (job.waiting.length) return 0;
    // a status job's progress doesn't count pages: count what it found
    if (phase === 'scan') return finishStep(job, `Found ${pages(await scannedCount(env, site, job.scanJob, adminFetch))}`);
    // Helix 6: what its bulk job found
    if (job.platform === 'hlx6') {
      job.result[`${phase}ed`] = p?.total || 0;
      return finishStep(job, `${phase === 'unpublish' ? 'Unpublished' : 'Unpreviewed'} ${pages(p?.total || 0)}`);
    }
    return finishStep(job, job.stepLine);
  }

  const result = (key, value) => { job.result[key] = value; };
  if ((phase === 'unpublish' || phase === 'unpreview') && !job.scanJob && job.platform !== 'hlx6') {
    result(`${phase}ed`, 0);
    return finishStep(job, `Nothing to ${phase}`);
  }
  const r = await deleteCloneStep({
    site, step: phase, job: job.scanJob || '', repoId: job.repoId, repoGoneAtStart: !!job.repoGone, platform: job.platform,
  }, env, deps, wait, now);
  if (phase === 'scan') {
    if (r.skipped) return finishStep(job, 'The site has no config, so nothing of it is online');
    if (r.platform === 'hlx6') {
      job.platform = 'hlx6';
      return finishStep(job, 'No scan needed on Helix 6');
    }
    job.scanJob = r.job.name;
    job.waiting = [r.job];
    return 0;
  }
  if (phase === 'unpublish' || phase === 'unpreview') {
    // Helix 6: counted once its bulk job is done
    if (r.platform === 'hlx6') {
      job.waiting = [r.job];
      return 0;
    }
    result(`${phase}ed`, r.skipped ? 0 : r.count);
    job.stepLine = `${phase === 'unpublish' ? 'Unpublished' : 'Unpreviewed'} ${pages(r.count || 0)}`;
    job.waiting = r.jobs || [];
    return job.waiting.length ? 0 : finishStep(job, job.stepLine);
  }
  if (phase === 'permissions') {
    result('permissionsRemoved', r.removed);
    return finishStep(job, r.removed.length ? `Removed permissions for ${r.removed.join(', ')}` : 'No permissions to remove');
  }
  if (phase === 'content') {
    if (r.more) {
      job.contentRounds = (job.contentRounds || 0) + 1;
      if (job.contentRounds > 20) throw finalFail('content_not_deleted');
      return 0;
    }
    if (r.left) {
      result('content', false);
      return finishStep(job, 'Its content in the Source Bus is left: its site config was gone before the delete got to it');
    }
    result('content', true);
    return finishStep(job, r.platform === 'hlx6' ? 'Deleted its content in the Source Bus' : 'Deleted its content in DA');
  }
  if (phase === 'site') {
    result('site', true);
    return finishStep(job, r.skipped ? 'The site was already gone' : 'Deleted the site');
  }
  if (phase === 'registry') {
    result('registry', r.error ? { error: r.error } : r.marked);
    if (r.error) return finishStep(job, `Couldn't mark it deleted in the demo registry (${r.error}): delete it again to finish that`);
    return finishStep(job, r.marked ? 'Marked it deleted in the demo registry' : 'It had no open row in the demo registry');
  }
  result('repo', true);
  return finishStep(job, r.skipped ? 'The GitHub repo was already gone' : `Deleted the GitHub repo ${orgOf(env)}/${site}`);
}
