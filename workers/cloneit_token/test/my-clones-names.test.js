import {
  describe, it, expect, vi, afterEach, beforeEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import worker from '../index.js';
import { resetTemplatesCache } from '../templates.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (n) => `h.${b64({ client_id: 'darkalley', n })}.s`;

function fakeDo(jobs = {}) {
  return { getByName: (name) => ({ status: async () => jobs[name] || null }) };
}

const env = (jobs) => ({
  ALLOWED_ORIGINS: 'https://x.test', ADOBE_CLIENT_ID: 'a', ADOBE_CLIENT_SECRET: 'b', ORG: 'scdemos', GITHUB_PROVISION_TOKEN: 'gh', CLONE_JOB: fakeDo(jobs),
});

const registry = [
  { date: '2026-12-01T00:00:00.000Z', site: 'mine-old', template: 'demo', customer: '', requester: 'sc@adobe.com' },
  { date: '2026-12-03T00:00:00.000Z', site: 'mine-new', template: 'demo2', customer: 'https://acme.com', requester: 'SC@adobe.com' },
  { date: '2026-12-02T00:00:00.000Z', site: 'theirs', template: 'demo', requester: 'other@adobe.com' },
  { date: '2026-11-01T00:00:00.000Z', site: 'gone', template: 'demo', requester: 'sc@adobe.com', deleted: '2026-11-02T00:00:00.000Z' },
];

/**
 * IMS (the caller is sc@adobe.com), the registry, and per site: an AEM site config, DA content, a GitHub repo
 * (with its topics and description).
 */
function stubNetwork({
  configs = {}, content = {}, repos = {}, templates = [{ site: 'demo' }, { site: 'demo2', status: 'test' }], permissions = null,
} = {}) {
  vi.stubGlobal('fetch', async (url) => {
    const u = String(url);
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email: 'sc@adobe.com' });
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u.endsWith('/source/scdemos/demo-registry/templates.json')) return Response.json({ data: templates });
    if (u === 'https://admin.da.live/list/scdemos') return new Response('[]', { headers: { 'x-da-actions': '/=read' } });
    if (u.endsWith('/source/scdemos/demo-registry/demos.json')) return Response.json({ data: registry });
    if (u === 'https://admin.da.live/config/scdemos/' && permissions) return Response.json({ permissions: { data: permissions } });
    let m = /^https:\/\/admin\.hlx\.page\/config\/scdemos\/sites\/([^/]+)\.json$/.exec(u);
    if (m) return configs[m[1]] ? Response.json(configs[m[1]]) : new Response('', { status: 404 });
    m = /^https:\/\/admin\.da\.live\/list\/scdemos\/([^/]+)$/.exec(u);
    if (m) return Response.json(content[m[1]] || []);
    m = /^https:\/\/api\.github\.com\/repos\/scdemos\/([^/]+)(\/topics)?$/.exec(u);
    if (m) {
      const r = repos[m[1]];
      if (!r) return new Response('', { status: 404 });
      return Response.json(m[2] ? { names: r.topics } : { id: 1, description: r.description });
    }
    return new Response(`unexpected ${u}`, { status: 599 });
  });
}

const get = (e, path) => worker.fetch(new Request(`https://w.test${path}`, {
  headers: { Origin: 'https://x.test', Authorization: `Bearer ${token(1)}` },
}), e);

beforeEach(() => resetTemplatesCache());
afterEach(() => vi.unstubAllGlobals());

describe('GET /clones', () => {
  it("lists the caller's own demos, newest first, not deleted ones or anyone else's", async () => {
    stubNetwork();
    const res = await get(env(), '/clones');
    expect(res.status).toBe(200);
    const { clones } = await res.json();
    expect(clones.map((c) => c.site)).toEqual(['mine-new', 'mine-old']);
    expect(clones[0]).toEqual({
      site: 'mine-new',
      template: 'demo2',
      customerSite: 'https://acme.com',
      created: '2026-12-03T00:00:00.000Z',
      previewUrl: 'https://main--mine-new--scdemos.aem.page/',
      liveUrl: 'https://main--mine-new--scdemos.aem.live/',
      daUrl: 'https://da.live/#/scdemos/mine-new',
      repoUrl: 'https://github.com/scdemos/mine-new',
    });
  });
  it('says how many people each is shared with, the caller left out', async () => {
    stubNetwork({
      permissions: [
        { path: '/mine-new/CONFIG', groups: 'sc@adobe.com, ann@adobe.com', actions: 'write' },
        { path: '/mine-new/**', groups: 'sc@adobe.com, ann@adobe.com', actions: 'write' },
        { path: '/mine-new/**', groups: 'bob@adobe.com', actions: 'read' },
        { path: '/mine-old/**', groups: 'sc@adobe.com', actions: 'write' },
      ],
    });
    const { clones } = await (await get(env(), '/clones')).json();
    expect(clones.map((c) => `${c.site}:${c.shared}`)).toEqual(['mine-new:2', 'mine-old:0']);
  });
});

describe('GET /names/<site>', () => {
  const check = async (site, { jobs, ...net } = {}) => {
    stubNetwork(net);
    const res = await get(env(jobs), `/names/${site}`);
    expect(res.status).toBe(200);
    return res.json();
  };
  const mine = { topics: ['customer-demo'], description: 'Customer demo: acme (requested by sc@adobe.com)' };

  it('says a free name is available', async () => {
    expect(await check('acme')).toEqual({ site: 'acme', available: true });
  });

  it('checks the name rules, templates (also in test) and reserved names', async () => {
    expect(await check('Bad_Name')).toMatchObject({ available: false, reason: 'invalid_site_name' });
    expect(await check('demo2')).toMatchObject({ available: false, reason: 'site_name_is_template' });
    expect(await check('demo-registry')).toMatchObject({ available: false, reason: 'site_name_reserved' });
    expect(await check('demo-registry-foo')).toMatchObject({ available: false, reason: 'site_name_reserved' });
    // the name as a create takes it: trimmed and lower case
    expect(await check('%20Acme%20')).toEqual({ site: 'acme', available: true });
  });

  it('is taken while a clone or delete of it runs', async () => {
    expect(await check('acme', { jobs: { acme: { status: 'running', action: 'clone' } } })).toMatchObject({ reason: 'clone_in_progress' });
    expect(await check('acme', { jobs: { acme: { status: 'running', action: 'delete' } } })).toMatchObject({ reason: 'delete_in_progress' });
  });

  it('is taken by another AEM site or a DA folder', async () => {
    expect(await check('acme', { configs: { acme: { code: { repo: 'other' } } } })).toMatchObject({ reason: 'site_exists' });
    expect(await check('acme', { content: { acme: [{ name: 'index', ext: 'html' }] } })).toMatchObject({ reason: 'da_folder_exists' });
  });

  it("is taken by a repo that isn't the caller's own CloneIt demo", async () => {
    expect(await check('acme', { repos: { acme: { topics: [], description: '' } } })).toMatchObject({ reason: 'repo_exists_not_a_demo' });
    expect(await check('acme', { repos: { acme: { ...mine, description: 'Customer demo: acme (requested by x@adobe.com)' } } }))
      .toMatchObject({ reason: 'repo_owned_by_someone_else' });
  });

  it("says a name is the caller's own finished demo (a create gives it back)", async () => {
    const done = { status: 'done', action: 'clone', requester: 'sc@adobe.com', phase: 'done' };
    expect(await check('acme', { jobs: { acme: done }, content: { acme: [{ name: 'index', ext: 'html' }] } }))
      .toEqual({ site: 'acme', available: false, reason: 'already_yours' });
  });

  it('answers like a create when the caller may use no template', async () => {
    stubNetwork({ templates: [{ site: 'demo3', status: 'test' }] });
    const res = await get(env(), '/names/acme');
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('templates_not_configured');
  });

  it("isn't available to run again when the failed run's template is no longer offered", async () => {
    const failed = { status: 'failed', action: 'clone', requester: 'sc@adobe.com', phase: 'copy', template: 'gone' };
    expect(await check('acme', { jobs: { acme: failed } })).toMatchObject({ available: false, reason: 'unknown_template' });
  });

  it("is available to resume the caller's own earlier run", async () => {
    expect(await check('acme', { repos: { acme: mine } })).toEqual({ site: 'acme', available: true, resumes: true });
    const failed = { status: 'failed', action: 'clone', requester: 'sc@adobe.com', phase: 'copy' };
    expect(await check('acme', { jobs: { acme: failed }, content: { acme: [{ name: 'index', ext: 'html' }] } }))
      .toEqual({ site: 'acme', available: true, resumes: true });
    // someone else's failed run doesn't make the content theirs
    expect(await check('acme', { jobs: { acme: { ...failed, requester: 'x@adobe.com' } }, content: { acme: [{ name: 'index', ext: 'html' }] } }))
      .toMatchObject({ reason: 'da_folder_exists' });
  });
});
