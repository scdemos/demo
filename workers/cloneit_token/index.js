// CloneIt / Demo Creator worker.
//   POST /whoami        → verified caller { email, standalone }
//   POST /clones        → start a clone { site, githubUser, customerSite, template, preview, publish } (runs in CloneJob, clone.js); 202 + status
//   GET  /clones        → the caller's own demos (from the demo registry)
//   GET  /names/<site>  → whether POST /clones would take this name for the caller, and if not why
//   GET  /clones/<site> → status of the caller's clone or delete: phase, percent, recent lines, then result or error
//   DELETE /clones/<site> → the demo's requester or a demo admin deletes a CloneIt demo (CloneJob, admin.js); 202 + status
//   GET  /clones/<site>/share → the demo's requester or a demo admin: who it's shared with, as editor or viewer (share.js)
//   PUT  /clones/<site>/share → the demo's requester or a demo admin shares it { email, role: editor | viewer, githubUser }
//   DELETE /clones/<site>/share/<email> → the demo's requester or a demo admin takes a share away
//   POST /standalone    → create scdemos/<site> from the template repo, add it to AEM Code Sync, make the requester admin
//   POST /permissions   → give the requester write on /<site>/CONFIG and /<site>/** in the org's DA permissions sheet
//   POST /browse        → someone outside Adobe: read on the live templates (their content and config)
//   POST /admin/clones  → demo admins: the CloneIt demos (see admin.js)
//   GET  /admin/partners → demo admins: who left the partners sheet and still has read on a template from here
//   DELETE /admin/partners/<email> → demo admins: takes that access back
//   GET  /products/<org>/<site>/…/index.json → public: a site's Edge Commerce product index, with CORS
//   POST /              → readiness ping (never returns a token)
// Every route but /products requires the caller's own Adobe IMS access token (Authorization: Bearer …, as
// provided by the DA SDK), validated against IMS and restricted to ALLOWED_EMAIL_DOMAINS, or with PUBLIC_ACCESS
// also to partners or anyone with an Adobe account (audience.js; external callers clone live templates,
// without a GitHub account and without access to the template). CORS origin checks
// are a browser convenience only; they are not authentication. Callers with a token and no Origin (servers)
// are let through. The technical account's token never leaves the worker.

import {
  assertDemoAdmin, isDemoAdmin, listClones, assertClone, assertMayDelete, outsidePrefix,
} from './admin.js';
import { productIndex } from './commerce.js';
import { loadTemplates, pickTemplate, visibleTemplates } from './templates.js';
import { fromResult } from './queue-result.js';
import { checkNameFree, normalizeCustomerUrl, siteNameError } from './clone.js';
import { platformFor, platformOf } from './platform.js';
import { openDemos, readRegistry } from './registry.js';
import {
  applyShare, assertNoJobRunning, listShares, shareRequest, updateOrgConfig,
} from './share.js';
import {
  audienceOf, isInternal, isPartner, needsPartners, publicMode,
} from './audience.js';
import { currentPartners, loadPartners } from './partners.js';

const IMS_TOKEN_URL = 'https://ims-na1.adobelogin.com/ims/token/v3';
const IMS_ORIGIN = 'https://ims-na1.adobelogin.com';
const GITHUB_API = 'https://api.github.com';
const DEFAULT_ORG = 'scdemos';
const HELIX_ORIGIN = 'https://admin.hlx.page';
const API_ORIGIN = 'https://api.aem.live';
const DA_ORIGIN = 'https://admin.da.live';
const ERROR_SOURCE = 'cloneit-worker';
const SITE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

let cachedToken = null;
let cachedExpiry = 0;
const userCache = new Map(); // token hash → { email, exp }

function getAllowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);
}

/**
 * Exact match, or a `*` wildcard for one branch label: `https://*--demo--scdemos.aem.page` allows
 * `https://custdemo--demo--scdemos.aem.page` (branch previews), never extra subdomains or other hosts.
 */
export function originMatches(origin, env) {
  if (!origin) return false;
  return getAllowedOrigins(env).some((allowed) => {
    if (!allowed.includes('*')) return allowed === origin;
    const re = new RegExp(`^${allowed.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?')}$`);
    return re.test(origin);
  });
}

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const match = originMatches(origin, env) ? origin : '';
  return {
    'Access-Control-Allow-Origin': match,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Expose-Headers': 'x-error',
    Vary: 'Origin',
  };
}

/** Browsers must come from an allowed origin; a server sends no Origin and is let through only with a token. */
function isOriginAllowed(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return !!request.headers.get('Authorization');
  return originMatches(origin, env);
}

function jsonResponse(cors, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

function workerErr(cors, message, status, extra = {}) {
  return jsonResponse(cors, { error: message, source: ERROR_SOURCE, ...extra }, status);
}

function stripPathPrefix(pathname, env) {
  const raw = (env.PATH_PREFIX || '').trim().replace(/^\/+|\/+$/g, '');
  if (!raw) return pathname;
  const prefix = `/${raw}`;
  if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
    const rest = pathname.slice(prefix.length) || '/';
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  return pathname;
}

/** True when a site name or path is in demo-registry, however it's written. */
const namesRegistry = (path) => String(path).toLowerCase().includes('demo-registry');

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function decodeJwtPayload(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return null;
  }
}

/** Validates the caller's IMS access token; returns { email, audience } (audience.js) or throws with .status. */
export async function verifyUser(request, env, fetchImpl = fetch) {
  const fail = (msg, status = 401) => Object.assign(new Error(msg), { status });
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) throw fail('sign_in_required: open this tool from da.live while signed in');
  const claims = decodeJwtPayload(token);
  const allowedClients = (env.IMS_CLIENT_IDS || 'darkalley').split(',').map((c) => c.trim());
  if (!claims?.client_id || !allowedClients.includes(claims.client_id)) throw fail('token_not_accepted');
  // IMS's answer (who the token is) is kept 5 minutes; who may come in is decided on every call, so a partner
  // taken off the partners sheet is out within its minute
  const key = await sha256(token);
  let who = userCache.get(key);
  if (!who || who.exp <= Date.now()) {
    const cid = encodeURIComponent(claims.client_id);
    const headers = { Authorization: `Bearer ${token}` };
    const valid = await fetchImpl(`${IMS_ORIGIN}/ims/validate_token/v1?client_id=${cid}&type=access_token`, { headers });
    const v = await valid.json().catch(() => ({}));
    if (!valid.ok || v.valid !== true) throw fail('token_invalid');
    const prof = await fetchImpl(`${IMS_ORIGIN}/ims/profile/v1?client_id=${cid}`, { headers });
    if (!prof.ok) throw fail(`ims_profile_failed_${prof.status}`, 502);
    const p = await prof.json().catch(() => ({}));
    const email = String(p.email || '').trim().toLowerCase();
    if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) throw fail('user_not_allowed', 403);
    // only a good answer is kept: a failed lookup is asked again on the next call
    who = { email, profile: { emailVerified: p.emailVerified }, exp: Date.now() + 5 * 60 * 1000 };
    userCache.set(key, who);
  }
  const { email, profile } = who;
  // the partners sheet is read only for someone outside Adobe while PUBLIC_ACCESS is partners
  const partners = needsPartners(email, env) ? await loadPartners(env, techFetch(env)) : [];
  const audience = audienceOf(email, profile, env, partners);
  return { email, audience };
}

async function generateToken(env) {
  const now = Date.now();
  if (cachedToken && cachedExpiry > now + 5 * 60 * 1000) return cachedToken;
  const body = new URLSearchParams({
    client_id: env.ADOBE_CLIENT_ID,
    client_secret: env.ADOBE_CLIENT_SECRET,
    grant_type: 'client_credentials',
    scope: env.ADOBE_SCOPES || 'openid,AdobeID',
  });
  const resp = await fetch(IMS_TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  if (!resp.ok) throw new Error(`IMS token request failed: ${resp.status}`);
  const data = await resp.json();
  cachedToken = data.access_token;
  cachedExpiry = now + (data.expires_in * 1000);
  return cachedToken;
}

/* ---------- standalone: GitHub repo + AEM Code Sync ---------- */

export function githubClient(env, fetchImpl = fetch) {
  return async (path, init = {}) => {
    const res = await fetchImpl(`${GITHUB_API}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GITHUB_PROVISION_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'scdemos-demo-creator',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { status: res.status, ok: res.ok, json };
  };
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Throws 403 unless the GitHub user is in the demo's team (or the org, when no team is configured). */
export async function assertMember(githubUser, env, gh) {
  const org = env.ORG || DEFAULT_ORG;
  const m = env.GITHUB_TEAM
    ? await gh(`/orgs/${org}/teams/${env.GITHUB_TEAM}/memberships/${githubUser}`)
    : await gh(`/orgs/${org}/members/${githubUser}`);
  const ok = env.GITHUB_TEAM ? m.ok && m.json?.state === 'active' : m.status === 204;
  if (!ok) {
    // people join the team through the Access App: tell the caller where
    const signUpUrl = env.ACCESS_APP_URL || 'https://da.live/app/scdemos/demo/tools/access/access';
    throw Object.assign(new Error(`github_user_not_in_${env.GITHUB_TEAM ? `team_${env.GITHUB_TEAM}` : `org_${org}`}`), { status: 403, extra: { signUpUrl } });
  }
}

/**
 * Creates scdemos/<site> from the template's repo (scdemos/<template>, or templateRepo when the template runs
 * another one's code) and adds it to the AEM Code Sync installation.
 */
export async function provisionStandalone({
  site, githubUser, email, resume, template, templateRepo, external = false,
}, env, gh, wait = sleep) {
  const org = env.ORG || DEFAULT_ORG;
  const tOwner = org;
  const tRepo = templateRepo || template;
  const steps = [];
  const fail = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, extra: { steps, ...extra } });

  if (!SITE_RE.test(site || '') || site.length > 50) throw fail('invalid_site_name');
  if (outsidePrefix(site, env)) throw fail('site_name_needs_prefix');
  if (namesRegistry(site)) throw fail('site_name_reserved');
  if (!tRepo) throw fail('template_required');
  if (site === tRepo) throw fail('site_name_is_template');
  if (external) {
    // someone outside Adobe: a GitHub account is optional, and they're not in the demo's team
    if (githubUser && !GH_USER_RE.test(githubUser)) throw fail('invalid_github_user');
  } else {
    // the requester becomes admin of the new repo, so their GitHub account is required
    if (!githubUser || !GH_USER_RE.test(githubUser)) throw fail('github_user_required');
    // the SC must belong to the team (or the org, when no team is configured)
    try {
      await assertMember(githubUser, env, gh);
    } catch (e) {
      throw fail(e.message, e.status, e.extra);
    }
    steps.push('membership verified');
  }

  const existing = await gh(`/repos/${org}/${site}`);
  let repo = existing.ok ? existing.json : null;
  if (repo && !resume) throw fail('repo_exists', 409, { repoUrl: repo.html_url });
  if (repo) {
    // only resume repos this tool created (tagged customer-demo); never take over other scdemos repos
    const topics = await gh(`/repos/${org}/${site}/topics`);
    if (!(topics.json?.names || []).includes('customer-demo')) throw fail('repo_exists_not_a_demo', 409, { repoUrl: repo.html_url });
    // and only the requester's own: someone else's demo is never handed to another GitHub user
    const requester = /\(requested by ([^()\s]+)\)$/.exec(String(repo.description || '').trim())?.[1];
    if (!requester || !sameEmail(requester, email)) throw fail('repo_owned_by_someone_else', 409, { repoUrl: repo.html_url });
  }
  if (!repo) {
    const gen = await gh(`/repos/${tOwner}/${tRepo}/generate`, {
      method: 'POST',
      body: JSON.stringify({ owner: org, name: site, description: `Customer demo: ${site} (requested by ${email})`, include_all_branches: false, private: false }),
    });
    if (!gen.ok) throw fail(`repo_create_failed_${gen.status}: ${gen.json?.message || ''}`, 502);
    repo = gen.json;
    // tag it right away: a run that stops while GitHub is still generating it can resume it
    await gh(`/repos/${org}/${site}/topics`, { method: 'PUT', body: JSON.stringify({ names: ['customer-demo'] }) });
    steps.push('repository created from template');
  } else {
    steps.push('repository exists (resumed)');
  }

  // template generation is async: wait for the default branch
  let ready = false;
  for (let i = 0; i < 20 && !ready; i += 1) {
    ready = (await gh(`/repos/${org}/${site}/git/ref/heads/main`)).ok;
    if (!ready) await wait(1500);
  }
  if (!ready) throw fail('repo_not_ready', 504);
  steps.push('main branch ready');

  // add the repo to the existing AEM Code Sync installation (needs an org-owner user token)
  let installationId = env.CODE_SYNC_INSTALLATION_ID ? Number(env.CODE_SYNC_INSTALLATION_ID) : null;
  if (!installationId) {
    for (let page = 1; page <= 5 && !installationId; page += 1) {
      const list = await gh(`/user/installations?per_page=100&page=${page}`);
      const items = list.json?.installations || [];
      const hit = items.find((x) => x.app_slug === (env.CODE_SYNC_APP_SLUG || 'aem-code-sync') && String(x.account?.login).toLowerCase() === org);
      if (hit) installationId = hit.id;
      if (items.length < 100) break;
    }
  }
  const codeSync = { added: false, installationId };
  if (!installationId) {
    codeSync.reason = 'code_sync_installation_not_found';
  } else {
    const add = await gh(`/user/installations/${installationId}/repositories/${repo.id}`, { method: 'PUT' });
    codeSync.added = add.status === 204 || add.ok;
    if (!codeSync.added) codeSync.reason = `code_sync_add_failed_${add.status}`;
  }
  steps.push(codeSync.added ? 'added to AEM Code Sync' : `AEM Code Sync not added (${codeSync.reason})`);

  // access for the SC: team push and/or the user as maintainer
  if (env.GITHUB_TEAM) {
    const t = await gh(`/orgs/${org}/teams/${env.GITHUB_TEAM}/repos/${org}/${site}`, { method: 'PUT', body: JSON.stringify({ permission: 'push' }) });
    steps.push(t.ok || t.status === 204 ? `team ${env.GITHUB_TEAM}: push` : `team access failed (${t.status})`);
  }
  if (githubUser) {
    // someone outside Adobe maintains their repo (code, branches, issues) but can't change its settings or
    // secrets, delete it or let others in; GitHub sends them an invite
    const permission = external ? 'maintain' : 'admin';
    const c = await gh(`/repos/${org}/${site}/collaborators/${githubUser}`, { method: 'PUT', body: JSON.stringify({ permission }) });
    steps.push(c.ok || c.status === 204 ? `${githubUser}: ${permission}${c.status === 201 ? ' (invited)' : ''}` : `${permission} grant failed (${c.status})`);
  }
  return {
    repoUrl: repo.html_url || `https://github.com/${org}/${site}`,
    repoId: repo.id || null,
    owner: org,
    repo: site,
    codeSync,
    codeSyncInstallUrl: `https://github.com/apps/${env.CODE_SYNC_APP_SLUG || 'aem-code-sync'}/installations/new`,
    steps,
  };
}

/* ---------- permissions: the requester can edit their own demo's content and config ---------- */

const sameEmail = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Rows for the requester: the site's config and everything in its folder. */
export function permissionRows(site, email) {
  return [
    { path: `/${site}/CONFIG`, groups: email, actions: 'write', comments: `CloneIt: ${email} owns this demo` },
    { path: `/${site}/**`, groups: email, actions: 'write', comments: `CloneIt: ${email} owns this demo` },
  ];
}

// the shared rows that let the people who cloned a template browse it in DA (read only)
export const BROWSE_COMMENT = 'CloneIt: people who cloned this template can browse it (read only)';
// the same rows, made before Adobe people joined them too
const BROWSE_COMMENTS = [BROWSE_COMMENT, 'CloneIt: people outside Adobe who cloned this template can browse it (read only)'];
const isBrowseRow = (x) => x.actions === 'read' && BROWSE_COMMENTS.includes(x.comments);

/**
 * Appends the rows missing from the org config's permissions sheet, and adds `join.email` to the existing rows
 * whose path is in `join.paths`, as one more comma-separated entry: by default `write` rows (Adobe people join
 * the template's /demo/+** row), or with `join.actions` 'read' the read rows marked BROWSE_COMMENT, made when
 * missing (people outside Adobe browse the template). Returns { config, added, joined } (config null when
 * nothing changes).
 */
export function addPermissionRows(orgConfig, rows, join = { email: '', paths: [] }) {
  const sheet = orgConfig?.permissions;
  if (!Array.isArray(sheet?.data)) throw Object.assign(new Error('org_config_has_no_permissions_sheet'), { status: 502 });
  const listed = (x, email) => String(x.groups || '').split(',').some((g) => sameEmail(g, email));
  const has = (r) => sheet.data.some((x) => x.path === r.path && x.actions === r.actions && listed(x, r.groups));
  const added = rows.filter((r) => !has(r));
  const joined = [];
  const browse = join.actions === 'read';
  const joins = (x) => join.paths.includes(x.path)
    && (browse ? isBrowseRow(x) : x.actions === 'write');
  const data = sheet.data.map((x) => {
    if (!join.email || !joins(x) || listed(x, join.email)) return x;
    joined.push(x.path);
    const groups = String(x.groups || '').trim().replace(/,$/, '');
    return { ...x, groups: groups ? `${groups}, ${join.email}` : join.email };
  });
  // the first person outside Adobe to clone a template makes its browse rows
  if (browse && join.email) {
    join.paths.filter((path) => !sheet.data.some((x) => x.path === path && joins(x))).forEach((path) => {
      joined.push(path);
      data.push({
        path, groups: join.email, actions: 'read', comments: BROWSE_COMMENT,
      });
    });
  }
  if (!added.length && !joined.length) return { config: null, added, joined };
  data.push(...added);
  return {
    config: { ...orgConfig, permissions: { ...sheet, data, total: data.length, limit: data.length } },
    added,
    joined,
  };
}

/**
 * Proves the caller owns the demo with evidence only this worker writes: /standalone creates
 * scdemos/<site> tagged customer-demo, with "(requested by <email>)" from the verified IMS token in its
 * description. (The AEM site config isn't proof of ownership.)
 * The template repo is never granted.
 */
export async function assertOwnsDemo(site, email, env, gh, templates) {
  const org = env.ORG || DEFAULT_ORG;
  const fail = (msg, status = 403) => Object.assign(new Error(msg), { status });
  if (!SITE_RE.test(site || '') || site.length > 50) throw fail('invalid_site_name', 400);
  if (outsidePrefix(site, env)) throw fail('site_name_needs_prefix', 400);
  if (namesRegistry(site)) throw fail('site_name_reserved', 400);
  if ([].concat(templates).includes(site)) throw fail('site_name_is_template', 400);
  const repo = await gh(`/repos/${org}/${site}`);
  if (repo.status === 404) throw fail('site_not_found', 404);
  if (!repo.ok) throw fail(`repo_read_failed_${repo.status}`, 502);
  const topics = await gh(`/repos/${org}/${site}/topics`);
  if (!(topics.json?.names || []).includes('customer-demo')) throw fail('not_a_cloneit_demo');
  const requester = /\(requested by ([^()\s]+)\)$/.exec(String(repo.json?.description || '').trim())?.[1];
  if (!requester || !sameEmail(requester, email)) throw fail('not_demo_requester');
}

// a Helix 6 template's role that matches a DA template's shared read rows: read its content and config, nothing more
const BROWSE_ROLE = 'view';

/** Whether a role's entries take `email` in, the way Helix 6 matches them: the address, *@<its domain> or *. */
function roleTakesIn(members, email) {
  const domain = String(email).split('@')[1];
  return (members || []).some((m) => m === '*' || sameEmail(m, email) || (domain && sameEmail(m, `*@${domain}`)));
}

/**
 * Changes a Helix 6 template's view role with `change(members)` (null: nothing to change), and re-reads to check it
 * stuck. Returns whether it changed anything.
 */
async function updateTemplateView(template, change, env, adminFetch, wait) {
  const path = `/config/${env.ORG || DEFAULT_ORG}/sites/${template}/access/admin/role.json`;
  let changed = false;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await adminFetch('helix', path);
    if (!res.ok) throw Object.assign(new Error(`template_roles_read_failed_${res.status}`), { status: 502 });
    const role = await res.json();
    const members = change(role[BROWSE_ROLE] || []);
    if (!members) return changed;
    if (attempt === 3) break;
    changed = true;
    role[BROWSE_ROLE] = members;
    const post = await adminFetch('helix', path, { method: 'POST', body: JSON.stringify(role), headers: { 'Content-Type': 'application/json' } });
    if (!post.ok) throw Object.assign(new Error(`template_roles_write_failed_${post.status}`), { status: 502 });
    await wait(500);
  }
  throw Object.assign(new Error('template_roles_write_not_confirmed'), { status: 502 });
}

/**
 * Helix 6: the site config's roles decide who reads the template, not DA's permissions sheet. Adds `email` to the
 * template's view role unless an entry takes them in already (demo-hlx6 has *@adobe.com). Returns the roles it
 * joined: ['view'] or [].
 */
async function joinTemplateView(template, email, env, adminFetch, wait) {
  const joined = await updateTemplateView(template, (members) => (roleTakesIn(members, email) ? null : [...members, email]), env, adminFetch, wait);
  return joined ? [BROWSE_ROLE] : [];
}

/**
 * Reads the org config, appends the requester's rows, writes it back and checks they stuck (retries lost updates).
 * A clone on Helix 6 (platform hlx6) joins the template's view role instead: the requester is admin of the new site
 * already (its config).
 */
export async function grantDemoPermissions({
  site, email, template, platform,
}, env, { adminFetch, gh }, wait = sleep) {
  const org = env.ORG || DEFAULT_ORG;
  if (!template) throw Object.assign(new Error('template_required'), { status: 400 });
  await assertOwnsDemo(site, email, env, gh, template);
  if (platform === 'hlx6') return { site, email, joined: await joinTemplateView(template, email, env, adminFetch, wait) };
  const rows = permissionRows(site, email);
  // Nobody gets write on the template by cloning it, Adobe or not (write there is for its admins' groups):
  // the requester joins its shared read rows, to see how it's built (their demo has a copy of its config already)
  const join = { email, paths: [`/${template}/CONFIG`, `/${template}/+**`], actions: 'read' };
  const { added, joined } = await writePermissionRows(adminFetch, org, rows, join, wait);
  return {
    site, email, rows: rows.map((r) => r.path), added, joined,
  };
}

/**
 * Appends `rows` and joins `join` (addPermissionRows) in the org config's permissions sheet: reads, writes and
 * re-reads until a read shows them there (if two writes overlap, the last one wins), up to 3 writes. Returns
 * the paths it { added, joined }.
 */
async function writePermissionRows(adminFetch, org, rows, join, wait) {
  let joinedPaths = [];
  const path = `/config/${org}/`;
  let addedRows = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await adminFetch('da', path);
    if (!res.ok) throw Object.assign(new Error(`org_config_read_failed_${res.status}`), { status: 502 });
    const { config, added, joined } = addPermissionRows(await res.json(), rows, join);
    if (!config) return { added: addedRows.map((r) => r.path), joined: joinedPaths };
    if (!joinedPaths.length) joinedPaths = joined;
    if (attempt === 3) break;
    if (!addedRows.length) addedRows = added;
    const form = new FormData();
    form.append('config', JSON.stringify(config));
    const put = await adminFetch('da', path, { method: 'POST', body: form });
    if (!put.ok) throw Object.assign(new Error(`org_config_write_failed_${put.status}`), { status: 502 });
    await wait(500);
  }
  throw Object.assign(new Error('org_config_write_not_confirmed'), { status: 502 });
}

/** A template's site config (null: it has none), read again once when it fails. */
function templateConfig(template, org, adminFetch) {
  const read = () => platformFor({ org, adminFetch }).siteConfig(template);
  return read().catch(read).catch(() => {
    throw Object.assign(new Error('template_config_read_failed'), { status: 502 });
  });
}

/**
 * Lets someone outside Adobe read the live templates, their content and config (`templates`: their sites), so they
 * can look around before they clone: through the shared browse rows, and for a Helix 6 template its view role too
 * (EW reads a Helix 6 site's comments and library sources through DA, which checks the rows first). Returns what
 * it joined: the paths, and `<template>: view` for each Helix 6 template.
 */
export async function grantBrowse({ email, templates }, env, adminFetch, wait = sleep) {
  if (!email || !templates.length) return { email, joined: [] };
  const org = env.ORG || DEFAULT_ORG;
  const configs = await Promise.all(templates.map((t) => templateConfig(t, org, adminFetch)));
  const hlx6Templates = templates.filter((t, i) => platformOf(configs[i]) === 'hlx6');
  const paths = templates.flatMap((t) => [`/${t}/CONFIG`, `/${t}/+**`]);
  const { joined } = await writePermissionRows(adminFetch, org, [], { email, paths, actions: 'read' }, wait);
  const views = await Promise.all(hlx6Templates.map((t) => joinTemplateView(t, email, env, adminFetch, wait)));
  hlx6Templates.forEach((t, i) => { if (views[i].length) joined.push(`${t}: ${BROWSE_ROLE}`); });
  return { email, joined };
}

const groupsOf = (row) => String(row.groups || '').split(',').map((g) => g.trim().toLowerCase()).filter(Boolean);
// one person outside Adobe: never a wildcard, an org or team, or a technical account
const isOutsider = (g, env) => /^[^@\s*/]+@[^@\s*/]+\.[^@\s*/]+$/.test(g) && !g.endsWith('.adobe.com') && !isInternal(g, env);

/**
 * Who left the partners sheet and still has the read on a template they got here (grantBrowse, or a clone):
 * [{ email, access, missing }], access as grantBrowse's `joined`, missing the templates of those rows without a site
 * config, whose view role can't be read. Only access recorded as CloneIt's counts: the shared browse
 * rows, and a Helix 6 template's view entry when those rows or the demo registry say the person got it here. The
 * role itself doesn't say who added an entry, so any other one is someone's own and isn't listed; neither is one of
 * someone the permissions sheet also lets read the site another way (a share).
 */
async function findLeft(env, adminFetch) {
  // only then does the sheet decide who may come in
  if (publicMode(env) !== 'partners') throw Object.assign(new Error('partners_sheet_not_used'), { status: 409 });
  const org = env.ORG || DEFAULT_ORG;
  const partners = await currentPartners(env, adminFetch);
  const registry = await readRegistry(platformFor({ org, adminFetch }));
  const res = await adminFetch('da', `/config/${org}/`);
  if (!res.ok) throw Object.assign(new Error(`org_config_read_failed_${res.status}`), { status: 502 });
  const rows = (await res.json()).permissions?.data;
  if (!Array.isArray(rows)) throw Object.assign(new Error('org_config_has_no_permissions_sheet'), { status: 502 });

  const left = new Map(); // email → { access, templates: the ones they may be in the view role of }
  const person = (email) => {
    if (!left.has(email)) left.set(email, { access: [], missing: [], templates: new Set() });
    return left.get(email);
  };
  const isGone = (email) => isOutsider(email, env) && !isPartner(email, partners);
  rows.filter(isBrowseRow).forEach((row) => groupsOf(row).filter(isGone).forEach((email) => {
    person(email).access.push(row.path);
    person(email).templates.add(row.path.split('/')[1]);
  }));
  registry.data.forEach((row) => {
    const email = String(row?.requester || '').trim().toLowerCase();
    if (isGone(email) && SITE_RE.test(row.template || '')) person(email).templates.add(row.template);
  });

  const templates = [...new Set([...left.values()].flatMap((p) => [...p.templates]))];
  const configs = await Promise.all(templates.map((t) => templateConfig(t, org, adminFetch)));
  // the rows that let someone read a template: its own, or the whole org's
  const reads = (x, t) => String(x.path).startsWith(`/${t}/`) || /^\/\+?\*\*$/.test(String(x.path).replace(/ /g, ''));
  left.forEach(({ access, missing, templates: theirs }, email) => templates.forEach((t, i) => {
    if (!theirs.has(t)) return;
    if (!configs[i] && access.some((path) => path.startsWith(`/${t}/`))) missing.push(t);
    if (platformOf(configs[i]) !== 'hlx6') return;
    const inView = (configs[i].access?.admin?.role?.[BROWSE_ROLE] || []).some((m) => sameEmail(m, email));
    const otherwise = rows.some((x) => !isBrowseRow(x) && reads(x, t) && groupsOf(x).includes(email));
    if (inView && !otherwise) access.push(`${t}: ${BROWSE_ROLE}`);
  }));
  return [...left].filter(([, { access }]) => access.length)
    .map(([email, { access, missing }]) => ({ email, access, missing })).sort((a, b) => a.email.localeCompare(b.email));
}

/** GET /admin/partners: who left the partners sheet and still has template access from here (findLeft). */
export async function leftPartners(env, adminFetch) {
  return (await findLeft(env, adminFetch)).map(({ email, access }) => ({ email, access }));
}

/** The org config without `email` in the shared browse rows, a row left without anyone dropped; config null when unchanged. */
function withoutBrowser(orgConfig, email) {
  const sheet = orgConfig?.permissions;
  if (!Array.isArray(sheet?.data)) throw Object.assign(new Error('org_config_has_no_permissions_sheet'), { status: 502 });
  const listed = (x) => isBrowseRow(x) && groupsOf(x).includes(email);
  if (!sheet.data.some(listed)) return { config: null };
  const data = sheet.data.flatMap((x) => {
    if (!listed(x)) return [x];
    const groups = x.groups.split(',').filter((g) => !sameEmail(g, email)).join(',').trim();
    return groups ? [{ ...x, groups }] : [];
  });
  return { config: { ...orgConfig, permissions: { ...sheet, data, total: data.length, limit: data.length } } };
}

/**
 * Takes back the template access of one person who left the partners sheet (findLeft); a partner's is refused.
 * The view roles go first: the browse rows are the record that the access came from here, so while anything is
 * left the person stays listed, and the same call again finishes it. Returns { email, removed }.
 */
export async function takeBackAccess({ email: asked }, env, adminFetch, wait = sleep) {
  const email = String(asked).trim().toLowerCase();
  // a branch Preview changes the same rows and roles as production: only test addresses, as with sites
  if (outsidePrefix(email, env)) throw Object.assign(new Error('email_needs_prefix'), { status: 403 });
  const person = (await findLeft(env, adminFetch)).find((p) => p.email === email);
  if (!person) {
    if (isPartner(email, await currentPartners(env, adminFetch))) throw Object.assign(new Error('still_a_partner'), { status: 409 });
    return { email, removed: [] };
  }
  const { access: removed, missing } = person;
  // without the rows, a view entry left there would go unnoticed
  if (missing.length) throw Object.assign(new Error(`template_config_missing: ${missing.join(', ')}`), { status: 502 });
  const suffix = `: ${BROWSE_ROLE}`;
  for (const template of removed.filter((x) => x.endsWith(suffix)).map((x) => x.slice(0, -suffix.length))) {
    await updateTemplateView(template, (members) => (members.some((m) => sameEmail(m, email))
      ? members.filter((m) => !sameEmail(m, email)) : null), env, adminFetch, wait);
  }
  if (removed.some((x) => !x.endsWith(suffix))) {
    await updateOrgConfig(adminFetch, env.ORG || DEFAULT_ORG, (config) => withoutBrowser(config, email), wait);
  }
  return { email, removed };
}

/**
 * Technical-account fetch against the Admin API (helix), the Helix 6 API (api) or DA (da), with the token as
 * Authorization only: the admin services pass x-content-source-authorization on to every content source and
 * image host they fetch from, Adobe or not, and send an Authorization token only to Adobe ones.
 */
export function techFetch(env) {
  return async (kind, path, init = {}) => {
    const headers = { Authorization: `Bearer ${await generateToken(env)}` };
    const origin = { helix: HELIX_ORIGIN, api: API_ORIGIN }[kind] || DA_ORIGIN;
    return fetch(`${origin}${path}`, { ...init, headers: { ...(init.headers || {}), ...headers } });
  };
}

/* ---------- clones: the whole clone in the worker, for CloneIt and any other app ---------- */

// phases a clone reaches only after it began copying content into the site's folder
const COPIED_PHASES = new Set(['copy', 'config', 'codesync', 'publish', 'permissions', 'registry']);

/**
 * The templates this caller may use. Test ones only for demo admins, and only when `withTest` (DA is asked
 * only then, and only when there are any); public ones only for people outside Adobe.
 */
async function templatesFor(request, env, user, templates, withTest = true) {
  const external = user.audience === 'external';
  const admin = !external && withTest && templates.some((t) => t.status === 'test')
    && await isDemoAdmin(request.headers.get('Authorization').slice(7).trim(), env);
  const visible = visibleTemplates(templates, admin, external);
  if (!visible.length) throw Object.assign(new Error('templates_not_configured'), { status: 503 });
  return visible;
}

/**
 * The platform a template's demos are made on (platformOf its site config), and the repo they're made from when the
 * template runs another site's code (demo-hlx6 runs demo's). Read again once when it fails: the clone needs the
 * same config in its config phase anyway.
 */
async function templatePlatform(template, env) {
  const org = env.ORG || DEFAULT_ORG;
  const config = await templateConfig(template, org, techFetch(env));
  if (platformOf(config) !== 'hlx6') return { platform: 'helix5', templateRepo: '' };
  const { owner, repo } = config.code || {};
  return { platform: 'hlx6', templateRepo: owner === org && repo && repo !== template ? repo : '' };
}

/** POST /clones: checks the request, then starts the clone job; 202 with its status. */
async function startClone(request, env, user, cors) {
  if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
  if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
  const body = await request.json().catch(() => ({}));
  const site = String(body.site || '').trim().toLowerCase();
  const githubUser = String(body.githubUser || '').trim();
  const customerRaw = String(body.customerSite || '').trim();
  const customerSite = normalizeCustomerUrl(customerRaw);
  const templates = await loadTemplates(env, techFetch(env));
  const asked = body.template !== undefined && body.template !== null && body.template !== '';
  const allowed = await templatesFor(request, env, user, templates);
  let template = pickTemplate(allowed, body.template).site;
  const nameError = siteNameError(site, templates.map((t) => t.site))
    || (namesRegistry(site) ? 'site_name_reserved' : '') || (outsidePrefix(site, env) ? 'site_name_needs_prefix' : '');
  if (nameError) return workerErr(cors, nameError, 400);
  // people outside Adobe need no GitHub account: with one, they're invited to their demo's repo
  const external = user.audience === 'external';
  if (!(external && !githubUser) && !GH_USER_RE.test(githubUser)) return workerErr(cors, external ? 'invalid_github_user' : 'github_user_required', 400);
  if (customerRaw && !customerSite) return workerErr(cors, 'invalid_customer_site', 400);
  // optional, both true by default: preview: false skips preview and publish (the caller does it later with
  // result.contentPaths), publish: false previews only. Publishing needs the preview.
  if (body.preview !== undefined && typeof body.preview !== 'boolean') return workerErr(cors, 'invalid_preview', 400);
  if (body.publish !== undefined && typeof body.publish !== 'boolean') return workerErr(cors, 'invalid_publish', 400);
  const preview = body.preview !== false;
  if (!preview && body.publish === true) return workerErr(cors, 'publish_needs_preview', 400);
  const publish = preview && body.publish !== false;

  const stub = env.CLONE_JOB.getByName(site);
  const previous = await stub.status();
  const own = previous?.requester === user.email;
  // the caller's own failed clone is picked up where it stopped, so it keeps the template it was started
  // from: its repo was generated from that template's repo
  if (own && previous.action !== 'delete' && previous.status === 'failed') {
    // jobs started before templates came from the sheet were all clones of demo
    const started = previous.template || 'demo';
    if (asked && template !== started) return workerErr(cors, 'template_differs_from_failed_run', 409, { template: started });
    if (!allowed.some((t) => t.site === started)) return workerErr(cors, 'unknown_template', 400);
    template = started;
  }
  // a run again keeps the paths its first run left out (jobs from before the skip column had none)
  const retry = own && previous.action !== 'delete' && previous.status === 'failed';
  const skip = retry ? (previous.skip || []) : allowed.find((t) => t.site === template).skip;
  // only the requester sees their job (and can follow it from here)
  // only those who may see a job get it back (decided on the job returned, which may be someone else's)
  const inProgress = (job) => workerErr(cors, `${job.action === 'delete' ? 'delete' : 'clone'}_in_progress`, 409, maySee(job, user.email) ? { job } : {});
  if (previous?.status === 'running') return inProgress(previous);
  const gh = githubClient(env);
  // Adobe people create demos through the demo's GitHub team (Access); people outside Adobe aren't in it
  if (!external) await assertMember(githubUser, env, gh);
  // a run again keeps the platform and repo it was started with: its content and repo are there already
  const { platform, templateRepo } = retry ? previous : await templatePlatform(template, env);
  // decided by what exists, not by earlier runs: a deleted demo's name is free again. Someone else's repo
  // is never taken over (provisionStandalone checks its requester); content is allowed only for the
  // requester's own failed run, which is run again over it
  try {
    await checkNameFree(site, {
      platform: platformFor({ org: env.ORG || DEFAULT_ORG, adminFetch: techFetch(env), platform }),
      allowContent: own && previous.status === 'failed' && COPIED_PHASES.has(previous.phase),
    });
  } catch (e) {
    // the requester's finished demo: show it again (e.g. they closed CloneIt while it ran)
    if (own && previous.action !== 'delete' && previous.status === 'done' && e.status === 409) return jsonResponse(cors, previous);
    throw e;
  }

  const { conflict, job } = await stub.start({
    site, githubUser, customerSite, email: user.email, preview, publish, template, skip, platform, templateRepo,
    external,
  });
  if (conflict) return inProgress(job);
  console.log(JSON.stringify({ clone: site, requester: user.email, started: true }));
  return jsonResponse(cors, job, 202);
}

/** Who may see a job: whoever started it, and for a delete also the person whose demo it was. */
const maySee = (job, email) => job.requester === email || (job.action === 'delete' && job.demoRequester === email);

/** GET /clones/<site>: the latest clone or delete of that name, to those who may see it. */
async function cloneStatus(site, env, user, cors) {
  if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
  if (siteNameError(site, '')) return workerErr(cors, 'not_found', 404);
  const job = await env.CLONE_JOB.getByName(site).status();
  if (!job || !maySee(job, user.email)) return workerErr(cors, 'not_found', 404);
  return jsonResponse(cors, job);
}

/** GET /clones: the caller's own demos, from the demo registry (the worker adds a row when it creates one). */
async function myClones(env, user, cors) {
  const org = env.ORG || DEFAULT_ORG;
  const platform = platformFor({ org, adminFetch: techFetch(env) });
  const clones = [...openDemos(await readRegistry(platform))]
    .filter(([, row]) => sameEmail(String(row.requester || ''), user.email))
    .map(([site, row]) => ({
      site,
      template: row.template || 'demo',
      customerSite: row.customer || '',
      created: row.date || '',
      previewUrl: `https://main--${site}--${org}.aem.page/`,
      liveUrl: `https://main--${site}--${org}.aem.live/`,
      daUrl: platform.editorUrl(site),
      repoUrl: `https://github.com/${org}/${site}`,
    }))
    .sort((a, b) => String(b.created).localeCompare(String(a.created)));
  // how many people each is shared with, from one read of the permissions sheet; left out when DA can't say
  if (clones.length) {
    const res = await techFetch(env)('da', `/config/${org}/`).catch(() => null);
    const config = res?.ok ? await res.json().catch(() => null) : null;
    if (config?.permissions) clones.forEach((c) => { c.shared = listShares(config, c.site, user.email).length; });
  }
  return jsonResponse(cors, { clones });
}

/**
 * GET /names/<site>: whether POST /clones would take this name for the caller, read-only. The same checks a
 * clone makes before and as it starts: name rules, a running clone or delete, an AEM site or DA folder, and a
 * GitHub repo of that name that isn't the caller's own CloneIt demo. `resumes`: it picks up the caller's own
 * earlier run.
 */
async function nameStatus(site, request, env, user, cors) {
  const org = env.ORG || DEFAULT_ORG;
  const answer = (reason, extra = {}) => jsonResponse(cors, {
    site, available: !reason, ...(reason ? { reason } : {}), ...extra,
  });
  const templates = await loadTemplates(env, techFetch(env));
  const nameError = siteNameError(site, templates.map((t) => t.site))
    || (namesRegistry(site) ? 'site_name_reserved' : '') || (outsidePrefix(site, env) ? 'site_name_needs_prefix' : '');
  if (nameError) return answer(nameError);
  // as a create: no template the caller may use is an error (503 templates_not_configured), not a free name
  const allowed = await templatesFor(request, env, user, templates);
  const previous = await env.CLONE_JOB.getByName(site).status();
  if (previous?.status === 'running') return answer(`${previous.action === 'delete' ? 'delete' : 'clone'}_in_progress`);
  const own = previous?.requester === user.email && previous.action !== 'delete';
  const ownFailed = own && previous.status === 'failed';
  // a run again keeps its template: it must still be one the caller may use
  if (ownFailed && !allowed.some((t) => t.site === (previous.template || 'demo'))) {
    return answer('unknown_template');
  }
  try {
    await checkNameFree(site, {
      // the caller's own failed run is checked on the platform it was started on
      platform: platformFor({ org, adminFetch: techFetch(env), platform: ownFailed ? previous.platform : undefined }),
      allowContent: ownFailed && COPIED_PHASES.has(previous.phase),
    });
  } catch (e) {
    // the caller's finished demo: a create gives it back rather than making another
    if (e.status === 409 && own && previous.status === 'done') return answer('already_yours');
    if (e.status === 409) return answer(e.message);
    throw e;
  }
  const gh = githubClient(env);
  const repo = await gh(`/repos/${org}/${site}`);
  if (!repo.ok && repo.status !== 404) throw Object.assign(new Error(`repo_read_failed_${repo.status}`), { status: 502 });
  if (repo.ok) {
    // as when the clone starts: only the caller's own CloneIt demo repo is picked up, never anyone else's
    const topics = await gh(`/repos/${org}/${site}/topics`);
    if (!topics.ok) throw Object.assign(new Error(`repo_topics_read_failed_${topics.status}`), { status: 502 });
    if (!(topics.json?.names || []).includes('customer-demo')) return answer('repo_exists_not_a_demo');
    const requester = /\(requested by ([^()\s]+)\)$/.exec(String(repo.json?.description || '').trim())?.[1];
    if (!requester || !sameEmail(requester, user.email)) return answer('repo_owned_by_someone_else');
  }
  return answer('', ownFailed || repo.ok ? { resumes: true } : {});
}

/** DELETE /clones/<site>: the demo's requester or a demo admin deletes a CloneIt demo; 202 with its status. */
async function startDelete(site, request, env, user, cors) {
  if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
  if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
  const gh = githubClient(env);
  // a demo whose repo is gone (deleted by hand) is deleted too: what's left of it
  const { repoId, repoGone } = await assertClone(site, 'scan', env, { gh, adminFetch: techFetch(env) });
  const stub = env.CLONE_JOB.getByName(site);
  // the recorded owner counts only for the very repo they created (not a later demo of the same name)
  const owner = await stub.owner();
  const demoRequester = owner && repoId && owner.repoId === repoId ? owner.email : '';
  await assertMayDelete(demoRequester, user.email, request.headers.get('Authorization').slice(7).trim(), env);
  const { conflict, job } = await stub.startDelete({
    site, email: user.email, demoRequester, repoId, repoGone: !!repoGone,
  });
  if (conflict) {
    return workerErr(cors, `${job.action === 'delete' ? 'delete' : 'clone'}_in_progress`, 409, maySee(job, user.email) ? { job } : {});
  }
  console.log(JSON.stringify({ delete: site, by: user.email, demoRequester, started: true }));
  return jsonResponse(cors, job, 202);
}

/* ---------- browsing the templates ---------- */

/**
 * POST /browse: someone outside Adobe gets read on the live templates (grantBrowse) when they sign in, so they
 * can see how a demo is built before cloning one. Adobe people get their access from the Access app: nothing.
 */
async function browse(env, user, cors) {
  if (user.audience !== 'external') return jsonResponse(cors, { audience: user.audience, templates: [], joined: [] });
  // the copy of the partners sheet that let them in can be a minute old: someone who just left must not get back
  // the access a demo admin is taking away
  if (needsPartners(user.email, env) && !isPartner(user.email, await loadPartners(env, techFetch(env), { fresh: true }))) {
    return workerErr(cors, 'user_not_allowed', 403);
  }
  const templates = visibleTemplates(await loadTemplates(env, techFetch(env)), false, true).map((t) => t.site);
  const args = { email: user.email, templates };
  const result = env.ORG_CONFIG
    ? fromResult(await env.ORG_CONFIG.getByName(env.ORG || DEFAULT_ORG).browse(args))
    : await grantBrowse(args, env, techFetch(env));
  return jsonResponse(cors, { audience: user.audience, templates, joined: result.joined });
}

/** DELETE /admin/partners/<email>: a demo admin takes back the template access of someone who left the partners sheet. */
async function removePartner(email, env, user, cors) {
  const args = { email: email.trim().toLowerCase() };
  const result = env.ORG_CONFIG
    ? fromResult(await env.ORG_CONFIG.getByName(env.ORG || DEFAULT_ORG).takeBack(args))
    : await takeBackAccess(args, env, techFetch(env));
  console.log(JSON.stringify({ takeBack: result.email, by: user.email, removed: result.removed }));
  return jsonResponse(cors, result);
}

/* ---------- sharing a demo (share.js) ---------- */

/**
 * The demo's requester, from records only this worker writes: the clone's owner record when it is for the
 * demo's current repo, else the demo registry. Throws when the site isn't a CloneIt demo with its repo.
 */
async function demoRequester(site, env) {
  const gh = githubClient(env);
  const adminFetch = techFetch(env);
  const { repoId, repoGone } = await assertClone(site, 'scan', env, { gh, adminFetch });
  if (repoGone) throw Object.assign(new Error('repo_gone'), { status: 409 });
  const owner = await env.CLONE_JOB.getByName(site).owner();
  if (owner?.email && owner.repoId === repoId) return owner.email;
  const org = env.ORG || DEFAULT_ORG;
  const row = openDemos(await readRegistry(platformFor({ org, adminFetch }))).get(site);
  return String(row?.requester || '');
}

/** GET, PUT /clones/<site>/share and DELETE /clones/<site>/share/<email>: the demo's requester or a demo admin. */
async function share(site, email, request, env, user, cors) {
  if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
  if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
  if (siteNameError(site, '')) return workerErr(cors, 'not_found', 404);
  const requester = await demoRequester(site, env);
  // only CloneIt demos (they have a requester), shared by their requester or a demo admin (Demo Admin's CloneIt demos)
  if (!requester) return workerErr(cors, 'not_demo_requester', 403);
  if (!sameEmail(requester, user.email)) {
    const admin = user.audience === 'internal' && await isDemoAdmin(request.headers.get('Authorization').slice(7).trim(), env);
    if (!admin) return workerErr(cors, 'not_demo_requester', 403);
  }
  const org = env.ORG || DEFAULT_ORG;
  if (request.method === 'GET') {
    const res = await techFetch(env)('da', `/config/${org}/`);
    if (!res.ok) return workerErr(cors, `org_config_read_failed_${res.status}`, 502);
    return jsonResponse(cors, { site, requester, shares: listShares(await res.json(), site, requester) });
  }
  const parsed = request.method === 'PUT' ? await request.json().catch(() => null) : null;
  const body = parsed && typeof parsed === 'object' ? parsed : {};
  const wanted = shareRequest(request.method === 'PUT'
    ? { email: body.email, role: body.role ?? '', githubUser: body.githubUser }
    : { email }, { requester });
  await assertNoJobRunning(env, site);
  const args = { site, requester, ...wanted };
  const result = env.ORG_CONFIG
    ? fromResult(await env.ORG_CONFIG.getByName(org).share(args))
    : await applyShare(args, {
      org, adminFetch: techFetch(env), gh: githubClient(env), platform: platformFor({ org, adminFetch: techFetch(env) }),
    }, sleep);
  console.log(JSON.stringify({ share: site, by: user.email, email: result.email, role: result.role }));
  return jsonResponse(cors, result);
}

/* ---------- router ---------- */

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(request, env);
    const url = new URL(request.url);
    const pathname = stripPathPrefix(url.pathname.replace(/\/$/, '') || '/', env);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method === 'GET' && pathname.startsWith('/products/')) return productIndex(pathname, env);
    const cloneMatch = /^\/clones\/([^/]+)$/.exec(pathname);
    const isStatus = request.method === 'GET' && !!cloneMatch;
    const isDelete = request.method === 'DELETE' && !!cloneMatch;
    const isTemplates = request.method === 'GET' && pathname === '/templates';
    const isMine = request.method === 'GET' && pathname === '/clones';
    const nameMatch = request.method === 'GET' ? /^\/names\/([^/]+)$/.exec(pathname) : null;
    const shareMatch = ['GET', 'PUT'].includes(request.method) ? /^\/clones\/([^/]+)\/share$/.exec(pathname)
      : request.method === 'DELETE' && /^\/clones\/([^/]+)\/share\/([^/]+)$/.exec(pathname);
    const isPartners = request.method === 'GET' && pathname === '/admin/partners';
    const partnerMatch = request.method === 'DELETE' ? /^\/admin\/partners\/([^/]+)$/.exec(pathname) : null;
    if (request.method !== 'POST' && !isStatus && !isDelete && !isTemplates && !isMine && !nameMatch && !shareMatch && !isPartners && !partnerMatch) return new Response('Method not allowed', { status: 405, headers: cors });
    if (!isOriginAllowed(request, env)) return workerErr(cors, 'origin_not_allowed', 403);
    if (!env.ADOBE_CLIENT_ID || !env.ADOBE_CLIENT_SECRET) return workerErr(cors, 'Worker not configured', 500);

    let user;
    try {
      user = await verifyUser(request, env);
    } catch (err) {
      return workerErr(cors, err.message, err.status || 401);
    }

    try {
      if (pathname === '/whoami') {
        return jsonResponse(cors, {
          email: user.email, audience: user.audience, standalone: !!env.GITHUB_PROVISION_TOKEN, team: env.GITHUB_TEAM || null,
        });
      }
      if (pathname === '/browse') return await browse(env, user, cors);
      if (isTemplates) {
        // test templates are listed only on request (?include=test), and then only for demo admins
        const withTest = url.searchParams.get('include') === 'test';
        return jsonResponse(cors, { templates: await templatesFor(request, env, user, await loadTemplates(env, techFetch(env)), withTest) });
      }
      if (isMine) return await myClones(env, user, cors);
      if (nameMatch) {
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
        // the name as a create takes it: trimmed and lower case
        return await nameStatus(decodeURIComponent(nameMatch[1]).trim().toLowerCase(), request, env, user, cors);
      }
      if (shareMatch) {
        return await share(decodeURIComponent(shareMatch[1]).toLowerCase(), shareMatch[2] ? decodeURIComponent(shareMatch[2]) : '', request, env, user, cors);
      }
      if (isStatus) return await cloneStatus(decodeURIComponent(cloneMatch[1]).toLowerCase(), env, user, cors);
      if (isDelete) return await startDelete(decodeURIComponent(cloneMatch[1]).toLowerCase(), request, env, user, cors);
      if (pathname === '/clones') return await startClone(request, env, user, cors);
      // the one-step routes from before POST /clones: Adobe people only
      if ((pathname === '/standalone' || pathname === '/permissions') && user.audience !== 'internal') return workerErr(cors, 'internal_only', 403);
      if (pathname === '/standalone') {
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        const body = await request.json().catch(() => ({}));
        // these one-step routes work on the default template (POST /clones takes any), and never on a template
        const templates = await loadTemplates(env, techFetch(env));
        const template = pickTemplate(await templatesFor(request, env, user, templates));
        if (templates.some((t) => t.site === String(body.site || '').toLowerCase())) return workerErr(cors, 'site_name_is_template', 400);
        const result = await provisionStandalone({
          site: String(body.site || '').toLowerCase(),
          githubUser: body.githubUser ? String(body.githubUser).trim() : '',
          email: user.email,
          resume: body.resume === true,
          template: template.site,
        }, env, githubClient(env));
        return jsonResponse(cors, result);
      }
      if (pathname === '/permissions') {
        const body = await request.json().catch(() => ({}));
        // the email always comes from the verified IMS token, never from the request
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        const templates = await loadTemplates(env, techFetch(env));
        const template = pickTemplate(await templatesFor(request, env, user, templates));
        if (templates.some((t) => t.site === String(body.site || '').toLowerCase())) return workerErr(cors, 'site_name_is_template', 400);
        const args = { site: String(body.site || '').toLowerCase(), email: user.email, template: template.site };
        // through the org's queue (OrgConfig) when deployed, like the clone job
        const result = env.ORG_CONFIG
          ? fromResult(await env.ORG_CONFIG.getByName(env.ORG || DEFAULT_ORG).grant(args))
          : await grantDemoPermissions(args, env, { adminFetch: techFetch(env), gh: githubClient(env) });
        return jsonResponse(cors, result);
      }
      if (pathname.startsWith('/admin/')) {
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        await assertDemoAdmin(request.headers.get('Authorization').slice(7).trim(), env);
        if (pathname === '/admin/clones') return jsonResponse(cors, { clones: await listClones(env, githubClient(env), techFetch(env)) });
        if (isPartners) return jsonResponse(cors, { left: await leftPartners(env, techFetch(env)) });
        if (partnerMatch) return await removePartner(decodeURIComponent(partnerMatch[1]), env, user, cors);
        return workerErr(cors, 'not_found', 404);
      }
      if (pathname === '/') {
        await generateToken(env); // proves the technical account works; the token never leaves the worker
        return jsonResponse(cors, { ok: true, email: user.email });
      }
      return workerErr(cors, 'not_found', 404);
    } catch (err) {
      return workerErr(cors, err.message || String(err), err.status || 502, err.extra || {});
    }
  },
};
