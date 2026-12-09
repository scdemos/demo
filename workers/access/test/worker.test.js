import {
  describe, it, expect, beforeEach, afterEach, vi,
} from 'vitest';
import worker, {
  originAllowed, grantAccess, isAllowedEmail,
} from '../index.js';

const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let n = 0;
const token = (cid = 'darkalley') => { n += 1; return `h.${b64({ client_id: cid, n })}.s`; };

const env = {
  PATH_PREFIX: 'access',
  ALLOWED_ORIGINS: 'https://main--demo--scdemos.aem.live,https://*--demo--scdemos.aem.page',
  IMS_CLIENT_IDS: 'darkalley',
  ALLOWED_EMAIL_DOMAINS: 'adobe.com',
  GITHUB_ORG: 'scdemos',
  GITHUB_TEAM: 'sc-team',
  ADMIN_ORG_ID: 'ORG@AdobeOrg',
  ADMIN_GROUP: 'da-demosite-authors',
  UMAPI_CLIENT_ID: 'cid',
  UMAPI_CLIENT_SECRET: 'secret',
  GITHUB_TEAM_TOKEN: 'gh',
};

/** Fake IMS, GitHub, User Management API and DA, recording every call. */
function fakeServices({
  email = 'sc@adobe.com', ghUser = true, teamStatus = 200, umapi = { completed: 1, notCompleted: 0, errors: [] }, membership = 'pending',
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url); const method = init.method || 'GET';
    calls.push({ method, url: u, body: init.body });
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email, first_name: 'Sam', last_name: 'Chen' });
    if (u.includes('/ims/token/v3')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u.startsWith('https://api.github.com/users/')) return ghUser ? Response.json({ login: 'Sam-C' }) : new Response('{}', { status: 404 });
    if (u.includes('/teams/sc-team/memberships/') && method === 'GET') {
      if (typeof membership === 'number') return new Response('{}', { status: membership });
      return membership ? Response.json({ state: membership }) : new Response('{"message":"Not Found"}', { status: 404 });
    }
    if (u.includes('/teams/sc-team/memberships/')) return new Response(JSON.stringify(teamStatus === 200 ? { state: 'pending' } : { message: 'Resource not accessible by personal access token' }), { status: teamStatus });
    if (u.includes('usermanagement.adobe.io')) return Response.json(umapi);
    return new Response('', { status: 404 });
  };
  return { fetchImpl, calls };
}

const req = (path, { auth = token(), body = {}, origin = 'https://main--demo--scdemos.aem.live' } = {}) => new Request(`https://demo.bbird.live${path}`, {
  method: 'POST',
  headers: { ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
  body: JSON.stringify(body),
});

describe('origins', () => {
  it('allows exact and one-label branch origins only', () => {
    expect(originAllowed('https://main--demo--scdemos.aem.live', env)).toBe(true);
    expect(originAllowed('https://feat-x--demo--scdemos.aem.page', env)).toBe(true);
    expect(originAllowed('https://a.b--demo--scdemos.aem.page', env)).toBe(false);
    expect(originAllowed('https://evil.example', env)).toBe(false);
  });
});

describe('router', () => {
  let svc;
  beforeEach(() => { svc = fakeServices(); vi.stubGlobal('fetch', svc.fetchImpl); });
  afterEach(() => vi.unstubAllGlobals());

  it('needs a signed-in user', async () => {
    expect((await worker.fetch(req('/access/whoami', { auth: null }), env)).status).toBe(401);
  });
  it('rejects tokens from other IMS clients', async () => {
    expect((await worker.fetch(req('/access/whoami', { auth: token('other') }), env)).status).toBe(401);
  });
  it('rejects other origins', async () => {
    expect((await worker.fetch(req('/access/whoami', { origin: 'https://evil.example' }), env)).status).toBe(403);
  });
  it('lets a server (no Origin) call with a token', async () => {
    const r = await worker.fetch(req('/access/whoami', { origin: null }), env);
    expect(await r.json()).toEqual({ email: 'sc@adobe.com', name: 'Sam Chen' });
  });
  it('rejects a call with neither Origin nor token', async () => {
    expect((await worker.fetch(req('/access/whoami', { origin: null, auth: null }), env)).status).toBe(403);
  });
  it('accepts tokens from another app listed in IMS_CLIENT_IDS', async () => {
    const r = await worker.fetch(req('/access/whoami', { auth: token('other') }), { ...env, IMS_CLIENT_IDS: 'darkalley,other' });
    expect(r.status).toBe(200);
  });
  it('whoami returns the token user', async () => {
    const r = await worker.fetch(req('/access/whoami'), env);
    expect(await r.json()).toEqual({ email: 'sc@adobe.com', name: 'Sam Chen' });
  });
  it('refuses accounts outside Adobe, on both routes, before calling anything', async () => {
    const outside = fakeServices({ email: 'pat@partner.com' });
    vi.stubGlobal('fetch', outside.fetchImpl);
    for (const path of ['/access/whoami', '/access/request']) {
      const r = await worker.fetch(req(path, { body: { githubUser: 'pat-l' } }), env);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'user_not_allowed' });
    }
    expect(outside.calls.every((c) => c.url.includes('ims-na1.adobelogin.com'))).toBe(true);
  });
  it('uses the token email, not one in the body', async () => {
    const r = await worker.fetch(req('/access/request', { body: { githubUser: 'sam-c', email: 'attacker@adobe.com' } }), env);
    const j = await r.json();
    expect(j.email).toBe('sc@adobe.com');
    const um = svc.calls.find((c) => c.url.includes('usermanagement'));
    expect(JSON.parse(um.body)[0].user).toBe('sc@adobe.com');
  });
  it('says when secrets are missing', async () => {
    const r = await worker.fetch(req('/access/request', { body: { githubUser: 'sam-c' } }), { ...env, GITHUB_TEAM_TOKEN: '' });
    expect(r.status).toBe(501);
  });
});

describe('grantAccess', () => {
  const user = { email: 'sc@adobe.com', firstName: 'Sam', lastName: 'Chen' };

  it('adobe.com: adds to the team and the Admin Console group', async () => {
    const svc = fakeServices();
    const r = await grantAccess(user, 'sam-c', env, svc.fetchImpl);
    expect(r).not.toHaveProperty('automatic');
    expect(r.steps).toEqual([
      { step: 'github', ok: true, login: 'Sam-C', state: 'pending' },
      { step: 'adminConsole', ok: true, group: 'da-demosite-authors' },
    ]);
    const team = svc.calls.find((c) => c.url.includes('/memberships/'));
    expect(team.method).toBe('PUT');
    expect(team.url).toBe('https://api.github.com/orgs/scdemos/teams/sc-team/memberships/Sam-C');
    const [cmd] = JSON.parse(svc.calls.find((c) => c.url.includes('usermanagement')).body);
    expect(cmd.do[0].createFederatedID).toMatchObject({ email: 'sc@adobe.com', firstname: 'Sam', lastname: 'Chen', option: 'ignoreIfAlreadyExists' });
    expect(cmd.do[1]).toEqual({ add: { group: ['da-demosite-authors'] } });
    expect(svc.calls.some((c) => c.url.includes('admin.da.live'))).toBe(false);
  });

  it('passes on why GitHub refused', async () => {
    const svc = fakeServices({ teamStatus: 403 });
    const r = await grantAccess(user, 'sam-c', env, svc.fetchImpl);
    expect(r.steps[0]).toEqual({ step: 'github', ok: false, error: 'github_team_add_failed_403: Resource not accessible by personal access token' });
    expect(r.steps[1].ok).toBe(true);
  });

  it('reports each failing step without hiding the other', async () => {
    const svc = fakeServices({ ghUser: false, umapi: { completed: 0, notCompleted: 1, errors: [{ errorCode: 'error.group.not_found' }] } });
    const r = await grantAccess(user, 'nobody', env, svc.fetchImpl);
    expect(r.steps).toEqual([
      { step: 'github', ok: false, error: 'github_user_not_found' },
      { step: 'adminConsole', ok: false, error: 'admin_console_failed: error.group.not_found' },
    ]);
  });

  it('rejects invalid GitHub usernames before calling anything', async () => {
    const svc = fakeServices();
    await expect(grantAccess(user, 'bad name', env, svc.fetchImpl)).rejects.toThrow('invalid_github_user');
    await expect(grantAccess(user, '-x', env, svc.fetchImpl)).rejects.toThrow('invalid_github_user');
    expect(svc.calls).toHaveLength(0);
  });

  it('domain match is exact', () => {
    expect(isAllowedEmail('a@adobe.com', env)).toBe(true);
    expect(isAllowedEmail('a@notadobe.com', env)).toBe(false);
    expect(isAllowedEmail('a@adobe.com.evil.io', env)).toBe(false);
    expect(isAllowedEmail('a@aboe.com', env)).toBe(false);
  });
});

describe('POST /access/status', () => {
  afterEach(() => vi.unstubAllGlobals());
  const status = async (opts, body = { githubUser: 'Sam-C' }) => {
    const svc = fakeServices(opts);
    vi.stubGlobal('fetch', svc.fetchImpl);
    const r = await worker.fetch(req('/access/status', { body }), env);
    return { status: r.status, body: await r.json(), calls: svc.calls };
  };

  it('says whether the GitHub user accepted the invitation', async () => {
    expect((await status({ membership: 'pending' })).body).toEqual({ github: 'pending' });
    expect((await status({ membership: 'active' })).body).toEqual({ github: 'active' });
    expect((await status({ membership: null })).body).toEqual({ github: 'none' });
  });
  it('only reads: no team change, no Admin Console call', async () => {
    const { calls } = await status({ membership: 'active' });
    expect(calls.filter((c) => c.method !== 'GET' && !c.url.includes('/ims/'))).toEqual([]);
    expect(calls.some((c) => c.url.includes('usermanagement'))).toBe(false);
  });
  it('rejects a bad GitHub username', async () => {
    const r = await status({}, { githubUser: 'no spaces' });
    expect(r).toMatchObject({ status: 400, body: { error: 'invalid_github_user' } });
  });
  it('answers 400, not a crash, for a null body', async () => {
    expect(await status({}, null)).toMatchObject({ status: 400, body: { error: 'invalid_github_user' } });
  });
  it('reports a GitHub failure', async () => {
    expect((await status({ membership: 500 })).body.error).toBe('github_lookup_failed_500');
  });
  it('needs a signed-in Adobe user like the other routes', async () => {
    const svc = fakeServices({ email: 'pat@partner.com' });
    vi.stubGlobal('fetch', svc.fetchImpl);
    expect((await worker.fetch(req('/access/status', { body: { githubUser: 'Sam-C' } }), env)).status).toBe(403);
  });
});
