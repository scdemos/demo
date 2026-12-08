// CloneIt / Demo Creator worker.
//   POST /whoami        → verified caller { email, standalone }
//   POST /clones        → start a clone { site, githubUser, customerSite, publish } (runs in CloneJob, clone.js); 202 + status
//   GET  /clones/<site> → status of the caller's clone or delete: phase, percent, recent lines, then result or error
//   DELETE /clones/<site> → the demo's requester or a demo admin deletes a CloneIt demo (CloneJob, admin.js); 202 + status
//   POST /cloneprocess  → allow-listed Admin API (admin.hlx.page) / DA (admin.da.live) proxy, technical account
//   POST /standalone    → create scdemos/<site> from the template repo, add it to AEM Code Sync, make the requester admin
//   POST /permissions   → give the requester write on /<site>/CONFIG and /<site>/** in the org's DA permissions sheet
//   POST /admin/clones  → demo admins: the CloneIt demos (see admin.js)
//   GET  /products/<org>/<site>/…/index.json → public: a site's Edge Commerce product index, with CORS
//   POST /              → readiness ping (never returns a token)
// Every route but /products requires the caller's own Adobe IMS access token (Authorization: Bearer …, as
// provided by the DA SDK), validated against IMS and restricted to ALLOWED_EMAIL_DOMAINS. CORS origin checks
// are a browser convenience only; they are not authentication. Callers with a token and no Origin (servers)
// are let through. The technical account's token never leaves the worker.

import {
  assertDemoAdmin, listClones, assertClone, assertMayDelete, outsidePrefix,
} from './admin.js';
import { productIndex } from './commerce.js';
import { checkNameFree, normalizeCustomerUrl, siteNameError } from './clone.js';
import { platformFor } from './platform.js';

const IMS_TOKEN_URL = 'https://ims-na1.adobelogin.com/ims/token/v3';
const IMS_ORIGIN = 'https://ims-na1.adobelogin.com';
const GITHUB_API = 'https://api.github.com';
const DEFAULT_ORG = 'scdemos';
const HELIX_ORIGIN = 'https://admin.hlx.page';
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
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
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

function isSafePath(path) {
  return !!path && typeof path === 'string' && path.startsWith('/') && !path.includes('..');
}

// Allowlist — keep in sync with tools/cloneit/cloneit.js Paths.
export function isAllowedProxyPath(kind, path, org) {
  if (!isSafePath(path)) return false;
  const esc = org.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (kind === 'helix') {
    return new RegExp(`^/config/${esc}/sites/`).test(path)
      || new RegExp(`^/(code|preview|live|job|status)/${esc}/[a-z0-9-]+/`).test(path);
  }
  if (kind === 'da') {
    // site configs only: the org config (/config/<org>/) holds the permissions sheet, which only /permissions writes
    if (path.startsWith('/config/')) return new RegExp(`^/config/${esc}/[a-z0-9-]+/?$`).test(path);
    return new RegExp(`^/(list|copy|source)/${esc}/`).test(path);
  }
  return false;
}

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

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

/** Validates the caller's IMS access token; returns { email } or throws with .status. */
export async function verifyUser(request, env, fetchImpl = fetch) {
  const fail = (msg, status = 401) => Object.assign(new Error(msg), { status });
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) throw fail('sign_in_required: open this tool from da.live while signed in');
  const claims = decodeJwtPayload(token);
  const allowedClients = (env.IMS_CLIENT_IDS || 'darkalley').split(',').map((c) => c.trim());
  if (!claims?.client_id || !allowedClients.includes(claims.client_id)) throw fail('token_not_accepted');
  const key = await sha256(token);
  const hit = userCache.get(key);
  if (hit && hit.exp > Date.now()) return { email: hit.email };
  const cid = encodeURIComponent(claims.client_id);
  const headers = { Authorization: `Bearer ${token}` };
  const valid = await fetchImpl(`${IMS_ORIGIN}/ims/validate_token/v1?client_id=${cid}&type=access_token`, { headers });
  const v = await valid.json().catch(() => ({}));
  if (!valid.ok || v.valid !== true) throw fail('token_invalid');
  const prof = await fetchImpl(`${IMS_ORIGIN}/ims/profile/v1?client_id=${cid}`, { headers });
  const p = await prof.json().catch(() => ({}));
  const email = String(p.email || '').toLowerCase();
  const domains = (env.ALLOWED_EMAIL_DOMAINS || 'adobe.com').split(',').map((d) => d.trim().toLowerCase());
  if (!email || !domains.some((d) => email.endsWith(`@${d}`))) throw fail('user_not_allowed', 403);
  userCache.set(key, { email, exp: Date.now() + 5 * 60 * 1000 });
  return { email };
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

async function proxyToAdmin(request, env, cors) {
  let payload;
  try { payload = await request.json(); } catch { return workerErr(cors, 'Invalid JSON body', 400); }

  const kind = ['da', 'helix'].includes(payload.kind) ? payload.kind : '';
  const targetPath = typeof payload.path === 'string' ? payload.path : '';
  const method = (payload.method || 'GET').toUpperCase();
  const org = env.ORG || DEFAULT_ORG;
  if (!kind) return workerErr(cors, 'Invalid kind (use helix or da)', 400);
  if (!['GET', 'PUT', 'POST'].includes(method)) return workerErr(cors, 'Invalid method', 400);
  if (!isAllowedProxyPath(kind, targetPath, org)) return workerErr(cors, 'Path not allowed', 400);

  const hasBody = payload.body != null && payload.body !== '';
  const hasForm = !!(payload.form && typeof payload.form === 'object');
  const hasFile = !!(payload.file && typeof payload.file === 'object');
  if ([hasBody, hasForm, hasFile].filter(Boolean).length > 1) return workerErr(cors, 'Use only one of body, form, or file', 400);

  const bearer = `Bearer ${await generateToken(env)}`;
  const targetUrl = kind === 'helix' ? `${HELIX_ORIGIN}${targetPath}` : `${DA_ORIGIN}${targetPath}`;
  const headers = kind === 'helix' ? { Authorization: bearer, 'x-content-source-authorization': bearer } : { Authorization: bearer };

  let body;
  if (hasFile) {
    const { field, filename, base64, contentType } = payload.file;
    if (!field || !filename || typeof base64 !== 'string') return workerErr(cors, 'Invalid file payload', 400);
    body = new FormData();
    body.append(field, new Blob([base64ToUint8Array(base64)], { type: contentType || 'application/octet-stream' }), filename);
  } else if (hasForm) {
    body = new FormData();
    Object.entries(payload.form).forEach(([k, v]) => { if (typeof v === 'string') body.append(k, v); });
  } else if (hasBody) {
    if (payload.contentType) headers['Content-Type'] = payload.contentType;
    body = typeof payload.body === 'string' ? payload.body : String(payload.body);
  }

  const init = { method, headers };
  if (method !== 'GET' && body !== undefined) init.body = body;
  const upstream = await fetch(targetUrl, init);
  const out = { ...cors, 'Content-Type': upstream.headers.get('Content-Type') || 'application/octet-stream' };
  const xError = upstream.headers.get('x-error');
  if (xError) out['x-error'] = xError;
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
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

/** The template's site name (TEMPLATE_REPO's repo), e.g. demo. */
export const templateSite = (env) => (env.TEMPLATE_REPO || `${env.ORG || DEFAULT_ORG}/demo`).split('/')[1];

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

/** Creates scdemos/<site> from the template and adds it to the AEM Code Sync installation. */
export async function provisionStandalone({ site, githubUser, email, resume }, env, gh, wait = sleep) {
  const org = env.ORG || DEFAULT_ORG;
  const [tOwner, tRepo] = (env.TEMPLATE_REPO || `${org}/demo`).split('/');
  const steps = [];
  const fail = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, extra: { steps, ...extra } });

  if (!SITE_RE.test(site || '') || site.length > 50) throw fail('invalid_site_name');
  if (outsidePrefix(site, env)) throw fail('site_name_needs_prefix');
  if (site === tRepo) throw fail('site_name_is_template');
  // the requester becomes admin of the new repo, so their GitHub account is required
  if (!githubUser || !GH_USER_RE.test(githubUser)) throw fail('github_user_required');

  // the SC must belong to the team (or the org, when no team is configured)
  try {
    await assertMember(githubUser, env, gh);
  } catch (e) {
    throw fail(e.message, e.status, e.extra);
  }
  steps.push('membership verified');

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
    const c = await gh(`/repos/${org}/${site}/collaborators/${githubUser}`, { method: 'PUT', body: JSON.stringify({ permission: 'admin' }) });
    steps.push(c.ok || c.status === 204 ? `${githubUser}: admin` : `admin grant failed (${c.status})`);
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

/**
 * Appends the rows missing from the org config's permissions sheet, and adds `join.email` to the existing
 * `write` rows whose path is in `join.paths` (e.g. CONFIG and /demo/+**), as one more comma-separated entry.
 * Returns { config, added, joined } (config null when nothing changes).
 */
export function addPermissionRows(orgConfig, rows, join = { email: '', paths: [] }) {
  const sheet = orgConfig?.permissions;
  if (!Array.isArray(sheet?.data)) throw Object.assign(new Error('org_config_has_no_permissions_sheet'), { status: 502 });
  const listed = (x, email) => String(x.groups || '').split(',').some((g) => sameEmail(g, email));
  const has = (r) => sheet.data.some((x) => x.path === r.path && x.actions === r.actions && listed(x, r.groups));
  const added = rows.filter((r) => !has(r));
  const joined = [];
  const data = sheet.data.map((x) => {
    if (!join.email || x.actions !== 'write' || !join.paths.includes(x.path) || listed(x, join.email)) return x;
    joined.push(x.path);
    const groups = String(x.groups || '').trim().replace(/,$/, '');
    return { ...x, groups: groups ? `${groups}, ${join.email}` : join.email };
  });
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
 * description. (The AEM site config isn't proof: /cloneprocess lets signed-in users write it.)
 * The template repo is never granted.
 */
export async function assertOwnsDemo(site, email, env, gh) {
  const org = env.ORG || DEFAULT_ORG;
  const tRepo = (env.TEMPLATE_REPO || `${org}/demo`).split('/')[1];
  const fail = (msg, status = 403) => Object.assign(new Error(msg), { status });
  if (!SITE_RE.test(site || '') || site.length > 50) throw fail('invalid_site_name', 400);
  if (outsidePrefix(site, env)) throw fail('site_name_needs_prefix', 400);
  if (site === tRepo) throw fail('site_name_is_template', 400);
  const repo = await gh(`/repos/${org}/${site}`);
  if (repo.status === 404) throw fail('site_not_found', 404);
  if (!repo.ok) throw fail(`repo_read_failed_${repo.status}`, 502);
  const topics = await gh(`/repos/${org}/${site}/topics`);
  if (!(topics.json?.names || []).includes('customer-demo')) throw fail('not_a_cloneit_demo');
  const requester = /\(requested by ([^()\s]+)\)$/.exec(String(repo.json?.description || '').trim())?.[1];
  if (!requester || !sameEmail(requester, email)) throw fail('not_demo_requester');
}

/** Reads the org config, appends the requester's rows, writes it back and checks they stuck (retries lost updates). */
export async function grantDemoPermissions({ site, email }, env, { adminFetch, gh }, wait = sleep) {
  const org = env.ORG || DEFAULT_ORG;
  await assertOwnsDemo(site, email, env, gh);
  const rows = permissionRows(site, email);
  // also join the shared rows: org config (CONFIG) and the template's content, so the requester can
  // change any site config and the template like the rest of the team
  const tRepo = (env.TEMPLATE_REPO || `${org}/demo`).split('/')[1];
  const join = { email, paths: ['CONFIG', `/${tRepo}/+**`] };
  let joinedPaths = [];
  const path = `/config/${org}/`;
  let addedRows = [];
  // append our rows at the end and re-read to check they're there (if two writes overlap, the last one wins)
  // up to 3 writes, each checked by the next read
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await adminFetch('da', path);
    if (!res.ok) throw Object.assign(new Error(`org_config_read_failed_${res.status}`), { status: 502 });
    const { config, added, joined } = addPermissionRows(await res.json(), rows, join);
    if (!config) {
      return {
        site, email, rows: rows.map((r) => r.path), added: addedRows.map((r) => r.path), joined: joinedPaths,
      };
    }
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

/** Technical-account fetch against the Admin API or DA. */
export function techFetch(env) {
  return async (kind, path, init = {}) => {
    const bearer = `Bearer ${await generateToken(env)}`;
    const headers = kind === 'helix' ? { Authorization: bearer, 'x-content-source-authorization': bearer } : { Authorization: bearer };
    return fetch(`${kind === 'helix' ? HELIX_ORIGIN : DA_ORIGIN}${path}`, { ...init, headers: { ...(init.headers || {}), ...headers } });
  };
}

/* ---------- clones: the whole clone in the worker, for CloneIt and any other app ---------- */

// phases a clone reaches only after it began copying content into the site's folder
const COPIED_PHASES = new Set(['copy', 'config', 'codesync', 'publish', 'permissions', 'registry']);

/** POST /clones: checks the request, then starts the clone job; 202 with its status. */
async function startClone(request, env, user, cors) {
  if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
  if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
  const body = await request.json().catch(() => ({}));
  const site = String(body.site || '').trim().toLowerCase();
  const githubUser = String(body.githubUser || '').trim();
  const customerRaw = String(body.customerSite || '').trim();
  const customerSite = normalizeCustomerUrl(customerRaw);
  const nameError = siteNameError(site, templateSite(env)) || (outsidePrefix(site, env) ? 'site_name_needs_prefix' : '');
  if (nameError) return workerErr(cors, nameError, 400);
  if (!GH_USER_RE.test(githubUser)) return workerErr(cors, 'github_user_required', 400);
  if (customerRaw && !customerSite) return workerErr(cors, 'invalid_customer_site', 400);
  // optional: false skips preview and publish (faster; the caller publishes result.contentPaths itself)
  if (body.publish !== undefined && typeof body.publish !== 'boolean') return workerErr(cors, 'invalid_publish', 400);
  const publish = body.publish !== false;

  const stub = env.CLONE_JOB.getByName(site);
  const previous = await stub.status();
  const own = previous?.requester === user.email;
  // only the requester sees their job (and can follow it from here)
  // only those who may see a job get it back (decided on the job returned, which may be someone else's)
  const inProgress = (job) => workerErr(cors, `${job.action === 'delete' ? 'delete' : 'clone'}_in_progress`, 409, maySee(job, user.email) ? { job } : {});
  if (previous?.status === 'running') return inProgress(previous);
  const gh = githubClient(env);
  await assertMember(githubUser, env, gh);
  // decided by what exists, not by earlier runs: a deleted demo's name is free again. Someone else's repo
  // is never taken over (provisionStandalone checks its requester); content is allowed only for the
  // requester's own failed run, which is run again over it
  try {
    await checkNameFree(site, {
      platform: platformFor({ org: env.ORG || DEFAULT_ORG, adminFetch: techFetch(env) }),
      allowContent: own && previous.status === 'failed' && COPIED_PHASES.has(previous.phase),
    });
  } catch (e) {
    // the requester's finished demo: show it again (e.g. they closed CloneIt while it ran)
    if (own && previous.action !== 'delete' && previous.status === 'done' && e.status === 409) return jsonResponse(cors, previous);
    throw e;
  }

  const { conflict, job } = await stub.start({
    site, githubUser, customerSite, email: user.email, publish,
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

/** DELETE /clones/<site>: the demo's requester or a demo admin deletes a CloneIt demo; 202 with its status. */
async function startDelete(site, request, env, user, cors) {
  if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
  if (!env.CLONE_JOB) return workerErr(cors, 'clone_jobs_not_configured', 501);
  const gh = githubClient(env);
  const { repoId } = await assertClone(site, 'scan', env, { gh, adminFetch: techFetch(env) });
  const stub = env.CLONE_JOB.getByName(site);
  // the recorded owner counts only for the very repo they created (not a later demo of the same name)
  const owner = await stub.owner();
  const demoRequester = owner && repoId && owner.repoId === repoId ? owner.email : '';
  await assertMayDelete(demoRequester, user.email, request.headers.get('Authorization').slice(7).trim(), env);
  const { conflict, job } = await stub.startDelete({
    site, email: user.email, demoRequester, repoId,
  });
  if (conflict) {
    return workerErr(cors, `${job.action === 'delete' ? 'delete' : 'clone'}_in_progress`, 409, maySee(job, user.email) ? { job } : {});
  }
  console.log(JSON.stringify({ delete: site, by: user.email, demoRequester, started: true }));
  return jsonResponse(cors, job, 202);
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
    if (request.method !== 'POST' && !isStatus && !isDelete) return new Response('Method not allowed', { status: 405, headers: cors });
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
        return jsonResponse(cors, { email: user.email, standalone: !!env.GITHUB_PROVISION_TOKEN, team: env.GITHUB_TEAM || null });
      }
      if (isStatus) return await cloneStatus(decodeURIComponent(cloneMatch[1]).toLowerCase(), env, user, cors);
      if (isDelete) return await startDelete(decodeURIComponent(cloneMatch[1]).toLowerCase(), request, env, user, cors);
      if (pathname === '/clones') return await startClone(request, env, user, cors);
      if (pathname === '/cloneprocess') return await proxyToAdmin(request, env, cors);
      if (pathname === '/standalone') {
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        const body = await request.json().catch(() => ({}));
        const result = await provisionStandalone({
          site: String(body.site || '').toLowerCase(),
          githubUser: body.githubUser ? String(body.githubUser).trim() : '',
          email: user.email,
          resume: body.resume === true,
        }, env, githubClient(env));
        return jsonResponse(cors, result);
      }
      if (pathname === '/permissions') {
        const body = await request.json().catch(() => ({}));
        // the email always comes from the verified IMS token, never from the request
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        const result = await grantDemoPermissions(
          { site: String(body.site || '').toLowerCase(), email: user.email },
          env,
          { adminFetch: techFetch(env), gh: githubClient(env) },
        );
        return jsonResponse(cors, result);
      }
      if (pathname.startsWith('/admin/')) {
        if (!env.GITHUB_PROVISION_TOKEN) return workerErr(cors, 'standalone_not_configured', 501);
        await assertDemoAdmin(request.headers.get('Authorization').slice(7).trim(), env);
        if (pathname === '/admin/clones') return jsonResponse(cors, { clones: await listClones(env, githubClient(env)) });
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
