import {
  describe, it, expect, vi, afterEach, beforeEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import {
  parseSkip, parseTemplates, loadTemplates, pickTemplate, resetTemplatesCache, visibleTemplates,
} from '../templates.js';
import { newJob, publicView } from '../clone.js';
import worker from '../index.js';

const sheet = (rows) => JSON.stringify({
  total: rows.length, limit: rows.length, offset: 0, data: rows, ':type': 'sheet',
});
const DEMO = {
  site: 'demo', title: 'Demo site', description: 'Frescopa', status: 'live', skip: [], audience: 'internal',
};
const DEMO2 = {
  site: 'demo2', title: 'Retail', description: '', status: 'live', skip: [], audience: 'internal',
};
const DEMO3 = {
  site: 'demo3', title: 'New one', description: '', status: 'test', skip: [], audience: 'internal',
};

describe('template sheet', () => {
  it('reads the paths a template skips, relative to its root', () => {
    expect(parseSkip(' /de, /en/Internal/ ,\n/fr/old.html,, /de ')).toEqual(['de', 'en/internal', 'fr/old']);
    // not paths: the root, parent references, odd characters
    expect(parseSkip('/, ../demo, /en/../x, /a b, /x?y')).toEqual([]);
    expect(parseSkip(undefined)).toEqual([]);
    // every entry counts, however long the list
    expect(parseSkip(Array.from({ length: 80 }, (_, i) => `/en/page-${i}`).join(','))).toHaveLength(80);
    expect(parseTemplates(sheet([{ site: 'demo', skip: '/de, /demo-docs/old' }]))[0].skip).toEqual(['de', 'demo-docs/old']);
  });

  it('reads one row per template site', () => {
    expect(parseTemplates(sheet([DEMO, DEMO2, { ...DEMO3, status: ' Test ' }, { site: 'demo4', status: 'later' }]))).toEqual([
      DEMO, DEMO2, DEMO3, {
        site: 'demo4', title: 'demo4', description: '', status: 'live', skip: [], audience: 'internal',
      }]);
  });
  it('takes the first sheet of a multi-sheet file, any column case, and skips bad or repeated rows', () => {
    const multi = JSON.stringify({
      ':names': ['templates'],
      templates: {
        data: [{ Site: ' Demo ', Title: '' }, { site: 'not a site' }, { site: '' }, { site: 'demo' }, { site: 'x--y' }],
      },
    });
    expect(parseTemplates(multi)).toEqual([{
      site: 'demo', title: 'demo', description: '', status: 'live', skip: [], audience: 'internal',
    }]);
  });
  it('reads nothing from something that is not a sheet', () => {
    expect(parseTemplates('nope')).toEqual([]);
    expect(parseTemplates(null)).toEqual([]);
    expect(parseTemplates('{"data":{}}')).toEqual([]);
  });
});

describe('loading and choosing a template', () => {
  beforeEach(() => resetTemplatesCache());
  const env = { ORG: 'scdemos' };
  const reader = (res) => vi.fn(async () => res());

  it('reads the sheet from DA and keeps it for a minute', async () => {
    const adminFetch = reader(() => new Response(sheet([DEMO])));
    expect(await loadTemplates(env, adminFetch, 1000)).toEqual([DEMO]);
    await loadTemplates(env, adminFetch, 50000);
    expect(adminFetch).toHaveBeenCalledTimes(1);
    expect(adminFetch).toHaveBeenCalledWith('da', '/source/scdemos/demo-registry/templates.json');
    await loadTemplates(env, adminFetch, 70000);
    expect(adminFetch).toHaveBeenCalledTimes(2);
  });
  it('says so when there is no sheet or no template in it', async () => {
    await expect(loadTemplates(env, reader(() => new Response('', { status: 404 })))).rejects.toMatchObject({ message: 'templates_not_configured', status: 503 });
    await expect(loadTemplates(env, reader(() => new Response(sheet([]))))).rejects.toMatchObject({ message: 'templates_not_configured' });
    await expect(loadTemplates(env, reader(() => new Response('', { status: 500 })))).rejects.toMatchObject({ message: 'templates_read_failed_500', status: 502 });
  });
  it('defaults to the first live template, never one in test', () => {
    expect(pickTemplate([DEMO3, DEMO2], undefined)).toBe(DEMO2);
    expect(visibleTemplates([DEMO, DEMO3], false)).toEqual([DEMO]);
    expect(visibleTemplates([DEMO, DEMO3], true)).toEqual([DEMO, DEMO3]);
  });
  it('uses the first template unless one is asked for', () => {
    expect(pickTemplate([DEMO, DEMO2], undefined)).toBe(DEMO);
    expect(pickTemplate([DEMO, DEMO2], ' Demo2 ')).toBe(DEMO2);
    expect(() => pickTemplate([DEMO], 'demo9')).toThrow('unknown_template');
    expect(() => pickTemplate([DEMO], 7)).toThrow('unknown_template');
  });
  it('a clone remembers its template', () => {
    expect(publicView(newJob({
      site: 'acme', githubUser: 'x', email: 'sc@adobe.com', template: 'demo2',
    })).template).toBe('demo2');
  });
});

/* ---------- routes ---------- */

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (n) => `h.${b64({ client_id: 'darkalley', n })}.s`;

function fakeDo() {
  const jobs = {};
  return {
    jobs,
    getByName: (name) => ({
      status: async () => jobs[name] || null,
      start: async (input) => {
        jobs[name] = publicView(newJob(input));
        return { job: jobs[name] };
      },
    }),
  };
}

const routeEnv = () => ({
  ALLOWED_ORIGINS: 'https://x.test', ADOBE_CLIENT_ID: 'a', ADOBE_CLIENT_SECRET: 'b', ORG: 'scdemos', GITHUB_PROVISION_TOKEN: 'gh', GITHUB_TEAM: 'sc-team', CLONE_JOB: fakeDo(),
});

function stubNetwork(templates = [DEMO, DEMO2], { admin = false } = {}) {
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://admin.da.live/list/scdemos' && !String(init.headers?.Authorization).includes('tech')) {
      return new Response('[]', { headers: { 'x-da-actions': admin ? '/=read,write' : '/=read' } });
    }
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email: 'sc@adobe.com' });
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u === 'https://admin.da.live/source/scdemos/demo-registry/templates.json') {
      return templates ? new Response(sheet(templates)) : new Response('', { status: 404 });
    }
    if (u.includes('/teams/sc-team/memberships/')) return Response.json({ state: 'active' });
    if (u.startsWith('https://admin.hlx.page/config/')) return new Response('', { status: 404 });
    if (u.startsWith('https://admin.da.live/list/')) return Response.json([]);
    return new Response(`unexpected ${u}`, { status: 599 });
  });
}

const call = (e, path, { method = 'POST', body } = {}) => worker.fetch(new Request(`https://w.test${path}`, {
  method,
  headers: { Origin: 'https://x.test', Authorization: `Bearer ${token(1)}` },
  ...(body ? { body: JSON.stringify(body) } : {}),
}), e);

describe('template routes', () => {
  beforeEach(() => resetTemplatesCache());
  afterEach(() => vi.unstubAllGlobals());
  const good = { site: 'acme', githubUser: 'octo' };

  it('GET /templates lists the templates to choose from', async () => {
    stubNetwork();
    const res = await call(routeEnv(), '/templates', { method: 'GET' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ templates: [DEMO, DEMO2] });
  });
  it('clones the first template unless the caller picks one', async () => {
    stubNetwork();
    expect((await (await call(routeEnv(), '/clones', { body: good })).json()).template).toBe('demo');
    expect((await (await call(routeEnv(), '/clones', { body: { ...good, template: 'demo2' } })).json()).template).toBe('demo2');
  });
  it("starts the clone with its template's skip list", async () => {
    stubNetwork([{ ...DEMO, skip: '/de, /en/internal' }, DEMO2]);
    expect((await (await call(routeEnv(), '/clones', { body: good })).json()).skip).toEqual(['de', 'en/internal']);
    expect((await (await call(routeEnv(), '/clones', { body: { ...good, site: 'acme2', template: 'demo2' } })).json()).skip).toEqual([]);
  });
  it('refuses a template that is not in the sheet, and every template name as a demo name', async () => {
    stubNetwork();
    const e = routeEnv();
    const err = async (body) => (await (await call(e, '/clones', { body })).json()).error;
    expect(await err({ ...good, template: 'demo9' })).toBe('unknown_template');
    expect(await err({ ...good, site: 'demo2' })).toBe('site_name_is_template');
  });
  it("keeps a failed clone's skip list when the requester runs it again, even if the sheet changed", async () => {
    stubNetwork([{ ...DEMO, skip: '/de' }, DEMO2]);
    const e = routeEnv();
    e.CLONE_JOB.jobs.acme = { ...publicView(newJob({ ...good, email: 'sc@adobe.com', template: 'demo', skip: ['en/internal'] })), status: 'failed', phase: 'copy' };
    const again = await call(e, '/clones', { body: good });
    expect(again.status).toBe(202);
    expect((await again.json()).skip).toEqual(['en/internal']);
  });
  it("keeps a failed clone's template when the requester runs it again", async () => {
    stubNetwork();
    const e = routeEnv();
    const failed = { ...publicView(newJob({ ...good, email: 'sc@adobe.com', template: 'demo2' })), status: 'failed', phase: 'repo' };
    e.CLONE_JOB.jobs.acme = failed;
    const again = await call(e, '/clones', { body: good });
    expect(again.status).toBe(202);
    expect((await again.json()).template).toBe('demo2');
    e.CLONE_JOB.jobs.acme = failed;
    const other = await call(e, '/clones', { body: { ...good, template: 'demo' } });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ error: 'template_differs_from_failed_run', template: 'demo2' });
  });
  it('treats a failed clone from before templates as a clone of demo', async () => {
    stubNetwork();
    const e = routeEnv();
    const { template, ...old } = { ...publicView(newJob({ ...good, email: 'sc@adobe.com' })), status: 'failed', phase: 'repo' };
    e.CLONE_JOB.jobs.acme = old;
    const res = await call(e, '/clones', { body: { ...good, template: 'demo2' } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'template_differs_from_failed_run', template: 'demo' });
    e.CLONE_JOB.jobs.acme = old;
    expect((await (await call(e, '/clones', { body: good })).json()).template).toBe('demo');
    expect(template).toBeUndefined();
  });
  it('no longer lends the technical account through /cloneprocess', async () => {
    stubNetwork();
    const res = await call(routeEnv(), '/cloneprocess', { body: { kind: 'da', path: '/source/scdemos/demo/index.html' } });
    expect(res.status).toBe(404);
  });
  it('says so when nothing is left for this caller to clone', async () => {
    stubNetwork([DEMO3]);
    const res = await call(routeEnv(), '/templates', { method: 'GET' });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('templates_not_configured');
  });
  it('the one-step routes refuse every template, not only the default', async () => {
    stubNetwork();
    for (const path of ['/standalone', '/permissions']) {
      const res = await call(routeEnv(), path, { body: { site: 'demo2', githubUser: 'octo' } });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('site_name_is_template');
    }
  });
  it('never takes demo-registry as a demo, on any route', async () => {
    stubNetwork();
    const err = async (path, method = 'POST') => (await (await call(routeEnv(), path, { method, body: { site: 'demo-registry', githubUser: 'octo' } })).json()).error;
    expect(await err('/clones')).toBe('site_name_reserved');
    expect(await err('/standalone')).toBe('site_name_reserved');
    expect(await err('/permissions')).toBe('site_name_reserved');
    expect(await err('/clones/demo-registry', 'DELETE')).toBe('site_is_protected');
  });
  it('shows and lets only demo admins clone templates in test', async () => {
    const list = async () => (await (await call(routeEnv(), '/templates?include=test', { method: 'GET' })).json()).templates.map((t) => t.site);
    const clone = async (body) => call(routeEnv(), '/clones', { body: { ...good, ...body } });
    stubNetwork([DEMO, DEMO3]);
    expect(await list()).toEqual(['demo']);
    expect((await (await clone({ template: 'demo3' })).json()).error).toBe('unknown_template');
    expect((await (await clone({ site: 'demo3' })).json()).error).toBe('site_name_is_template');
    vi.unstubAllGlobals();
    stubNetwork([DEMO, DEMO3], { admin: true });
    expect(await list()).toEqual(['demo', 'demo3']);
    // without asking, admins get the live ones like everyone
    expect((await (await call(routeEnv(), '/templates', { method: 'GET' })).json()).templates.map((t) => t.site)).toEqual(['demo']);
    expect((await (await clone({ template: 'demo3' })).json()).template).toBe('demo3');
    expect((await (await clone({})).json()).template).toBe('demo');
  });
  it('never hands a test template to anyone else, also on retries and the one-step routes', async () => {
    stubNetwork([DEMO3, DEMO]);
    const e = routeEnv();
    e.CLONE_JOB.jobs.acme = { ...publicView(newJob({ ...good, email: 'sc@adobe.com', template: 'demo3' })), status: 'failed', phase: 'repo' };
    expect((await (await call(e, '/clones', { body: good })).json()).error).toBe('unknown_template');
    expect((await (await call(routeEnv(), '/clones', { body: good })).json()).template).toBe('demo');
    expect(pickTemplate(visibleTemplates([DEMO3, DEMO], false)).site).toBe('demo');
  });
  it('says so when the sheet is missing', async () => {
    stubNetwork(null);
    const res = await call(routeEnv(), '/clones', { body: good });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('templates_not_configured');
  });
});
