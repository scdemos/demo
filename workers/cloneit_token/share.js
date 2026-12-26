// Sharing a CloneIt demo: its requester lets other people work on it as an Editor or a Viewer.
//   Editor: write on /<site>/CONFIG and /<site>/** in the org's DA permissions sheet, the site's author and
//           publish roles, and push on scdemos/<site> on GitHub when they give a GitHub username
//   Viewer: read on /<site>/CONFIG and /<site>/**, and on a Helix 6 demo the site's view role (its roles decide
//           who reads it there, not the permissions sheet); nothing else
// The permissions sheet is the record of who has which role: the demo's write rows list the requester and its
// Editors (their comment names the GitHub user an Editor was given push for), its read rows its Viewers. Deleting the demo removes every /<site>/ row, the site and the repo,
// so shares go with it.

import { platformOf } from './platform.js';

const ROLES = ['editor', 'viewer'];
// one person's address: no wildcards (*@adobe.com would be everyone), no lists, no org/group form (a slash)
const EMAIL_RE = /^[^@\s,*/]+@[^@\s,*/]+\.[^@\s,*/]+$/;
// who can be added: plain addresses only, since the rows' comments (githubOf) use ; : ( as separators. Removing
// goes by EMAIL_RE, so any older address in the sheet can still be taken out
const NEW_EMAIL_RE = /^[a-z\d._%+'&-]+@[a-z\d-]+(\.[a-z\d-]+)+$/;
const GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const SITE_ROLES = ['author', 'publish'];
const VIEW_ROLE = 'view';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const sharePaths = (site) => [`/${site}/CONFIG`, `/${site}/**`];

/** The emails a row lists (its comma-separated groups). */
const rowGroups = (row) => String(row.groups || '').split(',').map((g) => g.trim()).filter(Boolean);
const isEmail = (g) => g.includes('@') && !g.includes('/');
/**
 * The demo's own rows: /<site>/CONFIG and /<site>/** rows that only list people (no org or team groups) and give
 * read or write. Rows made by hand for groups are left alone.
 */
const demoRows = (rows, site) => {
  const paths = sharePaths(site);
  return rows.filter((r) => paths.includes(r.path) && ['read', 'write'].includes(String(r.actions).trim())
    && rowGroups(r).length && rowGroups(r).every(isEmail));
};
// the GitHub user noted for an editor in a write row's comment: "ann@adobe.com (GitHub ann-gh)"
const githubOf = (rows, email) => {
  const at = (r) => String(r.comments || '').split(/[;,]/).map((x) => x.trim())
    .map((x) => /([^\s:]+@[^\s(]+)\s*\(GitHub ([A-Za-z\d-]+)\)$/.exec(x)).find((m) => m && same(m[1], email))?.[2];
  // older rows: one person's row, "CloneIt: shared by … as editor (GitHub ann-gh)"
  const legacy = (r) => rowGroups(r).length === 1 && same(rowGroups(r)[0], email)
    && /\(GitHub ([A-Za-z\d-]+)\)/.exec(String(r.comments || ''))?.[1];
  return rows.map((r) => at(r) || legacy(r)).find(Boolean) || '';
};

/**
 * Throws 409 while a clone or delete of the site runs: a share made then could be left behind by a delete that
 * already removed the demo's permissions, or be undone by a clone that's still setting them up.
 */
export async function assertNoJobRunning(env, site) {
  const job = await env.CLONE_JOB?.getByName(site).status();
  if (job?.status === 'running') throw fail(`${job.action === 'delete' ? 'delete' : 'clone'}_in_progress`, 409);
}

/**
 * Checks a share request; returns it cleaned up: { email, role, githubUser }. Any one person's email will
 * do, in or outside Adobe: a share gives them this demo only, it doesn't let them use CloneIt (audience.js).
 */
export function shareRequest({ email, role, githubUser }, { requester }) {
  const who = String(email || '').trim().toLowerCase();
  if (!(role === undefined ? EMAIL_RE : NEW_EMAIL_RE).test(who)) throw fail('invalid_email');
  if (same(who, requester)) throw fail('cannot_share_with_requester');
  if (role === undefined) return { email: who, role: null, githubUser: '' };
  if (!ROLES.includes(role)) throw fail('invalid_role');
  const gh = String(githubUser || '').trim();
  if (gh && role !== 'editor') throw fail('github_user_only_for_editors');
  if (gh && !GH_USER_RE.test(gh)) throw fail('invalid_github_user');
  return { email: who, role, githubUser: gh };
}

/**
 * Who the demo is shared with, from the org config: [{ email, role, githubUser }], the requester left out. Anyone
 * in a write row of the demo is an editor, anyone only in its read rows a viewer.
 */
export function listShares(orgConfig, site, requester) {
  const rows = demoRows(orgConfig?.permissions?.data || [], site);
  const people = new Map();
  rows.forEach((r) => rowGroups(r).forEach((g) => {
    const email = g.toLowerCase();
    if (same(email, requester)) return;
    const role = String(r.actions).trim() === 'write' ? 'editor' : 'viewer';
    if (people.get(email) !== 'editor') people.set(email, role);
  }));
  return [...people].map(([email, role]) => ({
    email, role, githubUser: role === 'editor' ? githubOf(rows, email) : '',
  })).sort((x, y) => x.email.localeCompare(y.email));
}

/**
 * The org config with `email`'s share of the demo set to `role` (null: removed). Returns { config, previous }:
 * config null when nothing changes, previous the share they had ({ role, githubUser } or null).
 * The demo keeps at most four rows, side by side where its rows already were: the requester and its editors in
 * one write row for /<site>/CONFIG and one for /<site>/**, its viewers in one read row for each. Older rows, one
 * per person, are folded into them. The write rows' comment notes each editor's GitHub user.
 */
export function setShareRows(orgConfig, site, {
  email, role, githubUser = '', requester,
}) {
  const sheet = orgConfig?.permissions;
  if (!Array.isArray(sheet?.data)) throw fail('org_config_has_no_permissions_sheet', 502);
  const mine = demoRows(sheet.data, site);
  const previous = listShares(orgConfig, site, requester).find((x) => same(x.email, email)) || null;
  const who = email.toLowerCase();
  const paths = sharePaths(site);
  // what everyone has on each path today (write over read), kept as it is: only `email` changes
  const access = new Map(paths.map((path) => [path, new Map()]));
  mine.forEach((r) => rowGroups(r).forEach((g) => {
    const had = access.get(r.path);
    const key = g.toLowerCase();
    if (had.get(key) !== 'write') had.set(key, String(r.actions).trim());
  }));
  // GitHub users noted for the people who keep write
  const github = new Map();
  access.forEach((had) => had.forEach((act, g) => {
    if (act === 'write' && !same(g, who) && !same(g, requester)) github.set(g, githubOf(mine, g));
  }));
  if (!same(who, requester)) {
    access.forEach((had) => {
      had.delete(who);
      if (role) had.set(who, role === 'editor' ? 'write' : 'read');
    });
    if (role === 'editor') github.set(who, githubUser);
    else github.delete(who);
  }

  const writers = (path) => [...access.get(path)].filter(([, act]) => act === 'write').map(([g]) => g);
  const readers = (path) => [...access.get(path)].filter(([, act]) => act === 'read').map(([g]) => g).sort();
  // the requester first, then everyone else by email
  const ordered = (list) => [...list.filter((g) => same(g, requester)), ...list.filter((g) => !same(g, requester)).sort()];
  const writeComment = (list) => {
    const editors = list.filter((g) => !same(g, requester)).map((g) => (github.get(g) ? `${g} (GitHub ${github.get(g)})` : g));
    return [
      list.some((g) => same(g, requester)) ? `CloneIt: ${requester} owns this demo` : `CloneIt: ${requester}'s demo`,
      editors.length ? `editors: ${editors.join(', ')}` : '',
    ].filter(Boolean).join('; ');
  };
  const group = (list) => list.map((g) => (same(g, requester) ? requester : g)).join(', ');
  const wanted = [
    ...paths.map((path) => ordered(writers(path))).flatMap((list, i) => (list.length ? [{
      path: paths[i], groups: group(list), actions: 'write', comments: writeComment(list),
    }] : [])),
    ...paths.map((path) => readers(path)).flatMap((list, i) => (list.length ? [{
      path: paths[i], groups: group(list), actions: 'read', comments: `CloneIt: viewers of ${requester}'s demo`,
    }] : [])),
  ];

  const key = (r) => `${r.path}|${String(r.actions).trim()}|${String(r.groups).trim()}|${String(r.comments || '')}`;
  if (mine.length === wanted.length && mine.every((r, i) => key(r) === key(wanted[i]))) return { config: null, previous };
  // the demo's rows go where its first row was (the end of the sheet when it had none)
  const first = sheet.data.findIndex((r) => mine.includes(r));
  const rest = sheet.data.filter((r) => !mine.includes(r));
  const at = first < 0 ? rest.length : sheet.data.slice(0, first).filter((r) => !mine.includes(r)).length;
  const data = [...rest.slice(0, at), ...wanted, ...rest.slice(at)];
  return { config: { ...orgConfig, permissions: { ...sheet, data, total: data.length, limit: data.length } }, previous };
}

/**
 * The site config with `email` in the site roles of their share `role` ('editor', 'viewer' or null) and out of the
 * others; null if unchanged. An editor gets author and publish; a viewer of a Helix 6 demo gets view (on DA, the
 * read rows let them read it).
 */
export function setSiteRoles(siteConfig, email, role) {
  if (!siteConfig) return null;
  const hlx6 = platformOf(siteConfig) === 'hlx6';
  const managed = hlx6 ? [...SITE_ROLES, VIEW_ROLE] : SITE_ROLES;
  const wanted = { editor: SITE_ROLES, viewer: hlx6 ? [VIEW_ROLE] : [] }[role] || [];
  const roles = { ...(siteConfig.access?.admin?.role || {}) };
  let changed = false;
  managed.forEach((name) => {
    const members = roles[name] || [];
    const has = members.some((m) => same(m, email));
    if (wanted.includes(name) && !has) {
      roles[name] = [...members, email];
      changed = true;
    } else if (!wanted.includes(name) && has) {
      roles[name] = members.filter((m) => !same(m, email));
      changed = true;
    }
  });
  if (!changed) return null;
  return { ...siteConfig, access: { ...siteConfig.access, admin: { ...siteConfig.access?.admin, role: roles } } };
}

/**
 * Reads the org config, applies `change` and writes it back until a read shows nothing left to change. DA has no
 * conditional write: it re-reads just before writing and starts over when the config changed in between, and a
 * write that still crossed another one is seen on the next read and done again.
 */
export async function updateOrgConfig(adminFetch, org, change, wait) {
  const path = `/config/${org}/`;
  const read = async () => {
    const res = await adminFetch('da', path);
    if (!res.ok) throw fail(`org_config_read_failed_${res.status}`, 502);
    return res.text();
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const before = await read();
    const { config } = change(JSON.parse(before));
    if (!config) return;
    if (attempt === 3) break;
    // someone else changed it since (a hand edit, a branch Preview's job): start over from their version
    if (await read() !== before) {
      await wait(500);
    } else {
      const form = new FormData();
      form.append('config', JSON.stringify(config));
      const put = await adminFetch('da', path, { method: 'POST', body: form });
      if (!put.ok) throw fail(`org_config_write_failed_${put.status}`, 502);
      await wait(500);
    }
  }
  throw fail('org_config_write_not_confirmed', 502);
}

/** Gives `githubUser` push on the demo's repo (an invite until they accept); never changes an admin's access. */
// admin or maintain (a demo's requester outside Adobe maintains it): a share never lowers or removes it. GitHub
// reports maintain as permission "write" and role_name "maintain"
const keeps = (perm) => perm.json?.permission === 'admin' || perm.json?.role_name === 'maintain';

async function grantPush(gh, org, site, githubUser) {
  // the only guard against lowering an admin's access: never act without knowing what they have
  const perm = await gh(`/repos/${org}/${site}/collaborators/${githubUser}/permission`);
  if (!perm.ok) return `failed_${perm.status}`;
  if (keeps(perm)) return 'admin_already';
  const res = await gh(`/repos/${org}/${site}/collaborators/${githubUser}`, { method: 'PUT', body: JSON.stringify({ permission: 'push' }) });
  if (res.status === 201) return 'invited';
  if (res.ok) return 'push';
  return `failed_${res.status}`;
}

/** Takes away the push (and any open invite) given to `githubUser`; never an admin's access. */
async function revokePush(gh, org, site, githubUser) {
  const perm = await gh(`/repos/${org}/${site}/collaborators/${githubUser}/permission`);
  // 404: no such GitHub user (anymore), so nothing of theirs to remove
  if (perm.status === 404) return 'removed';
  if (!perm.ok) return `failed_${perm.status}`;
  if (keeps(perm)) return 'admin_kept';
  // every page of open invites: one left open could still be accepted after the share is gone
  const open = [];
  for (let page = 1; ; page += 1) {
    const invites = await gh(`/repos/${org}/${site}/invitations?per_page=100&page=${page}`);
    if (!invites.ok) return `failed_${invites.status}`;
    const list = invites.json || [];
    open.push(...list.filter((i) => same(i.invitee?.login || '', githubUser)));
    if (list.length < 100) break;
  }
  const cancelled = await Promise.all(open.map((i) => gh(`/repos/${org}/${site}/invitations/${i.id}`, { method: 'DELETE' })));
  const notCancelled = cancelled.find((r) => !r.ok && r.status !== 404);
  if (notCancelled) return `failed_${notCancelled.status}`;
  const res = await gh(`/repos/${org}/${site}/collaborators/${githubUser}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) return `failed_${res.status}`;
  // access through the org or a team (e.g. sc-team has push on every demo repo) isn't the share's to take away
  const after = await gh(`/repos/${org}/${site}/collaborators/${githubUser}/permission`);
  if (!after.ok && after.status !== 404) return `failed_${after.status}`;
  return ['admin', 'maintain', 'write'].includes(after.json?.permission) ? 'team_access_kept' : 'removed';
}

/**
 * Sets `email`'s share of the demo to `role` ('editor', 'viewer', or null to remove it): GitHub access that goes
 * away first, then the permissions sheet, the site's roles (setSiteRoles), and GitHub access that's new.
 * Run it through the org's queue (OrgConfig). Returns { site, email, role, githubUser, github } — github says
 * what happened on GitHub.
 * The permissions rows are the only record of an editor's GitHub user, so they change only once that user's
 * access is gone: when GitHub fails to remove it, this throws and changes nothing, and the same call again
 * finishes it. Giving access that fails doesn't stop the share; the same call again gives it.
 */
export async function applyShare({
  site, email, role, githubUser = '', requester,
}, { org, adminFetch, gh, platform }, wait) {
  // a demo without its site config can't get roles: refuse before changing anything
  const siteConfig = await platform.siteConfig(site);
  if (!siteConfig) throw fail('site_config_gone', 409);

  const res = await adminFetch('da', `/config/${org}/`);
  if (!res.ok) throw fail(`org_config_read_failed_${res.status}`, 502);
  const shares = listShares(await res.json(), site, requester);
  const previous = shares.find((s) => same(s.email, email)) || null;
  const others = shares.filter((s) => !same(s.email, email));
  // a GitHub account is one person's: two shares naming it couldn't be told apart when one is removed
  if (githubUser && others.some((s) => same(s.githubUser, githubUser))) throw fail('github_user_shared_with_someone_else', 409);

  const github = {};
  const before = previous?.githubUser || '';
  if (before && !same(before, githubUser) && !others.some((s) => same(s.githubUser, before))) {
    github[before] = await revokePush(gh, org, site, before);
    if (github[before].startsWith('failed_')) throw fail(`github_access_not_removed_${github[before].slice(7)}`, 502);
  }

  await updateOrgConfig(adminFetch, org, (config) => setShareRows(config, site, {
    email, role, githubUser, requester,
  }), wait);

  const next = setSiteRoles(siteConfig, email, role);
  if (next) await platform.saveSiteConfig(site, next);

  if (githubUser) github[githubUser] = await grantPush(gh, org, site, githubUser);
  return {
    site, email, role, githubUser, github,
  };
}
