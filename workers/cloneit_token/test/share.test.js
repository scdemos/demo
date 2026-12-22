import {
  describe, it, expect, vi, afterEach, beforeEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import worker from '../index.js';
import { resetTemplatesCache } from '../templates.js';
import {
  listShares, setShareRows, setSiteRoles, shareRequest,
} from '../share.js';

const REQ = 'sc@adobe.com';
const ownRows = [
  { path: '/acme/CONFIG', groups: REQ, actions: 'write', comments: `CloneIt: ${REQ} owns this demo` },
  { path: '/acme/**', groups: REQ, actions: 'write', comments: `CloneIt: ${REQ} owns this demo` },
];
const orgConfig = (rows) => ({ ':type': 'multi-sheet', permissions: { total: rows.length, data: rows } });

describe('shareRequest', () => {
  const ctx = { requester: REQ };
  it('cleans up a valid request', () => {
    expect(shareRequest({ email: ' Ann@Adobe.com ', role: 'editor', githubUser: 'ann-gh' }, ctx))
      .toEqual({ email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    expect(shareRequest({ email: 'ann@adobe.com' }, ctx)).toEqual({ email: 'ann@adobe.com', role: null, githubUser: '' });
  });
  it.each([
    [{ email: 'not an email', role: 'editor' }, 'invalid_email'],
    [{ email: 'a@adobe.com,b@adobe.com', role: 'editor' }, 'invalid_email'],
    [{ email: '*@adobe.com', role: 'editor' }, 'invalid_email'],
    [{ email: 'a*@adobe.com', role: 'viewer' }, 'invalid_email'],
    [{ email: 'ann/foo@adobe.com', role: 'viewer' }, 'invalid_email'],
    [{ email: 'ORG123/ann@adobe.com', role: 'editor' }, 'invalid_email'],
    [{ email: '@gmail.com', role: 'viewer' }, 'invalid_email'],
    // separators in the rows' comments: the editor's GitHub user couldn't be read back
    [{ email: 'a;b@gmail.com', role: 'editor' }, 'invalid_email'],
    [{ email: 'a:b@gmail.com', role: 'editor' }, 'invalid_email'],
    [{ email: 'ann@g(mail.com', role: 'editor' }, 'invalid_email'],
    [{ email: '=ann@gmail.com', role: 'viewer' }, 'invalid_email'],
    [{ email: 'SC@adobe.com', role: 'editor' }, 'cannot_share_with_requester'],
    [{ email: 'ann@adobe.com', role: 'owner' }, 'invalid_role'],
    [{ email: 'ann@adobe.com', role: '' }, 'invalid_role'],
    [{ email: 'ann@adobe.com', role: 'viewer', githubUser: 'ann-gh' }, 'github_user_only_for_editors'],
    [{ email: 'ann@adobe.com', role: 'editor', githubUser: 'bad user' }, 'invalid_github_user'],
  ])('refuses %j', (body, error) => {
    expect(() => shareRequest(body, ctx)).toThrow(error);
  });
});

it('still removes an older share whose address could not be added today', () => {
  expect(shareRequest({ email: 'a;b@gmail.com' }, { requester: REQ }).email).toBe('a;b@gmail.com');
});

describe('setShareRows and listShares', () => {
  it("adds an editor to the requester's two write rows, naming their GitHub user", () => {
    const { config, previous } = setShareRows(orgConfig(ownRows), 'acme', {
      email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh', requester: REQ,
    });
    expect(previous).toBeNull();
    const comments = `CloneIt: ${REQ} owns this demo; editors: ann@adobe.com (GitHub ann-gh)`;
    expect(config.permissions.data).toEqual([
      { path: '/acme/CONFIG', groups: `${REQ}, ann@adobe.com`, actions: 'write', comments },
      { path: '/acme/**', groups: `${REQ}, ann@adobe.com`, actions: 'write', comments },
    ]);
    expect(config.permissions.total).toBe(2);
    expect(listShares(config, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' }]);
  });
  it('switches a role in place and reports the share they had', () => {
    const editor = setShareRows(orgConfig(ownRows), 'acme', {
      email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh', requester: REQ,
    }).config;
    const { config, previous } = setShareRows(editor, 'acme', { email: 'ann@adobe.com', role: 'viewer', requester: REQ });
    expect(previous).toEqual({ email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    expect(config.permissions.data.filter((r) => r.groups === 'ann@adobe.com').map((r) => r.actions)).toEqual(['read', 'read']);
    expect(config.permissions.data.slice(0, 2)).toEqual(ownRows);
    expect(listShares(config, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'viewer', githubUser: '' }]);
  });
  it("keeps the demo's rows together, one row per path and access, wherever its rows were", () => {
    const before = { path: '/before/**', groups: 'x@adobe.com', actions: 'write' };
    const after = { path: '/after/**', groups: 'y@adobe.com', actions: 'write' };
    let config = orgConfig([before, ...ownRows, after]);
    [['bob@adobe.com', 'viewer'], ['ann@adobe.com', 'viewer'], ['cy@adobe.com', 'editor']].forEach(([email, role]) => {
      config = setShareRows(config, 'acme', { email, role, requester: REQ }).config;
    });
    const viewers = `CloneIt: viewers of ${REQ}'s demo`;
    expect(config.permissions.data).toEqual([
      before,
      { path: '/acme/CONFIG', groups: `${REQ}, cy@adobe.com`, actions: 'write', comments: `CloneIt: ${REQ} owns this demo; editors: cy@adobe.com` },
      { path: '/acme/**', groups: `${REQ}, cy@adobe.com`, actions: 'write', comments: `CloneIt: ${REQ} owns this demo; editors: cy@adobe.com` },
      { path: '/acme/CONFIG', groups: 'ann@adobe.com, bob@adobe.com', actions: 'read', comments: viewers },
      { path: '/acme/**', groups: 'ann@adobe.com, bob@adobe.com', actions: 'read', comments: viewers },
      after,
    ]);
  });
  it("never widens anyone else's access: each keeps exactly what they had on each path", () => {
    const rows = [
      { path: '/acme/CONFIG', groups: REQ, actions: 'read' },
      { path: '/acme/**', groups: REQ, actions: 'read' },
      { path: '/acme/CONFIG', groups: 'cfg@adobe.com', actions: 'write' },
      { path: '/acme/**', groups: 'content@adobe.com', actions: 'write' },
      { path: '/acme/CONFIG', groups: 'peek@adobe.com', actions: 'read' },
    ];
    const { config } = setShareRows(orgConfig(rows), 'acme', { email: 'new@adobe.com', role: 'viewer', requester: REQ });
    const has = (path, actions) => config.permissions.data.filter((r) => r.path === path && r.actions === actions)
      .flatMap((r) => r.groups.split(', '));
    expect(has('/acme/CONFIG', 'write')).toEqual(['cfg@adobe.com']);
    expect(has('/acme/**', 'write')).toEqual(['content@adobe.com']);
    expect(has('/acme/CONFIG', 'read')).toEqual(['new@adobe.com', 'peek@adobe.com', REQ]);
    expect(has('/acme/**', 'read')).toEqual(['new@adobe.com', REQ]);
  });
  it('folds older one-person rows into the grouped rows, keeping their GitHub user', () => {
    const old = (email, path, role, gh = '') => ({
      path, groups: email, actions: role === 'editor' ? 'write' : 'read', comments: `CloneIt: shared by ${REQ} as ${role}${gh ? ` (GitHub ${gh})` : ''}`,
    });
    const rows = [...ownRows, old('ann@adobe.com', '/acme/CONFIG', 'editor', 'ann-gh'), old('ann@adobe.com', '/acme/**', 'editor', 'ann-gh'),
      old('bob@adobe.com', '/acme/CONFIG', 'viewer'), old('bob@adobe.com', '/acme/**', 'viewer')];
    expect(listShares(orgConfig(rows), 'acme', REQ)).toEqual([
      { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' },
      { email: 'bob@adobe.com', role: 'viewer', githubUser: '' },
    ]);
    const { config } = setShareRows(orgConfig(rows), 'acme', { email: 'cy@adobe.com', role: 'viewer', requester: REQ });
    expect(config.permissions.data.map((r) => `${r.path} ${r.actions} ${r.groups}`)).toEqual([
      `/acme/CONFIG write ${REQ}, ann@adobe.com`,
      `/acme/** write ${REQ}, ann@adobe.com`,
      '/acme/CONFIG read bob@adobe.com, cy@adobe.com',
      '/acme/** read bob@adobe.com, cy@adobe.com',
    ]);
    expect(listShares(config, 'acme', REQ).find((x) => x.email === 'ann@adobe.com').githubUser).toBe('ann-gh');
  });
  it('changes nothing when the share is already as asked', () => {
    const viewer = setShareRows(orgConfig(ownRows), 'acme', { email: 'ann@adobe.com', role: 'viewer', requester: REQ }).config;
    expect(setShareRows(viewer, 'acme', { email: 'ann@adobe.com', role: 'viewer', requester: REQ }).config).toBeNull();
    expect(setShareRows(orgConfig(ownRows), 'acme', { email: 'ann@adobe.com', role: null, requester: REQ }).config).toBeNull();
  });
  it("removes a share, and never the requester's access, other demos' rows or group rows", () => {
    const others = [
      { path: '/acme/**', groups: 'scdemos/sc-team', actions: 'write' },
      { path: '/other/**', groups: 'ann@adobe.com', actions: 'write' },
      { path: '/demo/+**', groups: 'ann@adobe.com', actions: 'write' },
    ];
    const shared = setShareRows(orgConfig([...ownRows, ...others]), 'acme', { email: 'ann@adobe.com', role: 'editor', requester: REQ }).config;
    const { config } = setShareRows(shared, 'acme', { email: 'ANN@adobe.com', role: null, requester: REQ });
    expect(config.permissions.data).toEqual([...ownRows, ...others]);
    // the requester can't be shared or unshared through it
    expect(setShareRows(orgConfig(ownRows), 'acme', { email: REQ, role: null, requester: REQ }).config).toBeNull();
  });
  it("lists the people in this demo's rows, without the requester or groups", () => {
    const rows = [...ownRows,
      { path: '/acme/**', groups: 'b@adobe.com', actions: 'read' },
      { path: '/acme/**', groups: 'a@adobe.com', actions: 'write' },
      { path: '/acme/**', groups: 'ORG/group', actions: 'write' },
      { path: '/acme2/**', groups: 'c@adobe.com', actions: 'write' }];
    expect(listShares(orgConfig(rows), 'acme', REQ)).toEqual([
      { email: 'a@adobe.com', role: 'editor', githubUser: '' },
      { email: 'b@adobe.com', role: 'viewer', githubUser: '' },
    ]);
  });
  it('needs a permissions sheet', () => {
    expect(() => setShareRows({}, 'acme', { email: 'a@adobe.com', role: 'viewer', requester: REQ })).toThrow('org_config_has_no_permissions_sheet');
  });
});

describe('setSiteRoles', () => {
  const site = { access: { admin: { role: { admin: [REQ], author: ['bot@techacct.adobe.com'] } } } };
  const hlx6Site = { content: { source: { type: 'sourcebus' } }, access: { admin: { role: { admin: [REQ] } } } };
  it('puts an editor in author and publish, and takes them out again', () => {
    const added = setSiteRoles(site, 'ann@adobe.com', 'editor');
    expect(added.access.admin.role).toEqual({ admin: [REQ], author: ['bot@techacct.adobe.com', 'ann@adobe.com'], publish: ['ann@adobe.com'] });
    expect(setSiteRoles(added, 'ann@adobe.com', 'editor')).toBeNull();
    expect(setSiteRoles(added, 'ANN@adobe.com', null).access.admin.role).toEqual({ admin: [REQ], author: ['bot@techacct.adobe.com'], publish: [] });
    expect(setSiteRoles(site, 'ann@adobe.com', null)).toBeNull();
    expect(setSiteRoles(null, 'ann@adobe.com', 'editor')).toBeNull();
  });
  it('gives a viewer no site role on a DA demo: the read rows let them read it', () => {
    expect(setSiteRoles(site, 'ann@adobe.com', 'viewer')).toBeNull();
  });
  it('puts a viewer of a Helix 6 demo in view, and takes them out again', () => {
    const added = setSiteRoles(hlx6Site, 'ann@adobe.com', 'viewer');
    expect(added.access.admin.role).toEqual({ admin: [REQ], view: ['ann@adobe.com'] });
    expect(setSiteRoles(added, 'ann@adobe.com', 'viewer')).toBeNull();
    expect(setSiteRoles(added, 'ANN@adobe.com', null).access.admin.role).toEqual({ admin: [REQ], view: [] });
  });
  it('moves a viewer of a Helix 6 demo who becomes an editor from view to author and publish', () => {
    const viewer = setSiteRoles(hlx6Site, 'ann@adobe.com', 'viewer');
    expect(setSiteRoles(viewer, 'ann@adobe.com', 'editor').access.admin.role)
      .toEqual({ admin: [REQ], author: ['ann@adobe.com'], publish: ['ann@adobe.com'], view: [] });
  });
});

/* ---------- routes ---------- */

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (n) => `h.${b64({ client_id: 'darkalley', n })}.s`;
let n = 0;

/** The network of one demo, acme (repo id 7), with every write recorded. */
function stubNetwork({
  caller = REQ, owner = { email: REQ, repoId: 7 }, registryRequester = REQ, githubPerms = {}, githubDeleteFails = 0, inviteCancelFails = 0, permissionFails = 0, job = null,
  hlx6 = false, daAdmin = false,
} = {}) {
  const state = {
    org: orgConfig([...ownRows]),
    siteGone: false,
    site: {
      content: { source: hlx6 ? { type: 'sourcebus' } : { url: 'https://content.da.live/scdemos/acme/' } },
      code: { owner: 'scdemos', repo: 'acme' },
      access: { admin: { role: { admin: [REQ] } } },
    },
    writes: [],
    invitations: [{ id: 99, invitee: { login: 'ann-gh' } }],
    githubDeleteFails,
    inviteCancelFails,
    permissionFails,
  };
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email: caller, emailVerified: true });
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    // the caller's own DA listing of the org: write on / makes them a demo admin
    if (u === 'https://admin.da.live/list/scdemos') {
      return new Response('[]', { status: 200, headers: { 'x-da-actions': daAdmin ? '/=read,write' : '/=read' } });
    }
    if (u.endsWith('/source/scdemos/demo-registry/templates.json')) return Response.json({ data: [{ site: 'demo' }] });
    if (u.endsWith('/source/scdemos/demo-registry/demos.json')) {
      return Response.json({ data: [{ date: '2026-12-01T00:00:00.000Z', site: 'acme', requester: registryRequester }] });
    }
    if (u === 'https://admin.da.live/config/scdemos/') {
      if (method === 'GET') {
        state.orgReads = (state.orgReads || 0) + 1;
        // someone edits the sheet by hand right after a read
        if (state.editAfterRead === state.orgReads) state.org.permissions.data.push({ path: '/other/**', groups: 'hand@adobe.com', actions: 'read' });
        return Response.json(state.editAfterRead === state.orgReads ? JSON.parse(JSON.stringify({ ...state.org, permissions: { ...state.org.permissions, data: state.org.permissions.data.slice(0, -1) } })) : state.org);
      }
      state.org = JSON.parse(init.body.get('config'));
      state.writes.push('org config');
      return new Response('', { status: 200 });
    }
    if (u === 'https://admin.hlx.page/config/scdemos/sites/acme.json') {
      if (method === 'GET') return state.siteGone ? new Response('', { status: 404 }) : Response.json(state.site);
      state.site = JSON.parse(init.body);
      state.writes.push(`site config ${method}`);
      return new Response('', { status: 200 });
    }
    if (u === 'https://api.github.com/repos/scdemos/acme') return Response.json({ id: 7 });
    if (u === 'https://api.github.com/repos/scdemos/acme/topics') return Response.json({ names: ['customer-demo'] });
    let m = /\/repos\/scdemos\/acme\/collaborators\/([^/]+)\/permission$/.exec(u);
    if (m && state.permissionFails > 0) {
      state.permissionFails -= 1;
      return new Response('', { status: 503 });
    }
    // GitHub reports maintain as permission write, role_name maintain
    if (m && githubPerms[m[1]] === 'maintain') return Response.json({ permission: 'write', role_name: 'maintain' });
    if (m) return Response.json({ permission: githubPerms[m[1]] || ((state.teamMembers || []).includes(m[1]) ? 'write' : 'none') });
    m = /\/repos\/scdemos\/acme\/collaborators\/([^/]+)$/.exec(u);
    if (m && method === 'DELETE' && state.githubDeleteFails > 0) {
      state.githubDeleteFails -= 1;
      return new Response('', { status: 503 });
    }
    if (m) {
      state.writes.push(`github ${method} ${m[1]}${init.body ? ` ${JSON.parse(init.body).permission}` : ''}`);
      return method === 'PUT' ? Response.json({}, { status: 201 }) : new Response(null, { status: 204 });
    }
    m = /\/repos\/scdemos\/acme\/invitations\?per_page=100&page=(\d+)$/.exec(u);
    if (m) return Response.json(state.invitations.slice((m[1] - 1) * 100, m[1] * 100));
    m = /\/repos\/scdemos\/acme\/invitations\/(\d+)$/.exec(u);
    if (m && state.inviteCancelFails > 0) {
      state.inviteCancelFails -= 1;
      return new Response('', { status: 503 });
    }
    if (m) {
      state.writes.push(`github DELETE invitation ${m[1]}`);
      return new Response(null, { status: 204 });
    }
    return new Response(`unexpected ${method} ${u}`, { status: 599 });
  });
  const env = {
    ALLOWED_ORIGINS: 'https://x.test',
    ADOBE_CLIENT_ID: 'a',
    ADOBE_CLIENT_SECRET: 'b',
    ORG: 'scdemos',
    GITHUB_PROVISION_TOKEN: 'gh',
    CLONE_JOB: { getByName: () => ({ owner: async () => owner, status: async () => job }) },
  };
  return { state, env };
}

const call = (env, method, path, body) => {
  n += 1;
  return worker.fetch(new Request(`https://w.test${path}`, {
    method,
    headers: { Origin: 'https://x.test', Authorization: `Bearer ${token(n)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
};

beforeEach(() => resetTemplatesCache());
afterEach(() => vi.unstubAllGlobals());

describe('PUT /clones/<site>/share', () => {
  it('shares with an editor: DA rows, author and publish roles, and push on the repo', async () => {
    const { state, env } = stubNetwork();
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'Ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      site: 'acme', email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh', github: { 'ann-gh': 'invited' },
    });
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' }]);
    expect(state.org.permissions.data.map((r) => r.groups)).toEqual([`${REQ}, ann@adobe.com`, `${REQ}, ann@adobe.com`]);
    expect(state.site.access.admin.role).toEqual({ admin: [REQ], author: ['ann@adobe.com'], publish: ['ann@adobe.com'] });
    expect(state.writes).toEqual(['org config', 'site config PUT', 'github PUT ann-gh push']);
  });
  it('makes an editor a viewer: read rows, out of the roles, and their GitHub access and invite taken away', async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    state.writes.length = 0;
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' });
    expect(res.status).toBe(200);
    expect((await res.json()).github).toEqual({ 'ann-gh': 'removed' });
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'viewer', githubUser: '' }]);
    expect(state.site.access.admin.role).toEqual({ admin: [REQ], author: [], publish: [] });
    // GitHub access goes first: the rows that name the GitHub user change only once it's gone
    expect(state.writes).toEqual(['github DELETE invitation 99', 'github DELETE ann-gh', 'org config', 'site config PUT']);
  });
  it('lets a viewer read a Helix 6 demo: read rows and the view role, both gone when the share is removed', async () => {
    const { state, env } = stubNetwork({ hlx6: true });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' });
    expect(res.status).toBe(200);
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'viewer', githubUser: '' }]);
    expect(state.site.access.admin.role).toEqual({ admin: [REQ], view: ['ann@adobe.com'] });
    expect(state.writes).toEqual(['org config', 'site config PUT']);
    state.writes.length = 0;
    expect((await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com')).status).toBe(200);
    expect(listShares(state.org, 'acme', REQ)).toEqual([]);
    expect(state.site.access.admin.role).toEqual({ admin: [REQ], view: [] });
    expect(state.writes).toEqual(['org config', 'site config PUT']);
  });
  it("never lowers a GitHub admin's access (the requester's own account)", async () => {
    const { state, env } = stubNetwork({ githubPerms: { 'sc-gh': 'admin' } });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'sc-gh' });
    expect((await res.json()).github).toEqual({ 'sc-gh': 'admin_already' });
    expect(state.writes.filter((w) => w.startsWith('github'))).toEqual([]);
  });
  it("never lowers or removes a maintainer's access (a requester outside Adobe)", async () => {
    const { state, env } = stubNetwork({ githubPerms: { 'jane-gh': 'maintain' } });
    const shared = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'jane-gh' });
    expect((await shared.json()).github).toEqual({ 'jane-gh': 'admin_already' });
    const removed = await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com');
    expect((await removed.json()).github).toEqual({ 'jane-gh': 'admin_kept' });
    expect(state.writes.filter((w) => w.startsWith('github'))).toEqual([]);
  });
  it('refuses anyone but the requester, and changes nothing', async () => {
    const { state, env } = stubNetwork({ caller: 'other@adobe.com' });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor' });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('not_demo_requester');
    expect(state.writes).toEqual([]);
  });
  it("lets a demo admin share someone else's demo, as its requester's share", async () => {
    const { state, env } = stubNetwork({ caller: 'admin@adobe.com', daAdmin: true });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' });
    expect(res.status).toBe(200);
    expect(state.org.permissions.data.filter((r) => r.groups === 'ann@adobe.com').map((r) => r.actions)).toEqual(['read', 'read']);
    const list = await call(env, 'GET', '/clones/acme/share');
    expect((await list.json()).requester).toBe(REQ);
  });
  it('lets no one, a demo admin neither, share a site that has no requester (not a CloneIt demo)', async () => {
    const { state, env } = stubNetwork({
      caller: 'admin@adobe.com', daAdmin: true, owner: null, registryRequester: '',
    });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor' });
    expect(res.status).toBe(403);
    expect(state.writes).toEqual([]);
  });
  it("goes by the registry when the owner record is for another repo of that name", async () => {
    const { env } = stubNetwork({ owner: { email: 'old@adobe.com', repoId: 6 }, registryRequester: REQ });
    expect((await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' })).status).toBe(200);
    const theirs = stubNetwork({ owner: { email: REQ, repoId: 6 }, registryRequester: 'other@adobe.com' });
    expect((await call(theirs.env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' })).status).toBe(403);
  });
  it.each(['null', '[]', 'not json'])('answers 400 to the body %s', async (raw) => {
    const { state, env } = stubNetwork();
    n += 1;
    const res = await worker.fetch(new Request('https://w.test/clones/acme/share', {
      method: 'PUT', headers: { Origin: 'https://x.test', Authorization: `Bearer ${token(n)}`, 'Content-Type': 'application/json' }, body: raw,
    }), env);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_email');
    expect(state.writes).toEqual([]);
  });
  it.each(['off', 'partners', 'on'])('shares with someone outside Adobe whatever PUBLIC_ACCESS is (%s)', async (mode) => {
    const { state, env } = stubNetwork();
    const res = await call({ ...env, PUBLIC_ACCESS: mode }, 'PUT', '/clones/acme/share', {
      email: 'ann@gmail.com', role: 'editor', githubUser: 'ann-gh',
    });
    expect(res.status).toBe(200);
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@gmail.com', role: 'editor', githubUser: 'ann-gh' }]);
  });
  it("lets someone it's shared with neither use CloneIt nor, when CloneIt lets them in, share it on", async () => {
    const { state, env } = stubNetwork({ caller: 'ann@gmail.com' });
    state.org = setShareRows(state.org, 'acme', { email: 'ann@gmail.com', role: 'editor', requester: REQ }).config;
    const bob = { email: 'bob@gmail.com', role: 'viewer' };
    const out = await call({ ...env, PUBLIC_ACCESS: 'off' }, 'PUT', '/clones/acme/share', bob);
    expect([out.status, (await out.json()).error]).toEqual([403, 'user_not_allowed']);
    const letIn = await call({ ...env, PUBLIC_ACCESS: 'on' }, 'PUT', '/clones/acme/share', bob);
    expect([letIn.status, (await letIn.json()).error]).toEqual([403, 'not_demo_requester']);
    expect(state.writes).toEqual([]);
  });
});

describe('a GitHub removal that fails', () => {
  it('changes nothing, and the same call again finishes it', async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    state.githubDeleteFails = 1;
    state.writes.length = 0;
    const failed = await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com');
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe('github_access_not_removed_503');
    // still an editor: the row that names their GitHub user is kept for the next try
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' }]);
    expect(state.writes.filter((w) => !w.startsWith('github'))).toEqual([]);
    const again = await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com');
    expect(again.status).toBe(200);
    expect((await again.json()).github).toEqual({ 'ann-gh': 'removed' });
    expect(listShares(state.org, 'acme', REQ)).toEqual([]);
  });
});

describe('other GitHub failures', () => {
  it('keeps the share when an open invite could not be cancelled', async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    state.inviteCancelFails = 1;
    state.writes.length = 0;
    const failed = await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com');
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe('github_access_not_removed_503');
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' }]);
    expect(state.writes).toEqual([]);
    expect((await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com')).status).toBe(200);
    expect(state.writes).toContain('github DELETE invitation 99');
  });
  it("changes nothing on GitHub when it can't tell what access someone has", async () => {
    const { state, env } = stubNetwork({ permissionFails: 1 });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'sc-gh' });
    expect(res.status).toBe(200);
    expect((await res.json()).github).toEqual({ 'sc-gh': 'failed_503' });
    expect(state.writes.filter((w) => w.startsWith('github'))).toEqual([]);
    // the share is made; the same call again gives the GitHub access
    expect((await (await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'sc-gh' })).json()).github)
      .toEqual({ 'sc-gh': 'invited' });
  });
  it('keeps the share when the access lookup fails on removal', async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    state.permissionFails = 1;
    state.writes.length = 0;
    expect((await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' })).status).toBe(502);
    expect(state.writes).toEqual([]);
    expect(listShares(state.org, 'acme', REQ)[0].role).toBe('editor');
  });
});

describe('open invites', () => {
  it('are found on every page', async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    state.invitations = [...Array.from({ length: 100 }, (_, i) => ({ id: i + 1, invitee: { login: `x${i}` } })),
      { id: 500, invitee: { login: 'ann-gh' } }];
    state.writes.length = 0;
    expect((await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com')).status).toBe(200);
    expect(state.writes).toContain('github DELETE invitation 500');
  });
});

describe('GitHub access through a team', () => {
  it("stays, and the answer says so instead of 'removed'", async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'team-gh' });
    // a member of the demo's GitHub team: push on the repo whatever the share says
    state.teamMembers = ['team-gh'];
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' });
    expect(res.status).toBe(200);
    expect((await res.json()).github).toEqual({ 'team-gh': 'team_access_kept' });
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'viewer', githubUser: '' }]);
  });
});

describe('a GitHub account shared by two people', () => {
  it("can't be: the second share is refused", async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'shared-gh' });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'bob@adobe.com', role: 'editor', githubUser: 'Shared-GH' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('github_user_shared_with_someone_else');
    expect(listShares(state.org, 'acme', REQ).map((s) => s.email)).toEqual(['ann@adobe.com']);
  });
  it("and if the sheet names it twice anyway, removing one share keeps the other's access", async () => {
    const { state, env } = stubNetwork();
    const row = (email, path) => ({
      path, groups: email, actions: 'write', comments: `CloneIt: shared by ${REQ} as editor (GitHub shared-gh)`,
    });
    state.org = orgConfig([...ownRows, row('ann@adobe.com', '/acme/CONFIG'), row('ann@adobe.com', '/acme/**'),
      row('bob@adobe.com', '/acme/CONFIG'), row('bob@adobe.com', '/acme/**')]);
    const res = await call(env, 'DELETE', '/clones/acme/share/ann%40adobe.com');
    expect(res.status).toBe(200);
    expect((await res.json()).github).toEqual({});
    expect(state.writes.filter((w) => w.startsWith('github'))).toEqual([]);
  });
});

describe('a demo without its site config', () => {
  it("isn't shared, and nothing changes", async () => {
    const { state, env } = stubNetwork();
    state.siteGone = true;
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('site_config_gone');
    expect(state.writes).toEqual([]);
  });
});

describe('while a clone or delete of the demo runs', () => {
  it.each([['delete', 'delete_in_progress'], ['clone', 'clone_in_progress']])('a %s: refused, nothing changes', async (action, error) => {
    const { state, env } = stubNetwork({ job: { action, status: 'running', phase: 'content' } });
    const res = await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(error);
    expect(state.writes).toEqual([]);
  });
});

describe('a hand edit of the permissions sheet', () => {
  it('made between the read and the write is kept', async () => {
    const { state, env } = stubNetwork();
    // the share's own read is the 2nd (the 1st finds who it's shared with); the edit lands right after it
    state.editAfterRead = 2;
    expect((await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'viewer' })).status).toBe(200);
    expect(state.org.permissions.data).toContainEqual({ path: '/other/**', groups: 'hand@adobe.com', actions: 'read' });
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'ann@adobe.com', role: 'viewer', githubUser: '' }]);
  });
});

describe('browsers', () => {
  it('may send PUT (CORS preflight)', async () => {
    const { env } = stubNetwork();
    const res = await worker.fetch(new Request('https://w.test/clones/acme/share', {
      method: 'OPTIONS', headers: { Origin: 'https://x.test', 'Access-Control-Request-Method': 'PUT' },
    }), env);
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://x.test');
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
  });
});

describe('GET and DELETE /clones/<site>/share', () => {
  it('lists the shares and removes one', async () => {
    const { state, env } = stubNetwork();
    await call(env, 'PUT', '/clones/acme/share', { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' });
    await call(env, 'PUT', '/clones/acme/share', { email: 'bob@adobe.com', role: 'viewer' });
    const list = await call(env, 'GET', '/clones/acme/share');
    expect(await list.json()).toEqual({
      site: 'acme',
      requester: REQ,
      shares: [
        { email: 'ann@adobe.com', role: 'editor', githubUser: 'ann-gh' },
        { email: 'bob@adobe.com', role: 'viewer', githubUser: '' },
      ],
    });
    const res = await call(env, 'DELETE', `/clones/acme/share/${encodeURIComponent('ann@adobe.com')}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      site: 'acme', email: 'ann@adobe.com', role: null, githubUser: '', github: { 'ann-gh': 'removed' },
    });
    expect(listShares(state.org, 'acme', REQ)).toEqual([{ email: 'bob@adobe.com', role: 'viewer', githubUser: '' }]);
    expect(state.site.access.admin.role).toEqual({ admin: [REQ], author: [], publish: [] });
  });
  it("doesn't show anyone else the shares", async () => {
    const { env } = stubNetwork({ caller: 'other@adobe.com' });
    expect((await call(env, 'GET', '/clones/acme/share')).status).toBe(403);
  });
});
