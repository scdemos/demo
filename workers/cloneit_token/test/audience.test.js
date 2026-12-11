import {
  describe, it, expect, vi, afterEach, beforeEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import {
  audienceOf, isInternal, isPartner, mayShareWith, publicMode,
} from '../audience.js';
import { resetTemplatesCache, visibleTemplates } from '../templates.js';
import { parsePartners, resetPartnersCache } from '../partners.js';
import { newJob, publicView } from '../clone.js';
import worker, { BROWSE_COMMENT, grantDemoPermissions, provisionStandalone } from '../index.js';

const VERIFIED = { emailVerified: 'true' };

describe('audience rules', () => {
  it('reads PUBLIC_ACCESS, and anything unknown is off', () => {
    expect(publicMode({})).toBe('off');
    expect(publicMode({ PUBLIC_ACCESS: ' Partners ' })).toBe('partners');
    expect(publicMode({ PUBLIC_ACCESS: 'on' })).toBe('on');
    expect(publicMode({ PUBLIC_ACCESS: 'yes' })).toBe('off');
  });
  it('knows Adobe people and partners by email or domain', () => {
    expect(isInternal('sc@adobe.com', {})).toBe(true);
    expect(isInternal('sc@notadobe.com', {})).toBe(false);
    expect(isInternal('sc@adobe.com.evil.com', {})).toBe(false);
    const partners = ['jane@gmail.com', '@partnerco.com'];
    expect(isPartner('jane@gmail.com', partners)).toBe(true);
    expect(isPartner('bob@partnerco.com', partners)).toBe(true);
    expect(isPartner('bob@gmail.com', partners)).toBe(false);
    expect(isPartner('bob@sub.partnerco.com', partners)).toBe(false);
    expect(isPartner('bob@evilpartnerco.com', partners)).toBe(false);
  });
  it('off: Adobe people only, verified or not', () => {
    expect(audienceOf('sc@adobe.com', {}, {})).toBe('internal');
    expect(() => audienceOf('jane@gmail.com', VERIFIED, {}, ['jane@gmail.com'])).toThrow('user_not_allowed');
  });
  it('partners: also the people the partners sheet lists, with a verified email', () => {
    const env = { PUBLIC_ACCESS: 'partners' };
    const partners = ['@partnerco.com'];
    expect(audienceOf('bob@partnerco.com', VERIFIED, env, partners)).toBe('external');
    expect(audienceOf('bob@partnerco.com', { emailVerified: true }, env, partners)).toBe('external');
    expect(() => audienceOf('bob@partnerco.com', { emailVerified: 'false' }, env, partners)).toThrow('email_not_verified');
    expect(() => audienceOf('bob@partnerco.com', {}, env, partners)).toThrow('email_not_verified');
    expect(() => audienceOf('jane@gmail.com', VERIFIED, env, partners)).toThrow('user_not_allowed');
  });
  it('on: anyone with a verified email', () => {
    const env = { PUBLIC_ACCESS: 'on' };
    expect(audienceOf('jane@gmail.com', VERIFIED, env)).toBe('external');
    expect(() => audienceOf('jane@gmail.com', {}, env)).toThrow(expect.objectContaining({ message: 'email_not_verified', status: 403 }));
  });
  it('shares go to people who could sign in', () => {
    expect(mayShareWith('ann@adobe.com', {})).toBe(true);
    expect(mayShareWith('jane@gmail.com', {})).toBe(false);
    expect(mayShareWith('jane@gmail.com', { PUBLIC_ACCESS: 'partners' }, ['jane@gmail.com'])).toBe(true);
    expect(mayShareWith('bob@gmail.com', { PUBLIC_ACCESS: 'partners' }, ['jane@gmail.com'])).toBe(false);
    expect(mayShareWith('bob@gmail.com', { PUBLIC_ACCESS: 'on' })).toBe(true);
  });
  it('external callers see the live templates, never the ones in test', () => {
    const t = [
      { site: 'demo', status: 'live' },
      { site: 'health', status: 'live' },
      { site: 'beta', status: 'test' },
    ];
    expect(visibleTemplates(t, false, true).map((x) => x.site)).toEqual(['demo', 'health']);
    expect(visibleTemplates(t, true, true).map((x) => x.site)).toEqual(['demo', 'health']);
    expect(visibleTemplates(t, false).map((x) => x.site)).toEqual(['demo', 'health']);
    expect(visibleTemplates(t, true).map((x) => x.site)).toEqual(['demo', 'health', 'beta']);
  });
});

/* ---------- routes ---------- */

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
let n = 0;
const token = () => {
  n += 1;
  return `h.${b64({ client_id: 'darkalley', n })}.s`;
};
const TEMPLATES = [
  { site: 'demo', title: 'Demo', status: 'live' },
  { site: 'pub', title: 'Second demo', status: 'live' },
  { site: 'beta', title: 'New one', status: 'test' },
];

function fakeDo() {
  const started = {};
  return {
    started,
    getByName: (name) => ({
      status: async () => null,
      start: async (input) => {
        started[name] = input;
        return { job: publicView(newJob(input)) };
      },
    }),
  };
}

function stubNetwork({
  email = 'jane@gmail.com', profile = VERIFIED, partners = null, profileFails = 0,
} = {}) {
  let failing = profileFails;
  const calls = [];
  calls.org = { ':type': 'multi-sheet', permissions: { total: 0, data: [] } };
  calls.writes = 0;
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u === 'https://admin.da.live/config/scdemos/') {
      if ((init.method || 'GET') === 'GET') return Response.json(calls.org);
      calls.org = JSON.parse(init.body.get('config'));
      calls.writes += 1;
      return new Response('', { status: 200 });
    }
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) {
      if (failing > 0) {
        failing -= 1;
        return new Response('', { status: 503 });
      }
      return Response.json({ email, ...profile });
    }
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u === 'https://admin.da.live/source/scdemos/demo-registry/templates.json') return Response.json({ data: TEMPLATES });
    if (u === 'https://admin.da.live/source/scdemos/demo-registry/partners.json') {
      if (partners === 'broken') return new Response('', { status: 500 });
      if (partners === 'down') throw new TypeError('fetch failed');
      return partners ? Response.json({ data: partners }) : new Response('', { status: 404 });
    }
    if (u.includes('/teams/sc-team/memberships/')) return Response.json({ state: 'active' });
    if (u.startsWith('https://admin.hlx.page/config/')) return new Response('', { status: 404 });
    if (u.startsWith('https://admin.da.live/list/')) return Response.json([]);
    if (u.startsWith('https://api.github.com/repos/')) return new Response('', { status: 404 });
    return new Response(`unexpected ${u}`, { status: 599 });
  });
  return calls;
}

const env = (extra = {}) => ({
  ALLOWED_ORIGINS: 'https://x.test',
  ADOBE_CLIENT_ID: 'a',
  ADOBE_CLIENT_SECRET: 'b',
  ORG: 'scdemos',
  GITHUB_PROVISION_TOKEN: 'gh',
  GITHUB_TEAM: 'sc-team',
  CLONE_JOB: fakeDo(),
  ...extra,
});

const call = (e, path, { method = 'POST', body } = {}) => worker.fetch(new Request(`https://w.test${path}`, {
  method,
  headers: { Origin: 'https://x.test', Authorization: `Bearer ${token()}` },
  ...(body ? { body: JSON.stringify(body) } : {}),
}), e);

beforeEach(() => {
  resetTemplatesCache();
  resetPartnersCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('with PUBLIC_ACCESS off (the default)', () => {
  it('turns away people outside Adobe', async () => {
    stubNetwork();
    const res = await call(env(), '/whoami');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('user_not_allowed');
  });
  it('leaves Adobe people as they were', async () => {
    stubNetwork({ email: 'sc@adobe.com', profile: {} });
    expect(await (await call(env(), '/whoami')).json()).toMatchObject({ email: 'sc@adobe.com', audience: 'internal' });
    const e = env();
    const res = await call(e, '/clones', { body: { site: 'acme', githubUser: 'octo' } });
    expect(res.status).toBe(202);
    expect(e.CLONE_JOB.started.acme).toMatchObject({ external: false, template: 'demo' });
  });
});

describe('with PUBLIC_ACCESS on', () => {
  const on = (extra) => env({ PUBLIC_ACCESS: 'on', ...extra });
  it('lets in anyone with a verified email, as external', async () => {
    stubNetwork();
    expect(await (await call(on(), '/whoami')).json()).toMatchObject({ email: 'jane@gmail.com', audience: 'external' });
  });
  it('turns away an unverified email', async () => {
    stubNetwork({ profile: { emailVerified: 'false' } });
    const res = await call(on(), '/whoami');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('email_not_verified');
  });
  it('lists the live templates to them, like to Adobe people', async () => {
    stubNetwork();
    const { templates } = await (await call(on(), '/templates', { method: 'GET' })).json();
    expect(templates.map((t) => t.site)).toEqual(['demo', 'pub']);
  });
  it('clones a template without a GitHub account or a team check', async () => {
    const calls = stubNetwork();
    const e = on();
    const res = await call(e, '/clones', { body: { site: 'acme', template: 'pub' } });
    expect(res.status).toBe(202);
    expect(e.CLONE_JOB.started.acme).toMatchObject({
      site: 'acme', template: 'pub', githubUser: '', external: true, email: 'jane@gmail.com',
    });
    expect(calls.some((u) => u.includes('/memberships/'))).toBe(false);
  });
  it('refuses a template in test or a bad GitHub username', async () => {
    stubNetwork();
    const err = async (body) => (await (await call(on(), '/clones', { body })).json()).error;
    expect(await err({ site: 'acme', template: 'beta' })).toBe('unknown_template');
    expect(await err({ site: 'acme', githubUser: 'bad user' })).toBe('invalid_github_user');
  });
  it('keeps the one-step routes to Adobe people', async () => {
    stubNetwork();
    for (const path of ['/standalone', '/permissions']) {
      const res = await call(on(), path, { body: { site: 'acme' } });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('internal_only');
    }
  });
});

describe('with PUBLIC_ACCESS partners', () => {
  const sheet = [{ partner: '@partnerco.com', note: 'pilot' }, { partner: 'Jane@Gmail.com' }, { partner: 'not an email' }];
  it('lets in only the people in the partners sheet', async () => {
    const e = env({ PUBLIC_ACCESS: 'partners' });
    stubNetwork({ email: 'bob@partnerco.com', partners: sheet });
    expect((await (await call(e, '/whoami')).json()).audience).toBe('external');
    stubNetwork({ email: 'jane@gmail.com', partners: sheet });
    expect((await (await call(e, '/whoami')).json()).audience).toBe('external');
    stubNetwork({ email: 'bob@gmail.com', partners: sheet });
    expect((await call(e, '/whoami')).status).toBe(403);
  });
  it('picks up a partner added to the sheet within a minute, without a deploy', async () => {
    const e = env({ PUBLIC_ACCESS: 'partners' });
    stubNetwork({ email: 'new@partner2.com', partners: sheet });
    expect((await call(e, '/whoami')).status).toBe(403);
    resetPartnersCache(); // a minute later
    stubNetwork({ email: 'new@partner2.com', partners: [...sheet, { partner: 'new@partner2.com' }] });
    expect((await (await call(e, '/whoami')).json()).audience).toBe('external');
  });
  it('turns away a partner taken off the sheet within its minute, even with a token it let in', async () => {
    const e = env({ PUBLIC_ACCESS: 'partners' });
    const same = `Bearer ${token()}`;
    const whoami = () => worker.fetch(new Request('https://w.test/whoami', {
      method: 'POST', headers: { Origin: 'https://x.test', Authorization: same },
    }), e);
    stubNetwork({ email: 'bob@partnerco.com', partners: sheet });
    expect((await whoami()).status).toBe(200);
    resetPartnersCache(); // a minute later, the partner's row is gone
    stubNetwork({ email: 'bob@partnerco.com', partners: [{ partner: 'jane@gmail.com' }] });
    expect((await whoami()).status).toBe(403);
  });
  it('lets no one outside Adobe in without a sheet, and says so when DA fails', async () => {
    const e = env({ PUBLIC_ACCESS: 'partners' });
    stubNetwork({ email: 'bob@partnerco.com' });
    expect((await call(e, '/whoami')).status).toBe(403);
    resetPartnersCache();
    stubNetwork({ email: 'bob@partnerco.com', partners: 'broken' });
    const res = await call(e, '/whoami');
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('partners_read_failed_500');
  });
  it('answers 503 when DA is unreachable, not a sign-in error', async () => {
    stubNetwork({ email: 'bob@partnerco.com', partners: 'down' });
    const res = await call(env({ PUBLIC_ACCESS: 'partners' }), '/whoami');
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('partners_read_failed_network');
  });
  it("never reads the sheet for Adobe people, or when it's off", async () => {
    const calls = stubNetwork({ email: 'sc@adobe.com', partners: sheet });
    await call(env({ PUBLIC_ACCESS: 'partners' }), '/whoami');
    const offCalls = stubNetwork({ email: 'jane@gmail.com', partners: sheet });
    expect((await call(env(), '/whoami')).status).toBe(403);
    expect([...calls, ...offCalls].some((u) => u.includes('partners.json'))).toBe(false);
  });
});

describe('POST /browse', () => {
  it('lets a partner read the live templates, once', async () => {
    const calls = stubNetwork({ email: 'bob@partnerco.com', partners: [{ partner: '@partnerco.com' }] });
    const e = env({ PUBLIC_ACCESS: 'partners' });
    const res = await call(e, '/browse');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      audience: 'external', templates: ['demo', 'pub'], joined: ['/demo/CONFIG', '/demo/+**', '/pub/CONFIG', '/pub/+**'],
    });
    expect(calls.org.permissions.data).toEqual(['/demo/CONFIG', '/demo/+**', '/pub/CONFIG', '/pub/+**'].map((path) => ({
      path, groups: 'bob@partnerco.com', actions: 'read', comments: BROWSE_COMMENT,
    })));
    // never a template in test
    expect(calls.org.permissions.data.some((r) => r.path.startsWith('/beta/'))).toBe(false);
    // again: nothing left to write
    const { writes } = calls;
    expect((await (await call(e, '/browse')).json()).joined).toEqual([]);
    expect(calls.writes).toBe(writes);
  });
  it('does nothing for Adobe people (they get access from the Access app)', async () => {
    const calls = stubNetwork({ email: 'sc@adobe.com', profile: {} });
    expect(await (await call(env(), '/browse')).json()).toEqual({ audience: 'internal', templates: [], joined: [] });
    expect(calls.writes).toBe(0);
  });
  it('turns away people who are not let in', async () => {
    stubNetwork({ email: 'jane@gmail.com' });
    expect((await call(env(), '/browse')).status).toBe(403);
  });
});

describe('an IMS profile lookup that fails', () => {
  it("isn't kept: the same token works once IMS answers again", async () => {
    stubNetwork({ email: 'sc@adobe.com', profile: {}, profileFails: 1 });
    const same = `Bearer ${token()}`;
    const whoami = () => worker.fetch(new Request('https://w.test/whoami', {
      method: 'POST', headers: { Origin: 'https://x.test', Authorization: same },
    }), env());
    const failed = await whoami();
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe('ims_profile_failed_503');
    expect((await whoami()).status).toBe(200);
  });
});

describe('the partners sheet', () => {
  it('reads emails and whole domains from the partner column, any case, valid ones once', () => {
    expect(parsePartners(JSON.stringify({
      data: [{ Partner: ' Jane@Gmail.com ' }, { partner: '@PartnerCo.com' }, { partner: 'jane@gmail.com' },
        { partner: '*@gmail.com' }, { partner: '@gmail' }, { partner: 'a,b@x.com' }, { note: 'no partner' }],
    }))).toEqual(['jane@gmail.com', '@partnerco.com']);
    expect(parsePartners('not json')).toEqual([]);
  });
});

/* ---------- what an external requester gets ---------- */

describe('provisionStandalone for someone outside Adobe', () => {
  function fakeGh() {
    const calls = [];
    const gh = async (path, init = {}) => {
      const method = init.method || 'GET';
      calls.push(`${method} ${path}${init.body && path.includes('/collaborators/') ? ` ${JSON.parse(init.body).permission}` : ''}`);
      const ok = (body = {}, status = 200) => ({ ok: true, status, json: body });
      if (path === '/repos/scdemos/acme' && method === 'GET') return { ok: false, status: 404, json: null };
      if (path === '/repos/scdemos/pub/generate') return ok({ id: 7, html_url: 'https://github.com/scdemos/acme' }, 201);
      if (path.includes('/collaborators/')) return ok({}, 201);
      if (path.includes('/memberships/')) return ok({ state: 'active' });
      return ok({}, 204);
    };
    return { gh, calls };
  }
  const penv = { ORG: 'scdemos', GITHUB_TEAM: 'sc-team', CODE_SYNC_INSTALLATION_ID: '1' };
  const args = {
    site: 'acme', email: 'jane@gmail.com', template: 'pub', external: true,
  };
  it('needs no GitHub account and checks no team', async () => {
    const { gh, calls } = fakeGh();
    const result = await provisionStandalone({ ...args, githubUser: '' }, penv, gh, async () => {});
    expect(result.repoUrl).toBe('https://github.com/scdemos/acme');
    expect(calls.some((c) => c.includes('/memberships/') || c.includes('/collaborators/'))).toBe(false);
  });
  it('invites their GitHub account to maintain the repo, not administer it', async () => {
    const { gh, calls } = fakeGh();
    const result = await provisionStandalone({ ...args, githubUser: 'jane-gh' }, penv, gh, async () => {});
    expect(calls).toContain('PUT /repos/scdemos/acme/collaborators/jane-gh maintain');
    expect(result.steps).toContain('jane-gh: maintain (invited)');
    expect(calls.some((c) => c.includes('/memberships/'))).toBe(false);
  });
  it('still makes Adobe people admins after the team check', async () => {
    const { gh, calls } = fakeGh();
    await provisionStandalone({ ...args, external: false, githubUser: 'octo' }, penv, gh, async () => {});
    expect(calls).toContain('GET /orgs/scdemos/teams/sc-team/memberships/octo');
    expect(calls).toContain('PUT /repos/scdemos/acme/collaborators/octo admin');
  });
});

describe('grantDemoPermissions: the template is read only for whoever clones it', () => {
  const sheetWith = (rows) => ({ ':type': 'multi-sheet', permissions: { total: rows.length, data: rows } });
  const templateRow = { path: '/pub/+**', groups: 'sc@adobe.com', actions: 'write' };
  async function grant({ external, email = 'jane@gmail.com', rows = [templateRow] }) {
    let config = sheetWith(rows);
    const adminFetch = async (kind, path, init = {}) => {
      if ((init.method || 'GET') === 'GET') return Response.json(config);
      config = JSON.parse(init.body.get('config'));
      return new Response('', { status: 200 });
    };
    const gh = async (path) => {
      if (path === '/repos/scdemos/acme') return { ok: true, status: 200, json: { id: 7, description: `Customer demo: acme (requested by ${email})` } };
      return { ok: true, status: 200, json: { names: ['customer-demo'] } };
    };
    const result = await grantDemoPermissions({
      site: 'acme', email, template: 'pub', external,
    }, { ORG: 'scdemos' }, { adminFetch, gh }, async () => {});
    return { result, config };
  }
  const browseRows = (config) => config.permissions.data.filter((r) => r.comments === BROWSE_COMMENT);

  it('gives them their demo, and read on the template and its config to browse it', async () => {
    const { result, config } = await grant({ external: true });
    expect(result.joined).toEqual(['/pub/CONFIG', '/pub/+**']);
    // the template's write row is untouched
    expect(config.permissions.data.find((r) => r.path === '/pub/+**' && r.actions === 'write')).toEqual(templateRow);
    expect(browseRows(config)).toEqual([
      {
        path: '/pub/CONFIG', groups: 'jane@gmail.com', actions: 'read', comments: BROWSE_COMMENT,
      },
      {
        path: '/pub/+**', groups: 'jane@gmail.com', actions: 'read', comments: BROWSE_COMMENT,
      },
    ]);
    expect(config.permissions.data.filter((r) => r.groups === 'jane@gmail.com' && r.actions === 'write').map((r) => r.path))
      .toEqual(['/acme/CONFIG', '/acme/**']);
  });
  it('adds the next person to the same browse rows, never to other read rows', async () => {
    const first = (await grant({ external: true })).config.permissions.data;
    const other = { path: '/pub/+**', groups: 'team@adobe.com', actions: 'read' };
    const { config } = await grant({ external: true, email: 'bob@partnerco.com', rows: [...first.filter((r) => !r.path.startsWith('/acme/')), other] });
    expect(browseRows(config).map((r) => r.groups)).toEqual(['jane@gmail.com, bob@partnerco.com', 'jane@gmail.com, bob@partnerco.com']);
    expect(config.permissions.data).toContainEqual(other);
  });
  it('treats Adobe people the same: the browse rows, never the template row they could write', async () => {
    const { result, config } = await grant({ external: false, email: 'ann@adobe.com' });
    expect(result.joined).toEqual(['/pub/CONFIG', '/pub/+**']);
    expect(config.permissions.data.find((r) => r.path === '/pub/+**' && r.actions === 'write')).toEqual(templateRow);
    expect(browseRows(config).map((r) => r.groups)).toEqual(['ann@adobe.com', 'ann@adobe.com']);
  });
  it('reuses browse rows made with the earlier comment', async () => {
    const legacy = 'CloneIt: people outside Adobe who cloned this template can browse it (read only)';
    const old = ['/pub/CONFIG', '/pub/+**'].map((path) => ({
      path, groups: 'jane@gmail.com', actions: 'read', comments: legacy,
    }));
    const { config } = await grant({ email: 'ann@adobe.com', rows: [templateRow, ...old] });
    expect(config.permissions.data.filter((r) => r.comments === legacy).map((r) => r.groups))
      .toEqual(['jane@gmail.com, ann@adobe.com', 'jane@gmail.com, ann@adobe.com']);
    expect(browseRows(config)).toEqual([]);
  });
});
