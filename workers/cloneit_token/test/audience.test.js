import {
  describe, it, expect, vi, afterEach, beforeEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import {
  audienceOf, isInternal, isPartner, mayShareWith, publicMode,
} from '../audience.js';
import { resetTemplatesCache, visibleTemplates } from '../templates.js';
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
    const env = { PARTNERS: 'Jane@Gmail.com, @partnerco.com' };
    expect(isPartner('jane@gmail.com', env)).toBe(true);
    expect(isPartner('bob@partnerco.com', env)).toBe(true);
    expect(isPartner('bob@gmail.com', env)).toBe(false);
    expect(isPartner('bob@sub.partnerco.com', env)).toBe(false);
    expect(isPartner('bob@evilpartnerco.com', env)).toBe(false);
  });
  it('off: Adobe people only, verified or not', () => {
    expect(audienceOf('sc@adobe.com', {}, {})).toBe('internal');
    expect(() => audienceOf('jane@gmail.com', VERIFIED, { PARTNERS: 'jane@gmail.com' })).toThrow('user_not_allowed');
  });
  it('partners: also the people PARTNERS lists, with a verified email', () => {
    const env = { PUBLIC_ACCESS: 'partners', PARTNERS: '@partnerco.com' };
    expect(audienceOf('bob@partnerco.com', VERIFIED, env)).toBe('external');
    expect(audienceOf('bob@partnerco.com', { emailVerified: true }, env)).toBe('external');
    expect(() => audienceOf('bob@partnerco.com', { emailVerified: 'false' }, env)).toThrow('email_not_verified');
    expect(() => audienceOf('bob@partnerco.com', {}, env)).toThrow('email_not_verified');
    expect(() => audienceOf('jane@gmail.com', VERIFIED, env)).toThrow('user_not_allowed');
  });
  it('on: anyone with a verified email', () => {
    const env = { PUBLIC_ACCESS: 'on' };
    expect(audienceOf('jane@gmail.com', VERIFIED, env)).toBe('external');
    expect(() => audienceOf('jane@gmail.com', {}, env)).toThrow(expect.objectContaining({ message: 'email_not_verified', status: 403 }));
  });
  it('shares go to people who could sign in', () => {
    expect(mayShareWith('ann@adobe.com', {})).toBe(true);
    expect(mayShareWith('jane@gmail.com', {})).toBe(false);
    expect(mayShareWith('jane@gmail.com', { PUBLIC_ACCESS: 'partners', PARTNERS: 'jane@gmail.com' })).toBe(true);
    expect(mayShareWith('bob@gmail.com', { PUBLIC_ACCESS: 'partners', PARTNERS: 'jane@gmail.com' })).toBe(false);
    expect(mayShareWith('bob@gmail.com', { PUBLIC_ACCESS: 'on' })).toBe(true);
  });
  it('external callers see live public templates only', () => {
    const t = [
      { site: 'demo', status: 'live', audience: 'internal' },
      { site: 'pub', status: 'live', audience: 'public' },
      { site: 'pubtest', status: 'test', audience: 'public' },
    ];
    expect(visibleTemplates(t, false, true).map((x) => x.site)).toEqual(['pub']);
    expect(visibleTemplates(t, true, true).map((x) => x.site)).toEqual(['pub']);
    expect(visibleTemplates(t, false).map((x) => x.site)).toEqual(['demo', 'pub']);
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
  { site: 'pub', title: 'Public demo', status: 'live', audience: 'public' },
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

function stubNetwork({ email = 'jane@gmail.com', profile = VERIFIED } = {}) {
  const calls = [];
  vi.stubGlobal('fetch', async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email, ...profile });
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u === 'https://admin.da.live/source/scdemos/demo-registry/templates.json') return Response.json({ data: TEMPLATES });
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

beforeEach(() => resetTemplatesCache());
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
  it('lists only public templates to them', async () => {
    stubNetwork();
    const { templates } = await (await call(on(), '/templates', { method: 'GET' })).json();
    expect(templates.map((t) => t.site)).toEqual(['pub']);
  });
  it('clones a public template without a GitHub account or a team check', async () => {
    const calls = stubNetwork();
    const e = on();
    const res = await call(e, '/clones', { body: { site: 'acme' } });
    expect(res.status).toBe(202);
    expect(e.CLONE_JOB.started.acme).toMatchObject({
      site: 'acme', template: 'pub', githubUser: '', external: true, email: 'jane@gmail.com',
    });
    expect(calls.some((u) => u.includes('/memberships/'))).toBe(false);
  });
  it('refuses an internal template or a bad GitHub username', async () => {
    stubNetwork();
    const err = async (body) => (await (await call(on(), '/clones', { body })).json()).error;
    expect(await err({ site: 'acme', template: 'demo' })).toBe('unknown_template');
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
  it('lets in only the partners listed', async () => {
    stubNetwork({ email: 'bob@partnerco.com' });
    const e = env({ PUBLIC_ACCESS: 'partners', PARTNERS: '@partnerco.com' });
    expect((await (await call(e, '/whoami')).json()).audience).toBe('external');
    stubNetwork({ email: 'jane@gmail.com' });
    expect((await call(e, '/whoami')).status).toBe(403);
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

describe('grantDemoPermissions for someone outside Adobe', () => {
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
  it('still joins Adobe people to the template row they write, and makes no browse rows', async () => {
    const { result, config } = await grant({ external: false });
    expect(result.joined).toEqual(['/pub/+**']);
    expect(browseRows(config)).toEqual([]);
  });
});
