import {
  describe, it, expect, vi, afterEach, beforeEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import { currentPartners, resetPartnersCache } from '../partners.js';
import { resetTemplatesCache } from '../templates.js';
import worker, { BROWSE_COMMENT, leftPartners, takeBackAccess } from '../index.js';

const JANE = 'jane@gmail.com';
const BOB = 'bob@partnerco.com';
const env = { ORG: 'scdemos', PUBLIC_ACCESS: 'partners' };
const OLD_COMMENT = 'CloneIt: people outside Adobe who cloned this template can browse it (read only)';
const row = (path, groups, extra = {}) => ({
  path, groups, actions: 'read', comments: BROWSE_COMMENT, ...extra,
});
const sheet = (...partners) => ({ total: partners.length, data: partners.map((partner) => ({ partner, note: '' })) });
const json = (body) => new Response(JSON.stringify(body));

/** DA and the Admin API with one DA template (demo) and one Helix 6 template (hx); `fail` answers a call first. */
function fakeAdmin({
  partners = sheet(BOB), rows = [], view = ['*@adobe.com'], registry = [], fail = () => null,
} = {}) {
  const aem = {
    calls: [],
    partners,
    fail,
    org: { ':type': 'multi-sheet', data: { data: [{ key: 'x' }] }, permissions: { ':colWidths': [1], total: rows.length, data: rows } },
    role: { admin: ['lead@adobe.com'], author: ['team@adobe.com', JANE], view },
  };
  aem.writes = () => aem.calls.filter((c) => c.includes(' POST '));
  aem.rows = () => aem.org.permissions.data;
  aem.adminFetch = async (kind, path, init = {}) => {
    const call = `${kind} ${init.method || 'GET'} ${path}`;
    aem.calls.push(call);
    const failed = aem.fail(call);
    if (failed) return failed;
    if (call === 'da GET /source/scdemos/demo-registry/partners.json') {
      if (aem.partners instanceof Response) return aem.partners.clone();
      return typeof aem.partners === 'string' ? new Response(aem.partners) : json(aem.partners);
    }
    if (call === 'da GET /source/scdemos/demo-registry/demos.json') return json({ data: registry });
    if (call === 'da GET /config/scdemos/') return json(aem.org);
    if (call === 'da POST /config/scdemos/') {
      aem.org = JSON.parse(init.body.get('config'));
      return new Response('', { status: 201 });
    }
    if (call === 'helix GET /config/scdemos/sites/demo.json') {
      return json({ content: { source: { url: 'https://content.da.live/scdemos/demo/' } }, access: { admin: { role: { view: [JANE] } } } });
    }
    if (call === 'helix GET /config/scdemos/sites/hx.json') return json({ content: { source: { type: 'sourcebus' } }, access: { admin: { role: aem.role } } });
    if (call === 'helix GET /config/scdemos/sites/hx/access/admin/role.json') return json(aem.role);
    if (call === 'helix POST /config/scdemos/sites/hx/access/admin/role.json') {
      aem.role = JSON.parse(init.body);
      return json(aem.role);
    }
    return new Response('', { status: 404 });
  };
  return aem;
}

const noWait = async () => {};
const takeBack = (aem, email, e = env) => takeBackAccess({ email }, e, aem.adminFetch, noWait);
const left = (aem, e = env) => leftPartners(e, aem.adminFetch);

/** The rows and view role after Jane and Bob looked around, next to access that isn't Clone it's to take away. */
const browsed = () => ({
  rows: [
    { path: 'CONFIG', groups: 'ORG/admins', actions: 'write', comments: '' },
    row('/demo/+**', `ORG/readers, ${JANE}`, { comments: '' }),
    row('/demo/CONFIG', `sc@adobe.com,  ${JANE}, ${BOB}`),
    row('/demo/+**', `${JANE}, sc@adobe.com, ${BOB}`),
    row('/hx/CONFIG', JANE),
    row('/hx/+**', `${BOB}, ${JANE}`, { comments: OLD_COMMENT }),
    row('/acme/CONFIG', JANE, { comments: "CloneIt: viewers of sc@adobe.com's demo" }),
    row('/acme/**', JANE, { comments: "CloneIt: viewers of sc@adobe.com's demo" }),
  ],
  view: ['*@adobe.com', 'byhand@agency.com', JANE, BOB],
});

beforeEach(() => {
  resetPartnersCache();
  resetTemplatesCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('currentPartners', () => {
  const read = (partners) => currentPartners(env, fakeAdmin({ partners }).adminFetch);
  it('reads the sheet as it is now, not the copy kept for a minute, blank rows left out', async () => {
    const aem = fakeAdmin({ partners: sheet(JANE, BOB) });
    expect(await currentPartners(env, aem.adminFetch)).toEqual([JANE, BOB]);
    aem.partners = { total: 3, data: [{ partner: ' Bob@PartnerCo.com ' }, { partner: '', note: ' ' }, {}] };
    expect(await currentPartners(env, aem.adminFetch)).toEqual([BOB]);
  });
  it('reads the first sheet of several', async () => {
    expect(await read({ ':names': ['people'], people: sheet(BOB) })).toEqual([BOB]);
  });
  it.each([
    ['no sheet', new Response('', { status: 404 }), 'partners_sheet_missing'],
    ['DA failing', new Response('', { status: 500 }), 'partners_read_failed_500'],
    ['no access', new Response('', { status: 403 }), 'partners_read_failed_403'],
    ['not JSON', '<html>', 'partners_sheet_unreadable'],
    ['nothing at all', '', 'partners_sheet_unreadable'],
    ['not a sheet', { hello: 1 }, 'partners_sheet_unreadable'],
    ['no rows', sheet(), 'partners_sheet_empty'],
    ['only blank rows', { data: [{ partner: '' }, { partner: ' ', note: '' }] }, 'partners_sheet_empty'],
    ['a row that is not a partner', sheet(BOB, 'jane at gmail.com'), 'partners_sheet_invalid_row'],
    ...['jane@gmail.com;', '<jane@gmail.com>', 'mailto:jane@gmail.com', 'jane@gmail.com.', 'jane@gmail.com-', '@gmail.com-', "'jane@gmail.com", 'jane@gmail.com\u200b']
      .map((typo) => [`the typo ${JSON.stringify(typo)}`, sheet(BOB, typo), 'partners_sheet_invalid_row']),
    ['a note without a partner', { data: [{ partner: BOB }, { partner: '', note: 'jane, soon' }] }, 'partners_sheet_invalid_row'],
    ['a row that is no object', { data: [{ partner: BOB }, 'x'] }, 'partners_sheet_invalid_row'],
    ['fewer rows than it says', { total: 3, data: [{ partner: BOB }] }, 'partners_sheet_incomplete'],
  ])('refuses %s', async (what, partners, error) => {
    await expect(read(partners)).rejects.toMatchObject({ message: error, status: 503 });
  });
});

describe('leftPartners', () => {
  it('lists who has template access from Clone it but is no partner anymore, and writes nothing', async () => {
    const aem = fakeAdmin(browsed());
    expect(await left(aem)).toEqual([
      { email: JANE, access: ['/demo/CONFIG', '/demo/+**', '/hx/CONFIG', '/hx/+**', 'hx: view'] },
    ]);
    expect(aem.writes()).toEqual([]);
  });
  it('keeps everyone of a domain on the sheet, and lists them once it is gone', async () => {
    const aem = fakeAdmin({ ...browsed(), partners: sheet('@partnerco.com', JANE) });
    expect(await left(aem)).toEqual([]);
    aem.partners = sheet(JANE);
    expect((await left(aem)).map((p) => p.email)).toEqual([BOB]);
  });
  it('never lists Adobe people, groups, or people Clone it did not add', async () => {
    const aem = fakeAdmin({
      rows: [row('/hx/CONFIG', '*@adobe.com, *@agency.com, ORG/team, ORG/ann@agency.com, sc@adobe.com, @agency.com, a1@techacct.adobe.com, 13A@AdobeOrg')],
      view: ['*@adobe.com', 'byhand@agency.com', '*@agency.com', 'sc@adobe.com', 'a1@techacct.adobe.com'],
    });
    expect(await left(aem)).toEqual([]);
  });
  it('knows a view entry from a clone by the demo registry', async () => {
    const aem = fakeAdmin({ view: ['*@adobe.com', JANE, 'byhand@agency.com'], registry: [{ site: 'x', template: 'hx', requester: 'Jane@Gmail.com', deleted: 'yes' }] });
    expect(await left(aem)).toEqual([{ email: JANE, access: ['hx: view'] }]);
  });
  it.each(['/hx/**', '/hx/CONFIG', '/+**', '/ + **'])('leaves the view role alone for someone another %s row lets read the site too', async (path) => {
    const { rows, view } = browsed();
    const aem = fakeAdmin({ rows: [...rows, row(path, JANE, { comments: "CloneIt: viewers of sc@adobe.com's demo" })], view });
    expect((await left(aem))[0].access).toEqual(['/demo/CONFIG', '/demo/+**', '/hx/CONFIG', '/hx/+**']);
  });
  it.each(['on', 'off'])('takes nothing back from a partner either while PUBLIC_ACCESS is "%s"', async (mode) => {
    const aem = fakeAdmin(browsed());
    await expect(takeBack(aem, BOB, { ...env, PUBLIC_ACCESS: mode })).rejects.toMatchObject({ message: 'partners_sheet_not_used', status: 409 });
    expect(aem.writes()).toEqual([]);
  });
  it.each(['on', 'off', ''])('refuses while PUBLIC_ACCESS is "%s": the sheet does not decide who may come in', async (mode) => {
    const aem = fakeAdmin(browsed());
    await expect(left(aem, { ...env, PUBLIC_ACCESS: mode })).rejects.toMatchObject({ message: 'partners_sheet_not_used', status: 409 });
  });
});

describe('takeBackAccess', () => {
  it("removes the person's own entries and nothing else", async () => {
    const { rows, view } = browsed();
    const aem = fakeAdmin({ rows, view });
    const before = structuredClone(aem.org);
    expect(await takeBack(aem, 'Jane@gmail.com')).toEqual({
      email: JANE, removed: ['/demo/CONFIG', '/demo/+**', '/hx/CONFIG', '/hx/+**', 'hx: view'],
    });
    expect(aem.rows()).toEqual([
      rows[0],
      rows[1],
      { ...rows[2], groups: `sc@adobe.com, ${BOB}` },
      { ...rows[3], groups: `sc@adobe.com, ${BOB}` },
      // rows[4] listed only Jane: a row for nobody goes
      { ...rows[5], groups: BOB },
      rows[6],
      rows[7],
    ]);
    expect(aem.org).toEqual({ ...before, permissions: { ...before.permissions, data: aem.rows(), total: 7, limit: 7 } });
    expect(aem.role).toEqual({ admin: ['lead@adobe.com'], author: ['team@adobe.com', JANE], view: ['*@adobe.com', 'byhand@agency.com', BOB] });
    expect(aem.writes()).toEqual(['helix POST /config/scdemos/sites/hx/access/admin/role.json', 'da POST /config/scdemos/']);
  });
  it('changes nothing for a partner, by email or domain', async () => {
    const aem = fakeAdmin({ ...browsed(), partners: sheet('@partnerco.com') });
    await expect(takeBack(aem, BOB)).rejects.toMatchObject({ message: 'still_a_partner', status: 409 });
    expect(aem.writes()).toEqual([]);
  });
  it.each(['sc@adobe.com', '*@adobe.com', 'byhand@agency.com', 'nobody@agency.com', ''])('has nothing to take back from "%s"', async (email) => {
    const aem = fakeAdmin(browsed());
    expect(await takeBack(aem, email)).toEqual({ email, removed: [] });
    expect(aem.writes()).toEqual([]);
  });
  it.each([
    ['partners sheet missing', { partners: new Response('', { status: 404 }) }],
    ['partners sheet empty', { partners: sheet() }],
    ['partners sheet unreadable', { partners: 'oops' }],
    ['partners sheet with a bad row', { partners: sheet(BOB, 'x') }],
    ['registry down', { fail: (c) => (c.endsWith('/demos.json') ? new Response('', { status: 500 }) : null) }],
    ['permissions sheet down', { fail: (c) => (c === 'da GET /config/scdemos/' ? new Response('', { status: 500 }) : null) }],
    ['permissions sheet empty', { fail: (c) => (c === 'da GET /config/scdemos/' ? json({}) : null) }],
    ['site config gone', { fail: (c) => (c.endsWith('/sites/hx.json') ? new Response('', { status: 404 }) : null) }],
    ['site config gone, and its row edited by hand', { rows: [row('/hx', JANE)], fail: (c) => (c.endsWith('/sites/hx.json') ? new Response('', { status: 404 }) : null) }],
    ['site config down', { fail: (c) => (c.endsWith('/sites/hx.json') ? new Response('', { status: 500 }) : null) }],
  ])('writes nothing with the %s', async (what, broken) => {
    const aem = fakeAdmin({ ...browsed(), ...broken });
    await expect(takeBack(aem, JANE)).rejects.toThrow();
    expect(aem.writes()).toEqual([]);
  });
  it('keeps the rows when the view role could not be changed, and finishes when run again', async () => {
    const aem = fakeAdmin({ ...browsed(), fail: (c) => (c.startsWith('helix POST') ? new Response('', { status: 500 }) : null) });
    await expect(takeBack(aem, JANE)).rejects.toMatchObject({ message: 'template_roles_write_failed_500', status: 502 });
    expect(aem.rows()).toEqual(browsed().rows);
    aem.fail = () => null;
    expect((await takeBack(aem, JANE)).removed).toHaveLength(5);
    expect(await left(aem)).toEqual([]);
  });
  it('still lists the person when the rows could not be changed, and finishes when run again', async () => {
    const aem = fakeAdmin({ ...browsed(), fail: (c) => (c.startsWith('da POST') ? new Response('', { status: 500 }) : null) });
    await expect(takeBack(aem, JANE)).rejects.toMatchObject({ message: 'org_config_write_failed_500', status: 502 });
    expect(aem.role.view).not.toContain(JANE);
    aem.fail = () => null;
    expect(await left(aem)).toEqual([{ email: JANE, access: ['/demo/CONFIG', '/demo/+**', '/hx/CONFIG', '/hx/+**'] }]);
    expect((await takeBack(aem, JANE)).removed).toEqual(['/demo/CONFIG', '/demo/+**', '/hx/CONFIG', '/hx/+**']);
    expect((await takeBack(aem, JANE)).removed).toEqual([]);
  });
  it('is not stopped by a deleted template only the registry names: they are listed again if it comes back', async () => {
    const aem = fakeAdmin({ rows: [row('/demo/+**', JANE)], registry: [{ requester: JANE, template: 'retired' }, { requester: JANE, template: 'hx' }], view: [JANE] });
    expect((await takeBack(aem, JANE)).removed).toEqual(['/demo/+**', 'hx: view']);
    expect([aem.rows(), aem.role.view]).toEqual([[], []]);
  });
  it("keeps someone else's change made while it runs", async () => {
    const aem = fakeAdmin(browsed());
    let reads = 0;
    aem.fail = (c) => {
      // the third read of the permissions sheet is the one right before the write
      if (c === 'da GET /config/scdemos/') reads += 1;
      if (reads === 3 && c === 'da GET /config/scdemos/') aem.org.permissions.data.push(row('/new/**', 'new@adobe.com', { comments: '' }));
      return null;
    };
    await takeBack(aem, JANE);
    expect(aem.rows().at(-1).path).toBe('/new/**');
    expect(aem.rows().some((r) => r.path === '/hx/CONFIG')).toBe(false);
  });
  it('leaves other rows as they are, also an empty one of its own', async () => {
    const aem = fakeAdmin({ rows: [row('/demo/CONFIG', JANE), row('/demo/+**', '')] });
    await takeBack(aem, JANE);
    expect(aem.rows()).toEqual([row('/demo/+**', '')]);
  });
  it('on a branch Preview, only touches test addresses with its prefix', async () => {
    const preview = { ...env, SITE_PREFIX: 'ci-' };
    const aem = fakeAdmin(browsed());
    await expect(takeBack(aem, JANE, preview)).rejects.toMatchObject({ message: 'email_needs_prefix', status: 403 });
    expect(aem.calls).toEqual([]);
    const test = fakeAdmin({ rows: [row('/demo/CONFIG', `${JANE}, ci-jane@gmail.com`)] });
    expect(await takeBack(test, 'ci-jane@gmail.com', preview)).toEqual({ email: 'ci-jane@gmail.com', removed: ['/demo/CONFIG'] });
    expect(test.rows()).toEqual([row('/demo/CONFIG', JANE)]);
  });
});

/* ---------- routes ---------- */

let n = 0;
const token = () => {
  n += 1;
  return `h.${Buffer.from(JSON.stringify({ client_id: 'darkalley', n, for: 'left' })).toString('base64url')}.s`;
};

function stubNetwork(aem, { email = 'lead@adobe.com', actions = '/=read,write' } = {}) {
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email, emailVerified: 'true' });
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u === 'https://admin.da.live/list/scdemos') return new Response('[]', { headers: { 'x-da-actions': actions } });
    if (u.endsWith('/demo-registry/templates.json')) return Response.json({ data: [{ site: 'demo' }] });
    if (u.startsWith('https://admin.da.live')) return aem.adminFetch('da', u.slice('https://admin.da.live'.length), init);
    return aem.adminFetch('helix', u.replace(/^https:\/\/[^/]+/, ''), init);
  });
}

const call = (path, method, extra = {}) => worker.fetch(new Request(`https://w.test${path}`, {
  method, headers: { Origin: 'https://x.test', Authorization: `Bearer ${token()}` },
}), {
  ...env, ALLOWED_ORIGINS: 'https://x.test', ADOBE_CLIENT_ID: 'a', ADOBE_CLIENT_SECRET: 'b', GITHUB_PROVISION_TOKEN: 'gh', ...extra,
});

describe('the /admin/partners routes', () => {
  it('lists people for demo admins, and takes back one person\'s access through the org queue', async () => {
    const aem = fakeAdmin(browsed());
    stubNetwork(aem);
    const list = await call('/admin/partners', 'GET');
    expect(list.status).toBe(200);
    expect((await list.json()).left.map((p) => p.email)).toEqual([JANE]);
    const queue = vi.fn(async () => ({ value: { email: JANE, removed: ['hx: view'] } }));
    const res = await call(`/admin/partners/${encodeURIComponent('Jane@Gmail.com')}`, 'DELETE', { ORG_CONFIG: { getByName: () => ({ takeBack: queue }) } });
    expect(await res.json()).toEqual({ email: JANE, removed: ['hx: view'] });
    expect(queue).toHaveBeenCalledWith({ email: JANE });
  });
  it('are for demo admins only', async () => {
    const aem = fakeAdmin(browsed());
    stubNetwork(aem, { actions: '/=read' });
    for (const [path, method] of [['/admin/partners', 'GET'], [`/admin/partners/${JANE}`, 'DELETE']]) {
      const res = await call(path, method);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('demo_admins_only');
    }
    expect(aem.writes()).toEqual([]);
  });
  it('says why nothing was removed', async () => {
    const aem = fakeAdmin({ ...browsed(), partners: sheet() });
    stubNetwork(aem);
    const res = await call(`/admin/partners/${JANE}`, 'DELETE');
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('partners_sheet_empty');
    expect(aem.writes()).toEqual([]);
  });
});

describe('POST /browse for someone who just left', () => {
  it("doesn't give the access back from the minute-old copy of the sheet", async () => {
    const aem = fakeAdmin({ partners: sheet(JANE, BOB) });
    stubNetwork(aem, { email: JANE });
    expect((await call('/whoami', 'POST')).status).toBe(200);
    aem.partners = sheet(BOB);
    const res = await call('/browse', 'POST');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('user_not_allowed');
    expect(aem.writes()).toEqual([]);
  });
});
