import { describe, it, expect, vi } from 'vitest';
import { Buffer } from 'node:buffer';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const events = [];
const later = (ms) => new Promise((r) => { setTimeout(r, ms); });
vi.mock('../index.js', async (importOriginal) => ({
  ...(await importOriginal()),
  grantDemoPermissions: vi.fn(async ({ site }) => {
    events.push(`grant ${site} start`);
    await later(20);
    if (site === 'broken') throw Object.assign(new Error('org_config_write_failed_500'), { status: 502 });
    events.push(`grant ${site} end`);
    return { site };
  }),
}));
vi.mock('../admin.js', async (importOriginal) => ({
  ...(await importOriginal()),
  removePermissions: vi.fn(async (env, site) => {
    events.push(`remove ${site} start`);
    await later(5);
    events.push(`remove ${site} end`);
    return { removed: [`/${site}/CONFIG`] };
  }),
}));

const { OrgConfig } = await import('../org-config.js');
const { deleteCloneStep } = await import('../admin.js');
const { fromResult } = await import('../queue-result.js');

describe('OrgConfig', () => {
  it('makes one change at a time, in the order they came', async () => {
    events.length = 0;
    const q = new OrgConfig({}, { ORG: 'scdemos' });
    await Promise.all([q.grant({ site: 'a' }), q.remove('b'), q.grant({ site: 'c' })].map((p) => p.then(fromResult)));
    expect(events).toEqual(['grant a start', 'grant a end', 'remove b start', 'remove b end', 'grant c start', 'grant c end']);
  });
  it("goes on after a change that failed, and the caller gets that change's error", async () => {
    events.length = 0;
    const q = new OrgConfig({}, { ORG: 'scdemos' });
    const [broken, next] = await Promise.all([q.grant({ site: 'broken' }), q.remove('b')]);
    // errors come back as data, so their status survives RPC
    expect(broken).toEqual({ error: { message: 'org_config_write_failed_500', status: 502, extra: undefined } });
    expect(() => fromResult(broken)).toThrow(expect.objectContaining({ message: 'org_config_write_failed_500', status: 502 }));
    expect(fromResult(next)).toEqual({ removed: ['/b/CONFIG'] });
  });
});

describe('the /permissions route through the queue', () => {
  it('keeps the status of a refused grant (not 502)', async () => {
    vi.stubGlobal('fetch', async (url) => {
      const u = String(url);
      if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
      if (u.includes('/ims/profile')) return Response.json({ email: 'sc@adobe.com' });
      if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
      if (u.endsWith('/demo-registry/templates.json')) return Response.json({ data: [{ site: 'demo' }] });
      return new Response('', { status: 404 });
    });
    const { default: worker } = await import('../index.js');
    const grant = vi.fn(async () => ({ error: { message: 'not_demo_requester', status: 403 } }));
    const env = {
      ALLOWED_ORIGINS: 'https://x.test', ADOBE_CLIENT_ID: 'a', ADOBE_CLIENT_SECRET: 'b', ORG: 'scdemos', GITHUB_PROVISION_TOKEN: 'gh', ORG_CONFIG: { getByName: () => ({ grant }) },
    };
    const tok = `h.${Buffer.from(JSON.stringify({ client_id: 'darkalley' })).toString('base64url')}.s`;
    const res = await worker.fetch(new Request('https://w.test/permissions', {
      method: 'POST', headers: { Origin: 'https://x.test', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ site: 'acme' }),
    }), env);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('not_demo_requester');
    vi.unstubAllGlobals();
  });
});

describe('the delete step', () => {
  it('removes permissions through the org queue when the worker has it', async () => {
    const remove = vi.fn(async (site) => ({ value: { removed: [`/${site}/**`] } }));
    const env = { ORG: 'scdemos', ORG_CONFIG: { getByName: vi.fn(() => ({ remove })) } };
    const gh = async (path) => (path.endsWith('/topics')
      ? { ok: true, status: 200, json: { names: ['customer-demo'] } }
      : { ok: true, status: 200, json: { id: 1 } });
    const adminFetch = async (kind, path) => {
      if (path.endsWith('templates.json')) return Response.json({ data: [{ site: 'demo' }] });
      if (path === '/config/scdemos/sites/acme.json') return Response.json({ code: { owner: 'scdemos', repo: 'acme' }, content: { source: { url: 'https://content.da.live/scdemos/acme/' } } });
      return new Response('', { status: 404 });
    };
    const r = await deleteCloneStep({ site: 'acme', step: 'permissions' }, env, { gh, adminFetch });
    expect(env.ORG_CONFIG.getByName).toHaveBeenCalledWith('scdemos');
    expect(remove).toHaveBeenCalledWith('acme');
    expect(r).toMatchObject({ step: 'permissions', removed: ['/acme/**'] });
  });
});
