import {
  describe, it, expect, vi, afterEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import {
  advance, newJob, publicView, checkNameFree, buildNewSiteConfig, rewriteDaConfig,
} from '../clone.js';
import worker, {
  techFetch, grantDemoPermissions, grantBrowse, provisionStandalone, originMatches,
} from '../index.js';
import {
  platformOf, platformFor, helix5, hlx6,
} from '../platform.js';

const ORG = 'scdemos';
const START = Date.parse('2026-12-08T10:00:00Z');
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const text = (body, status = 200, headers = {}) => new Response(body, { status, headers });
const file = (body, type) => ({ body, type });
const pages = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}.html`, file(`<p>${i}</p>`, 'text/html')]));

const HLX6_CONFIG = {
  version: 1,
  content: {
    source: { type: 'sourcebus' },
    contentBusId: 'abc',
    overlay: { url: 'https://json2html.adobeaem.workers.dev/scdemos/demo-hlx6/main', type: 'markup' },
  },
  code: { owner: ORG, repo: 'demo', source: { type: 'github', url: 'https://github.com/scdemos/demo' } },
  access: {
    admin: {
      role: {
        admin: ['lead@adobe.com', 'bot@techacct.adobe.com'],
        author: ['team@adobe.com', 'bot@techacct.adobe.com'],
        publish: ['team@adobe.com'],
        config_admin: ['lead@adobe.com'],
        view: ['*@adobe.com'],
      },
    },
  },
  editor: {
    da: {
      library: [{ title: 'Blocks', path: 'https://main--demo-hlx6--scdemos.aem.page/docs/library/blocks.json' }],
      apps: [{ title: 'Tags', path: 'https://da.live/app/adobe-rnd/aem-apps/tools/apps/tags/tags?org=scdemos&site=demo-hlx6&taxonomy=/x' }],
      'publish-workflow-config': [{ pattern: '/*', approvers: 'x@adobe.com', cc: 'y@adobe.com', notifyonreject: 'true' }],
      data: [{ path: '/scdemos/demo-hlx6/en/app', editor: 'https://da.live/form#' }],
    },
  },
};
// a site whose content is in the Source Bus
const ON_SOURCE_BUS = { content: { source: { type: 'sourcebus' } } };

// the template's Source Bus: drafts, demo-docs and the trash are never copied; .da is
const TEMPLATE_FILES = {
  'index.html': file('<img src="./media_abc.jpg?width=750&format=webp#width=1200"><a href="https://main--demo-hlx6--scdemos.aem.live/en/">x</a><img src="https://main--demo-hlx6--scdemos.aem.page/en/media_def.png"><a href="https://main--demo-hlx6--scdemos.aem.network/p">p</a>', 'text/html;charset=UTF-8'),
  'nav.html': file('<p>nav</p>', 'text/html;charset=UTF-8'),
  'redirects.json': file(JSON.stringify({ data: [{ source: '/old', destination: '/en/' }] }), 'application/json'),
  'en/index.html': file('<img src="./media_123.jpg#width=1600&#x26;height=900">', 'text/html;charset=UTF-8'),
  'en/video.mp4': file(new Uint8Array([1, 2, 3]), 'video/mp4'),
  'en/products.json': file(JSON.stringify({ data: [{ path: 'https://api.aem.live/scdemos/sites/demo-hlx6/source/en/x.json', link: 'https://main--demo-hlx6--scdemos.aem.page/en/' }] }), 'application/json'),
  '.da/translate.json': file('{"data":[]}', 'application/json'),
  'drafts/x.html': file('<p>draft</p>', 'text/html'),
  'demo-docs/a.html': file('<p>doc</p>', 'text/html'),
  '.trash/old.html': file('<p>deleted</p>', 'text/html'),
};

// what AEM Code Sync writes for a new repo: content in DA
const codeSyncDefault = (site) => ({
  content: { source: { type: 'markup', url: `https://content.da.live/${ORG}/${site}/` } },
  code: { owner: ORG, repo: site },
});

/**
 * In-memory Helix 6 API (api), Admin API (helix) and DA (da); records every call. `override` may answer a call first
 * (e.g. a 429). Source Bus writes to a site whose config doesn't use it get a 404, as on AEM. `codeSync`: AEM Code
 * Sync's default config replaces the new site's when the code sync starts ('start') or after that many writes.
 */
function fakeAem({
  files = { 'demo-hlx6': TEMPLATE_FILES }, sites = { 'demo-hlx6': HLX6_CONFIG }, queryYaml = 'indices: {}',
  override = () => null, codeSync = null, daLists = {}, roles = {}, sourcebusNoUrl = false, statusOf = () => 200,
} = {}) {
  const calls = [];
  const store = Object.fromEntries(Object.entries(files).map(([s, f]) => [s, { ...f }]));
  const configs = structuredClone(sites);
  const yaml = {};
  const da = {};
  const jobs = {};
  const roleSheets = structuredClone(roles);
  let jobN = 0;
  let writes = 0;
  const adminFetch = async (kind, path, init = {}) => {
    const method = init.method || 'GET';
    calls.push(`${kind} ${method} ${path}`);
    const hit = await override(kind, method, path, init);
    if (hit) return hit;
    if (kind === 'api') {
      let m = /^\/scdemos\/sites\/([^/]+)\/source\/(.*)$/.exec(path);
      if (m) {
        const [, site, rel] = m;
        const own = store[site];
        if (rel === '' || rel.endsWith('/')) {
          if (!own) return text('', 404, { 'x-error': '[AWS] Not Found' });
          const names = new Map();
          Object.keys(own).filter((p) => p.startsWith(rel)).forEach((p) => {
            const rest = p.slice(rel.length);
            const slash = rest.indexOf('/');
            if (slash >= 0) names.set(rest.slice(0, slash + 1), { name: rest.slice(0, slash + 1), 'content-type': 'application/folder' });
            else names.set(rest, { name: rest, size: 1, 'content-type': own[p].type, 'last-modified': '2026-12-01T10:00:00.000Z' });
          });
          if (!names.size && rel) return text('', 404);
          return json([...names.values()].sort((a, b) => a.name.localeCompare(b.name)), 200, { 'x-ratelimit-rate': '0.500', 'x-ratelimit-limit': '10' });
        }
        if (method === 'GET') return own?.[rel] ? new Response(own[rel].body, { headers: { 'Content-Type': own[rel].type } }) : text('', 404);
        if (method === 'POST') {
          if (configs[site]?.content?.source?.type !== 'sourcebus') return text('', 404);
          store[site] ||= {};
          store[site][rel] = { body: typeof init.body === 'string' ? init.body : new Uint8Array(init.body), type: init.headers['Content-Type'] };
          writes += 1;
          if (writes === codeSync) configs[site] = codeSyncDefault(site);
          return text('', 201);
        }
      }
      m = /^\/scdemos\/sites\/([^/]+)\/(preview|live)\/$/.exec(path);
      if (m && method === 'POST') {
        jobN += 1;
        const topic = m[2] === 'live' ? 'live-publish' : 'preview';
        const name = `job-${jobN}`;
        const body = JSON.parse(init.body);
        jobs[name] = {
          site: m[1], route: m[2], topic, body, paths: body.paths, polls: 0,
        };
        return json({ job: { topic, name, state: 'created' } }, 202);
      }
      m = /^\/scdemos\/sites\/([^/]+)\/jobs\/([^/]+)\/([^/]+)\/details$/.exec(path);
      if (m) {
        const j = jobs[m[3]];
        if (!j || j.topic !== m[2]) return text('', 404);
        j.polls += 1;
        if (j.polls < 2) return json({ topic: j.topic, name: m[3], state: 'running', progress: { processed: 0, total: j.paths.length } });
        return json({
          topic: j.topic, name: m[3], state: 'stopped', progress: { processed: j.paths.length, total: j.paths.length }, data: { resources: j.paths.map((p) => ({ path: p, status: statusOf(j.route, p) })) },
        });
      }
      m = /^\/scdemos\/sites\/([^/]+)\/index\/$/.exec(path);
      if (m && method === 'POST') {
        jobN += 1;
        jobs[`job-${jobN}`] = { site: m[1], route: 'index', body: JSON.parse(init.body) };
        return json({ job: { topic: 'index', name: `job-${jobN}` } }, 202);
      }
    }
    if (kind === 'helix') {
      let m = /^\/config\/scdemos\/sites\/([^/]+)\.json$/.exec(path);
      if (m) {
        if (method === 'GET') return configs[m[1]] ? json(configs[m[1]]) : text('', 404);
        if (method === 'PUT' && configs[m[1]]) return text('', 409);
        configs[m[1]] = JSON.parse(init.body);
        if (sourcebusNoUrl && configs[m[1]].content?.source?.type === 'sourcebus') configs[m[1]].content.source = { type: 'sourcebus' };
        return json(configs[m[1]]);
      }
      m = /^\/config\/scdemos\/sites\/([^/]+)\/access\/admin\/role\.json$/.exec(path);
      if (m) {
        if (method === 'GET') return roleSheets[m[1]] ? json(roleSheets[m[1]]) : text('', 404);
        roleSheets[m[1]] = JSON.parse(init.body);
        return json(roleSheets[m[1]]);
      }
      m = /^\/config\/scdemos\/sites\/([^/]+)\/content\/query\.yaml$/.exec(path);
      if (m) {
        if (method === 'GET') return m[1] === 'demo-hlx6' ? text(queryYaml) : text(yaml[m[1]] || '', yaml[m[1]] ? 200 : 404);
        yaml[m[1]] = init.body;
        return text('', 200);
      }
      m = /^\/code\/scdemos\/([^/]+)\/main\/\*$/.exec(path);
      if (m) {
        if (codeSync === 'start') configs[m[1]] = codeSyncDefault(m[1]);
        return text('', 202);
      }
      if (path.endsWith('/scripts/aem.js')) return text('', 200);
    }
    if (kind === 'da') {
      let m = /^\/source\/scdemos\/(.*)$/.exec(path);
      if (m) {
        if (method === 'GET') return m[1] in da ? new Response(da[m[1]], { headers: { ETag: '"v1"' } }) : text('', 404);
        da[m[1]] = await init.body.get('data').text();
        return text('', 201);
      }
      m = /^\/list\/scdemos\/([^/]+)$/.exec(path);
      if (m) return json(daLists[m[1]] || []);
      if (/^\/config\/scdemos\/[^/]+$/.test(path)) return text('', 404);
    }
    return text(`unexpected ${kind} ${method} ${path}`, 599);
  };
  return {
    adminFetch, calls, store, configs, yaml, da, jobs, roleSheets,
  };
}

/** A Helix 6 platform on a fake AEM, with a frozen clock; `sleeps` records every pause the pacer asked for. */
function platformOn(opts = {}) {
  const aem = fakeAem(opts);
  const sleeps = [];
  const clock = { t: 0 };
  const p = hlx6({
    org: ORG, adminFetch: aem.adminFetch, sleep: async (ms) => { sleeps.push(ms); }, now: () => clock.t,
  });
  return {
    aem, p, sleeps, clock,
  };
}

/** Clone deps for a Helix 6 template on a fake AEM; pauses move the clock on. */
function deps(aem, clock, over = {}) {
  const sleep = async (ms) => { clock.t += ms; };
  const now = () => clock.t;
  return {
    org: ORG,
    template: 'demo-hlx6',
    platform: hlx6({
      org: ORG, adminFetch: aem.adminFetch, sleep, now,
    }),
    provision: vi.fn(async () => ({
      repoUrl: 'https://github.com/scdemos/acme', repoId: 7, codeSync: { added: true }, steps: ['repository created from template'],
    })),
    grantPermissions: vi.fn(async ({ email }) => ({
      site: 'acme', email, joined: ['view'],
    })),
    sleep,
    now,
    ...over,
  };
}

/** Runs the job to the end like CloneJob, one slice at a time; the clock moves on by each slice's delay. */
async function runJob(job, d, clock, max = 3000) {
  let state = job;
  const delays = [];
  for (let i = 0; i < max; i += 1) {
    const delay = await advance(state, d);
    state = structuredClone(state);
    if (delay === null) return { job: state, delays };
    delays.push(delay);
    clock.t += delay;
  }
  throw new Error('job did not end');
}

const start = () => newJob({
  site: 'acme', githubUser: 'octo', customerSite: 'https://acme.com', email: 'sc@adobe.com', template: 'demo-hlx6', platform: 'hlx6', templateRepo: 'demo',
}, START);

/** Clones with a fake AEM made from `opts`; the job, its delays and the fake. */
async function clone(opts) {
  const aem = fakeAem(opts);
  const clock = { t: START };
  const { job, delays } = await runJob(start(), deps(aem, clock), clock);
  return { job, delays, aem };
}

const writtenTo = (aem, site) => aem.calls.filter((c) => c.startsWith(`api POST /scdemos/sites/${site}/source/`)).map((c) => c.split('/source/')[1]);
const configWrites = (aem) => aem.calls.flatMap((c, n) => (/^helix (PUT|POST) \/config\/scdemos\/sites\/acme\.json$/.test(c) ? [n] : []));

describe('choosing the platform', () => {
  it('tells a Helix 6 template by its content source', () => {
    expect(platformOf(HLX6_CONFIG)).toBe('hlx6');
    expect(platformOf({ content: { source: { type: 'markup', url: 'https://api.aem.live/scdemos/sites/x/source' } } })).toBe('hlx6');
    expect(platformOf({ content: { source: { type: 'markup', url: 'https://content.da.live/scdemos/demo/' } } })).toBe('helix5');
  });
  it('is helix5 when the config is missing or says nothing', () => {
    expect(platformOf(null)).toBe('helix5');
    expect(platformOf({})).toBe('helix5');
  });
  it('gives the platform a job asks for, helix5 by default', () => {
    const adminFetch = async () => text('');
    expect(platformFor({ org: ORG, adminFetch }).name).toBe('helix5');
    expect(platformFor({ org: ORG, adminFetch, platform: 'helix5' }).name).toBe('helix5');
    expect(platformFor({ org: ORG, adminFetch, platform: 'hlx6' }).name).toBe('hlx6');
  });
});

describe('hlx6 platform', () => {
  it('lists a Source Bus folder in the shape of a DA listing, without the trash', async () => {
    const { p, aem } = platformOn();
    const root = await p.listContent('demo-hlx6', '');
    expect(aem.calls[0]).toBe('api GET /scdemos/sites/demo-hlx6/source/');
    expect(root).toContainEqual({
      name: 'index', ext: 'html', lastModified: Date.parse('2026-12-01T10:00:00.000Z'), path: '/scdemos/demo-hlx6/index.html',
    });
    expect(root).toContainEqual({ name: 'en', path: '/scdemos/demo-hlx6/en' });
    expect(root).toContainEqual({ name: '.da', path: '/scdemos/demo-hlx6/.da' });
    expect(root.map((x) => x.name)).not.toContain('.trash');
    const en = await p.listContent('demo-hlx6', 'en');
    expect(aem.calls[1]).toBe('api GET /scdemos/sites/demo-hlx6/source/en/');
    expect(en).toContainEqual(expect.objectContaining({ name: 'video', ext: 'mp4', path: '/scdemos/demo-hlx6/en/video.mp4' }));
  });

  it("lists the DA folder of a site the Source Bus doesn't know, and nothing for a missing subfolder", async () => {
    const { p, aem } = platformOn({ daLists: { acme: [{ name: 'index', ext: 'html', lastModified: 1 }] } });
    expect(await p.listContent('acme', '')).toEqual([{ name: 'index', ext: 'html', lastModified: 1 }]);
    expect(aem.calls).toEqual(['api GET /scdemos/sites/acme/source/', 'da GET /list/scdemos/acme']);
    expect(await p.listContent('demo-hlx6', 'nope')).toEqual([]);
  });

  it('throws on any other failed listing', async () => {
    const { p } = platformOn({ override: (kind) => (kind === 'api' ? text('', 403) : null) });
    await expect(p.listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 403 });
  });

  it('copies a page by reading it from the template and writing it to the new site, links rewritten', async () => {
    const { p, aem } = platformOn({ sites: { 'demo-hlx6': HLX6_CONFIG, acme: ON_SOURCE_BUS } });
    expect(await p.copyContent('demo-hlx6', 'index.html', 'acme')).toBe(true);
    expect(aem.calls).toEqual(['api GET /scdemos/sites/demo-hlx6/source/index.html', 'api POST /scdemos/sites/acme/source/index.html']);
    // images keep the template's aem.page host (the new site's Source Bus stores them), without delivery params;
    // other links to the template's hosts move to the new site, aem.network links stay
    expect(aem.store.acme['index.html']).toEqual({
      body: '<img src="https://main--demo-hlx6--scdemos.aem.page/media_abc.jpg#width=1200"><a href="https://main--acme--scdemos.aem.live/en/">x</a><img src="https://main--demo-hlx6--scdemos.aem.page/en/media_def.png"><a href="https://main--demo-hlx6--scdemos.aem.network/p">p</a>',
      type: 'text/html',
    });
    await p.copyContent('demo-hlx6', 'en/index.html', 'acme');
    expect(aem.store.acme['en/index.html'].body).toBe('<img src="https://main--demo-hlx6--scdemos.aem.page/en/media_123.jpg#width=1600&#x26;height=900">');
  });

  it('copies sheets with links to the template moved, and other files as they are', async () => {
    const { p, aem } = platformOn({ sites: { 'demo-hlx6': HLX6_CONFIG, acme: ON_SOURCE_BUS } });
    await p.copyContent('demo-hlx6', 'en/products.json', 'acme');
    expect(JSON.parse(aem.store.acme['en/products.json'].body).data[0]).toEqual({
      path: 'https://api.aem.live/scdemos/sites/acme/source/en/x.json', link: 'https://main--acme--scdemos.aem.page/en/',
    });
    await p.copyContent('demo-hlx6', 'en/video.mp4', 'acme');
    expect(aem.store.acme['en/video.mp4']).toEqual({ body: new Uint8Array([1, 2, 3]), type: 'video/mp4' });
  });

  it('fails a file the template no longer has', async () => {
    const { p } = platformOn({ sites: { 'demo-hlx6': HLX6_CONFIG, acme: ON_SOURCE_BUS } });
    await expect(p.copyContent('demo-hlx6', 'gone.html', 'acme')).rejects.toMatchObject({ upstreamStatus: 404 });
  });

  it("asks to write again shortly while the Source Bus doesn't know the new site yet", async () => {
    const { p } = platformOn();
    await expect(p.copyContent('demo-hlx6', 'nav.html', 'acme')).rejects.toMatchObject({ retryAfter: 5000, notReady: true });
  });

  it('reads and writes files of the site itself', async () => {
    const { p, aem } = platformOn({ sites: { 'demo-hlx6': HLX6_CONFIG, acme: ON_SOURCE_BUS } });
    expect(await p.readContent('demo-hlx6', 'redirects.json')).toContain('/old');
    expect(await p.readContent('demo-hlx6', 'gone.json')).toBe(null);
    await p.writeContent('acme', 'a.html', '<p>a</p>');
    expect(aem.store.acme['a.html']).toEqual({ body: '<p>a</p>', type: 'text/html' });
  });

  it('starts requests to a site 250 ms apart, other sites not held back', async () => {
    const { p, sleeps } = platformOn();
    await Promise.all([p.listContent('demo-hlx6', ''), p.listContent('demo-hlx6', 'en'), p.listContent('demo-hlx6', '.da'), p.siteConfig('demo-hlx6')]);
    expect(sleeps).toEqual([250, 500]);
  });

  it('waits a second before the next request once the site nears its limit', async () => {
    const busy = (kind, method, path) => (kind === 'api' && path.endsWith('/source/') ? json([], 200, { 'x-ratelimit-rate': '7.500', 'x-ratelimit-limit': '10' }) : null);
    const { p, sleeps } = platformOn({ override: busy });
    await p.listContent('demo-hlx6', '');
    await p.listContent('demo-hlx6', 'en');
    expect(sleeps).toEqual([1000]);
  });

  it("answers a 429 with its retry-after and sends nothing more to that site until it's over", async () => {
    const limited = (kind, method, path) => (kind === 'api' && path.endsWith('/source/en/') ? text('', 429, { 'retry-after': '60' }) : null);
    const { p, aem, clock } = platformOn({ override: limited });
    await expect(p.listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 429, retryAfter: 60000 });
    clock.t = 15000;
    await expect(p.listContent('demo-hlx6', '')).rejects.toMatchObject({ retryAfter: 45000 });
    expect(aem.calls).toEqual(['api GET /scdemos/sites/demo-hlx6/source/en/']);
  });

  it('waits a minute after a 429 that names no time, and as long as a 503 says', async () => {
    const { p } = platformOn({ override: (kind, method, path) => (path.endsWith('/source/en/') ? text('', 429) : null) });
    await expect(p.listContent('demo-hlx6', 'en')).rejects.toMatchObject({ retryAfter: 60000 });
    const { p: p2 } = platformOn({ override: (kind, method, path) => (path.endsWith('/source/en/') ? text('', 503, { 'retry-after': '10' }) : null) });
    await expect(p2.listContent('demo-hlx6', 'en')).rejects.toMatchObject({ retryAfter: 10000 });
  });

  it('answers a retry-after of 0 as no wait, not as a failure', async () => {
    const { p } = platformOn({ override: (kind, method, path) => (path.endsWith('/source/en/') ? text('', 429, { 'retry-after': '0' }) : null) });
    await expect(p.listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 429, retryAfter: 0 });
    const { p: p2 } = platformOn({ override: (kind, method, path) => (path.endsWith('/source/en/') ? text('', 503, { 'retry-after': '0' }) : null) });
    const e = await p2.listContent('demo-hlx6', 'en').catch((x) => x);
    expect(e).toMatchObject({ upstreamStatus: 503, retryAfter: 0 });
    expect(e.transient).toBeFalsy();
  });

  it('asks to try again later after a 5xx without retry-after or a network error', async () => {
    const failing = (status) => platformOn({ override: (kind, method, path) => (path.endsWith('/source/en/') ? text('', status) : null) }).p;
    await expect(failing(500).listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 500, transient: true, retryAfter: 5000 });
    await expect(failing(502).listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 502, transient: true, retryAfter: 5000 });
    await expect(failing(503).listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 503, transient: true, retryAfter: 5000 });
    await expect(failing(504).listContent('demo-hlx6', 'en')).rejects.toMatchObject({ upstreamStatus: 504, transient: true, retryAfter: 5000 });
    const { p } = platformOn({ override: (kind, method, path) => { if (path.endsWith('/source/en/')) throw new TypeError('fetch failed'); return null; } });
    await expect(p.listContent('demo-hlx6', 'en')).rejects.toMatchObject({ transient: true, retryAfter: 5000 });
    // the next request to the site isn't held back by it
    await expect(p.listContent('demo-hlx6', '')).resolves.toBeDefined();
  });

  it('previews and publishes in bulk jobs, without paths below dot folders', async () => {
    const { p, aem } = platformOn();
    const name = await p.startBulk('acme', 'preview', ['/', '/en/', '/.da/translate.json']);
    expect(name).toBe('preview/job-1');
    expect(aem.calls).toEqual(['api POST /scdemos/sites/acme/preview/']);
    expect(aem.jobs['job-1'].body).toEqual({ paths: ['/', '/en/'], forceUpdate: true, forceAsync: true });
    expect(await p.bulkJob('acme', 'preview', name)).toEqual({
      done: false, processed: 0, total: 2, resources: [],
    });
    expect(await p.bulkJob('acme', 'preview', name)).toEqual({
      done: true, processed: 2, total: 2, resources: [{ path: '/', status: 200 }, { path: '/en/', status: 200 }],
    });
    expect(aem.calls.at(-1)).toBe('api GET /scdemos/sites/acme/jobs/preview/job-1/details');
    // a publish job reports its own topic
    const live = await p.startBulk('acme', 'publish', ['/']);
    expect(live).toBe('live-publish/job-2');
    expect(aem.calls.at(-1)).toBe('api POST /scdemos/sites/acme/live/');
    await p.bulkJob('acme', 'publish', live);
    expect(aem.calls.at(-1)).toBe('api GET /scdemos/sites/acme/jobs/live-publish/job-2/details');
  });

  it('asks to poll again later after a 5xx on the details, and fails a job that failed', async () => {
    let answer = text('', 502);
    const { p } = platformOn({ override: (kind, method, path) => (path.includes('/jobs/') ? answer : null) });
    await expect(p.bulkJob('acme', 'preview', 'preview/job-1')).rejects.toMatchObject({ transient: true });
    answer = json({ state: 'stopped', error: 'content source failed' });
    await expect(p.bulkJob('acme', 'preview', 'preview/job-1')).rejects.toThrow('content source failed');
    answer = json({ state: 'cancelled' });
    await expect(p.bulkJob('acme', 'preview', 'preview/job-1')).rejects.toThrow('cancelled');
    answer = text('', 404);
    await expect(p.bulkJob('acme', 'preview', 'preview/job-1')).rejects.toThrow('404');
  });

  it('builds the query indexes', async () => {
    const { p, aem } = platformOn();
    await p.buildIndex('acme');
    expect(aem.calls).toEqual(['api POST /scdemos/sites/acme/index/']);
    expect(aem.jobs['job-1'].body).toEqual({ paths: ['/*'], forceAsync: true });
    const { p: p2 } = platformOn({ override: (kind, method, path) => (path.endsWith('/index/') ? text('', 403, { 'x-error': 'no' }) : null) });
    await expect(p2.buildIndex('acme')).rejects.toThrow('index: 403 no');
  });

  it("keeps the site's content in its Source Bus and its editor config in its site config", async () => {
    const { p } = platformOn();
    expect(p.contentSource('acme')).toEqual({ type: 'sourcebus', url: 'https://api.aem.live/scdemos/sites/acme/source' });
    expect(p.contentBase('acme')).toBe('https://api.aem.live/scdemos/sites/acme/source/');
    expect(p.editorUrl('acme')).toBe('https://da.live/#/scdemos/acme');
    expect(await p.contentConfig('demo-hlx6')).toBe('');
    expect(p.listsHiddenFolders).toBe(true);
  });

  it('keeps site configs, the query index, code and the demo registry where helix5 has them', async () => {
    const { p, aem } = platformOn();
    expect(await p.siteConfig('demo-hlx6')).toMatchObject({ code: { repo: 'demo' } });
    await p.readContentVersion('demo-registry', 'demos.json');
    expect(aem.calls).toEqual(['helix GET /config/scdemos/sites/demo-hlx6.json', 'da GET /source/scdemos/demo-registry/demos.json']);
  });
});

describe('Helix 6 clone job', () => {
  it('copies the template through the Source Bus and ends with the result', async () => {
    const { job, aem } = await clone({ codeSync: 'start' });

    expect(job.status).toBe('done');
    // drafts, demo-docs and the trash are left out, .da is copied; no probes for DA's hidden attachment folders
    expect(writtenTo(aem, 'acme').sort()).toEqual(['.da/translate.json', 'en/index.html', 'en/products.json', 'en/video.mp4', 'index.html', 'nav.html', 'redirects.json']);
    const listed = aem.calls.filter((c) => c.startsWith('api GET /scdemos/sites/demo-hlx6/source/') && c.endsWith('/'));
    expect(listed.sort()).toEqual(['api GET /scdemos/sites/demo-hlx6/source/', 'api GET /scdemos/sites/demo-hlx6/source/.da/', 'api GET /scdemos/sites/demo-hlx6/source/en/']);
    // copied once each: no read back and write again
    expect(aem.calls.filter((c) => c === 'api GET /scdemos/sites/acme/source/index.html')).toHaveLength(0);
    expect(aem.store.acme['index.html'].body).toContain('https://main--acme--scdemos.aem.live/en/');

    // AEM Code Sync's default replaced the config when the code sync started: the clone's is back before the copy
    expect(aem.configs.acme.content.source).toEqual({ type: 'sourcebus', url: 'https://api.aem.live/scdemos/sites/acme/source' });
    const codeSync = aem.calls.indexOf('helix POST /code/scdemos/acme/main/*');
    const firstWrite = aem.calls.findIndex((c) => c.startsWith('api POST /scdemos/sites/acme/source/'));
    expect(configWrites(aem).some((n) => n > codeSync && n < firstWrite)).toBe(true);

    // preview without .da, publish what previewed, then build the indexes
    const preview = Object.values(aem.jobs).find((j) => j.route === 'preview');
    expect(preview.paths).not.toContain('/.da/translate.json');
    expect(preview.paths).toEqual(expect.arrayContaining(['/', '/en/', '/en/video.mp4', '/redirects.json', '/old']));
    const live = Object.values(aem.jobs).find((j) => j.route === 'live');
    expect(live.paths).toEqual(expect.arrayContaining(['/', '/en/']));
    expect(aem.calls.indexOf('api POST /scdemos/sites/acme/index/')).toBeGreaterThan(aem.calls.indexOf('api POST /scdemos/sites/acme/live/'));

    // the registry row goes to DA, like every clone's
    expect(JSON.parse(aem.da['demo-registry/demos.json']).data[0]).toMatchObject({ site: 'acme', template: 'demo-hlx6' });
    expect(job.result).toMatchObject({
      daUrl: 'https://da.live/#/scdemos/acme',
      daConfigCopied: true,
      queryIndex: { copied: true, verified: true },
      copyFailed: [],
      publish: { failed: [] },
    });
    expect(job.result.copyStopped).toBeUndefined();
    expect(job.result.queryIndex.buildError).toBeUndefined();
    // the template's overlay (json2html event pages) isn't copied: the result says so
    expect(job.result.overlaySkipped).toBe(true);
    expect(aem.configs.acme.content.overlay).toBeUndefined();
    expect(publicView(job)).toMatchObject({ platform: 'hlx6', template: 'demo-hlx6' });
  });

  it("doesn't count a redirect source without a page as failed: Helix 6 previews it as 404, the sheet makes the redirect", async () => {
    // like the API: a path with no document in the Source Bus previews as 404, redirect or not
    const { job, aem } = await clone({ statusOf: (route, p) => (['/old', '/nav'].includes(p) ? 404 : 200) });
    expect(job.status).toBe('done');
    expect(Object.values(aem.jobs).find((j) => j.route === 'preview').paths).toContain('/old');
    // /nav is a page that failed to preview: still a failure
    expect(job.result.publish.failed).toEqual(['preview /nav (404)']);
    expect(Object.values(aem.jobs).find((j) => j.route === 'live').paths).not.toContain('/old');
  });

  it('records the platform and the template repo in the job, for a run again', () => {
    expect(start()).toMatchObject({ platform: 'hlx6', templateRepo: 'demo' });
    expect(publicView(start())).toMatchObject({ platform: 'hlx6', templateRepo: 'demo' });
    expect(newJob({ site: 'acme' }).platform).toBe('helix5');
  });

  it('writes its site config once when the Admin API keeps a Source Bus source without its URL', async () => {
    const { job, aem } = await clone({ sourcebusNoUrl: true });
    expect(job.status).toBe('done');
    expect(configWrites(aem)).toHaveLength(1);
  });

  it('writes its config again when the Source Bus stops knowing the site during the copy', async () => {
    const { job, aem } = await clone({ files: { 'demo-hlx6': pages(6) }, codeSync: 1 });
    expect(job.status).toBe('done');
    expect(job.result.copyFailed).toEqual([]);
    expect(Object.keys(aem.store.acme)).toHaveLength(6);
    expect(aem.configs.acme.content.source.type).toBe('sourcebus');
  });

  it('says when the indexes could not be built', async () => {
    const { job } = await clone({ override: (kind, method, path) => (path.endsWith('/index/') ? text('', 403, { 'x-error': 'down' }) : null) });
    expect(job.status).toBe('done');
    expect(job.result.queryIndex.buildError).toBe('index: 403 down');
  });

  it('waits for the Source Bus to know the new site before it writes', async () => {
    let early = 3;
    const notYet = (kind, method, path) => {
      if (method !== 'POST' || !path.includes('/sites/acme/source/') || early <= 0) return null;
      early -= 1;
      return text('', 404);
    };
    const { job, delays } = await clone({ override: notYet });
    expect(job.status).toBe('done');
    expect(delays).toContain(5000);
    expect(job.result.copyFailed).toEqual([]);
  });

  it('copies files the API refused for now once its wait is over', async () => {
    let refused = 0;
    const once = (kind, method, path) => {
      if (method !== 'POST' || !path.endsWith('/source/en/index.html') || refused) return null;
      refused += 1;
      return text('', 429, { 'retry-after': '60' });
    };
    const { job, delays, aem } = await clone({ override: once });
    expect(job.status).toBe('done');
    expect(delays).toContain(60000);
    expect(job.result.copyFailed).toEqual([]);
    expect(aem.store.acme['en/index.html']).toBeDefined();
    expect(job.recent).toContain('AEM is busy: waiting 60s');
  });

  it('copies a file again after a 429 with a retry-after of 0', async () => {
    let refused = false;
    const once = (kind, method, path) => {
      if (method !== 'POST' || !path.endsWith('/acme/source/p1.html') || refused) return null;
      refused = true;
      return text('', 429, { 'retry-after': '0' });
    };
    const { job, aem } = await clone({ files: { 'demo-hlx6': pages(3) }, override: once });
    expect(job.status).toBe('done');
    expect(job.result.copyFailed).toEqual([]);
    expect(Object.keys(aem.store.acme).sort()).toEqual(['p0.html', 'p1.html', 'p2.html']);
  });

  it('copies a file again after a 5xx on its read', async () => {
    const seen = new Set();
    const once = (kind, method, path) => {
      if (method !== 'GET' || !/\/demo-hlx6\/source\/p\d+\.html$/.test(path) || seen.has(path)) return null;
      seen.add(path);
      return text('', 502);
    };
    const { job, delays, aem } = await clone({ files: { 'demo-hlx6': pages(10) }, override: once });
    expect(job.status).toBe('done');
    expect(job.result.copyFailed).toEqual([]);
    expect(Object.keys(aem.store.acme)).toHaveLength(10);
    expect(delays).toContain(5000);
  });

  it('waits 5s, 15s, then 30s for a file that keeps failing, and stops the copy after 3 minutes', async () => {
    const { job, delays } = await clone({
      files: { 'demo-hlx6': pages(3) },
      override: (kind, method, path) => (path.endsWith('/demo-hlx6/source/p1.html') ? text('', 503) : null),
    });
    expect(job.status).toBe('done');
    expect(job.result).toMatchObject({ copyStopped: true, copyFailed: ['p1.html'] });
    const waits = delays.filter((d) => d >= 5000);
    expect(waits.slice(0, 4)).toEqual([5000, 15000, 30000, 30000]);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3 * 60 * 1000);
  });

  it('stops copying when the API keeps refusing, and says the demo is incomplete', async () => {
    let writes = 0;
    const tired = (kind, method, path) => {
      if (method !== 'POST' || !path.includes('/sites/acme/source/')) return null;
      writes += 1;
      return writes > 2 ? text('', 429, { 'retry-after': '60' }) : null;
    };
    const { job, delays, aem } = await clone({ override: tired });
    expect(job.status).toBe('done');
    expect(job.result.copyStopped).toBe(true);
    expect(Object.keys(aem.store.acme)).toHaveLength(2);
    expect(job.result.copyFailed).toHaveLength(5);
    // three minutes of waiting, then it goes on with what it copied
    expect(delays.filter((x) => x === 60000)).toHaveLength(3);
  });

  it('waits out a rate limit in any phase, and fails once it has waited too long', async () => {
    let listings = 0;
    const once = (kind, method, path) => {
      if (!path.endsWith('/sites/demo-hlx6/source/en/')) return null;
      listings += 1;
      return listings === 1 ? text('', 429, { 'retry-after': '30' }) : null;
    };
    const { job, delays } = await clone({ override: once });
    expect(job.status).toBe('done');
    expect(delays).toContain(30000);

    const always = (kind, method, path) => (path.endsWith('/sites/demo-hlx6/source/en/') ? text('', 429, { 'retry-after': '60' }) : null);
    await expect(clone({ override: always })).rejects.toMatchObject({ code: 'rate_limited', final: true });
  });

  it('starts the bulk preview again after a 502', async () => {
    let failed = false;
    const once = (kind, method, path) => {
      if (method !== 'POST' || !path.endsWith('/acme/preview/') || failed) return null;
      failed = true;
      return text('', 502);
    };
    const { job, delays } = await clone({ override: once });
    expect(job.status).toBe('done');
    expect(job.result.publish).toMatchObject({ failed: [] });
    expect(job.result.publish.error).toBeUndefined();
    expect(delays).toContain(5000);
  });

  it('waits out a rate limit on the bulk preview, and gives the preview up like any error once it waited too long', async () => {
    let starts = 0;
    const once = (kind, method, path) => {
      if (!path.endsWith('/sites/acme/preview/')) return null;
      starts += 1;
      return starts === 1 ? text('', 429, { 'retry-after': '60' }) : null;
    };
    const { job } = await clone({ override: once });
    expect(job.status).toBe('done');
    expect(job.result.publish.error).toBeUndefined();
    expect(job.result.publish.published).toBeGreaterThan(0);

    const always = (kind, method, path) => (path.endsWith('/sites/acme/preview/') ? text('', 429, { 'retry-after': '60' }) : null);
    const { job: gaveUp } = await clone({ override: always });
    expect(gaveUp.status).toBe('done');
    expect(gaveUp.result.publish.error).toMatch(/rate_limited/);
  });
});

describe('Helix 6 site config', () => {
  const contentSource = { type: 'sourcebus', url: 'https://api.aem.live/scdemos/sites/acme/source' };
  const build = () => buildNewSiteConfig(HLX6_CONFIG, {
    org: ORG, template: 'demo-hlx6', site: 'acme', email: 'sc@adobe.com', contentSource, now: new Date(0),
  });

  it("makes the requester and the template's admins admin of a Helix 6 demo, and no one else editor", () => {
    const c = build();
    expect(c.content.source).toEqual(contentSource);
    expect(c.access.admin.role).toEqual({
      admin: ['sc@adobe.com', 'lead@adobe.com', 'bot@techacct.adobe.com'], author: ['bot@techacct.adobe.com'],
    });
  });

  it("copies the template's editor config, pointed at the new site", () => {
    const { da } = build().editor;
    expect(da.library[0].path).toBe('https://main--acme--scdemos.aem.page/docs/library/blocks.json');
    expect(da.apps[0].path).toBe('https://da.live/app/adobe-rnd/aem-apps/tools/apps/tags/tags?org=scdemos&site=acme&taxonomy=/x');
    expect(da.data[0].path).toBe('/scdemos/acme/en/app');
    expect(da['publish-workflow-config']).toEqual([{
      pattern: '/*', approvers: 'sc@adobe.com', cc: '', notifyonreject: 'true',
    }]);
  });

  it('makes the requester the only approver in a DA config whose sheets are row arrays', () => {
    const out = JSON.parse(rewriteDaConfig(JSON.stringify({ 'publish-workflow-config': [{ pattern: '/*', approvers: 'x@adobe.com' }] }), {
      org: ORG, template: 'demo-hlx6', site: 'acme', email: 'sc@adobe.com',
    }));
    expect(out['publish-workflow-config']).toEqual([{
      pattern: '/*', approvers: 'sc@adobe.com', cc: '', notifyonreject: 'true',
    }]);
  });
});

describe('name check across platforms', () => {
  const run = (platform, config, items = []) => checkNameFree('acme', {
    platform: platform({
      org: ORG,
      adminFetch: async (kind) => {
        if (kind === 'helix') return config ? json(config) : text('', 404);
        if (kind === 'api') return text('', 404);
        return json(items);
      },
      sleep: async () => {},
    }),
  });

  it("never lets a clone into DA take over a Helix 6 demo's config", async () => {
    await expect(run(helix5, { code: { repo: 'acme' }, content: { source: { type: 'sourcebus' } } })).rejects.toMatchObject({ code: 'site_exists', status: 409 });
  });
  it("lets a Helix 6 clone resume over AEM Code Sync's default config", async () => {
    await expect(run(hlx6, codeSyncDefault('acme'))).resolves.toBeUndefined();
  });
  it('stops a Helix 6 clone where a DA demo of that name has content', async () => {
    await expect(run(hlx6, codeSyncDefault('acme'), [{ name: 'index', ext: 'html' }])).rejects.toMatchObject({ code: 'da_folder_exists' });
  });
});

/* ---------- routes ---------- */

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (n) => `h.${b64({ client_id: 'darkalley', n })}.s`;

/** CloneJob stand-in that keeps the input each clone was started with. */
function fakeDo() {
  const jobs = {};
  const inputs = {};
  return {
    jobs,
    inputs,
    getByName: (name) => ({
      status: async () => jobs[name] || null,
      start: async (input) => {
        inputs[name] = input;
        jobs[name] = publicView(newJob(input));
        return { job: jobs[name] };
      },
    }),
  };
}

function routeEnv() {
  return {
    ALLOWED_ORIGINS: 'https://x.test',
    ADOBE_CLIENT_ID: 'a',
    ADOBE_CLIENT_SECRET: 'b',
    ORG,
    GITHUB_PROVISION_TOKEN: 'gh',
    GITHUB_TEAM: 'sc-team',
    CLONE_JOB: fakeDo(),
  };
}

/** IMS, the templates sheet (demo, demo-hlx6), team membership, demo-hlx6's config and free names; records calls. */
function stubNetwork({ templateConfig = () => json(HLX6_CONFIG) } = {}) {
  const seen = [];
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    seen.push({ url: u, headers: init.headers || {} });
    if (u.includes('/ims/validate_token')) return json({ valid: true });
    if (u.includes('/ims/profile')) return json({ email: 'sc@adobe.com' });
    if (u.includes('/ims/token')) return json({ access_token: 'tech', expires_in: 3600 });
    if (u.endsWith('/source/scdemos/demo-registry/templates.json')) return Response.json({ data: [{ site: 'demo', title: 'Demo' }, { site: 'demo-hlx6', title: 'Helix 6 demo' }] });
    if (u.includes('/teams/sc-team/memberships/')) return json({ state: 'active' });
    if (u === 'https://admin.hlx.page/config/scdemos/sites/demo-hlx6.json') return templateConfig();
    if (u.startsWith('https://admin.hlx.page/config/')) return text('', 404);
    if (u.startsWith('https://api.aem.live/scdemos/sites/')) return text('', 404);
    if (u.startsWith('https://admin.da.live/list/')) return json([]);
    return text(`unexpected ${u}`, 599);
  });
  return seen;
}

const call = (env, path, { method = 'POST', body } = {}) => worker.fetch(new Request(`https://w.test${path}`, {
  method,
  headers: { Origin: 'https://x.test', Authorization: `Bearer ${token(1)}` },
  ...(body ? { body: JSON.stringify(body) } : {}),
}), env);

const templateReads = (seen) => seen.filter((s) => s.url === 'https://admin.hlx.page/config/scdemos/sites/demo-hlx6.json');

describe('clone routes on a Helix 6 template', () => {
  afterEach(() => vi.unstubAllGlobals());
  const good = { site: 'acme', githubUser: 'octo', template: 'demo-hlx6' };

  it('clones a Helix 6 template on Helix 6, from the code repo its config names', async () => {
    const seen = stubNetwork();
    const env = routeEnv();
    const res = await call(env, '/clones', { body: good });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ platform: 'hlx6', template: 'demo-hlx6' });
    expect(env.CLONE_JOB.inputs.acme).toMatchObject({ platform: 'hlx6', templateRepo: 'demo' });
    // the name is checked where the clone's content goes: the Source Bus, then the DA folder it doesn't know
    expect(seen.map((s) => s.url)).toContain('https://api.aem.live/scdemos/sites/acme/source/');
  });

  it('clones a template whose config says nothing about Helix 6 as before', async () => {
    stubNetwork({ templateConfig: () => json({ content: { source: { url: 'https://content.da.live/scdemos/demo-hlx6/' } }, code: { owner: ORG, repo: 'demo' } }) });
    const env = routeEnv();
    expect((await call(env, '/clones', { body: good })).status).toBe(202);
    expect(env.CLONE_JOB.inputs.acme).toMatchObject({ platform: 'helix5', templateRepo: '' });
  });

  it('clones a template without a site config as before', async () => {
    stubNetwork({ templateConfig: () => text('', 404) });
    const env = routeEnv();
    expect((await call(env, '/clones', { body: good })).status).toBe(202);
    expect(env.CLONE_JOB.inputs.acme).toMatchObject({ platform: 'helix5', templateRepo: '' });
  });

  it("reads the template's config again once when it couldn't", async () => {
    let n = 0;
    stubNetwork({ templateConfig: () => { n += 1; return n === 1 ? text('', 502) : json(HLX6_CONFIG); } });
    const env = routeEnv();
    expect((await call(env, '/clones', { body: good })).status).toBe(202);
    expect(env.CLONE_JOB.inputs.acme).toMatchObject({ platform: 'hlx6', templateRepo: 'demo' });
  });

  it("doesn't start when the template's config can't be read twice", async () => {
    const seen = stubNetwork({ templateConfig: () => text('', 503) });
    const env = routeEnv();
    const res = await call(env, '/clones', { body: good });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('template_config_read_failed');
    expect(templateReads(seen)).toHaveLength(2);
    expect(env.CLONE_JOB.inputs.acme).toBeUndefined();
  });

  it("runs a requester's failed clone again on the platform and repo it was started with, without reading the template's config", async () => {
    const seen = stubNetwork({ templateConfig: () => text('', 503) });
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'failed', phase: 'copy', requester: 'sc@adobe.com', template: 'demo-hlx6', platform: 'hlx6', templateRepo: 'demo', error: 'x',
    };
    expect((await call(env, '/clones', { body: good })).status).toBe(202);
    expect(env.CLONE_JOB.inputs.acme).toMatchObject({ platform: 'hlx6', templateRepo: 'demo' });
    expect(templateReads(seen)).toHaveLength(0);
  });

  it('runs a failed clone from before platforms again as a DA clone', async () => {
    stubNetwork();
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'failed', phase: 'copy', requester: 'sc@adobe.com', template: 'demo-hlx6', error: 'x',
    };
    expect((await call(env, '/clones', { body: good })).status).toBe(202);
    expect(publicView(newJob(env.CLONE_JOB.inputs.acme))).toMatchObject({ platform: 'helix5', templateRepo: '' });
  });

  it('calls the Helix 6 API with the technical token only as Authorization', async () => {
    const seen = stubNetwork();
    await techFetch(routeEnv())('api', '/scdemos/sites/acme/source/');
    expect(seen.find((s) => s.url === 'https://api.aem.live/scdemos/sites/acme/source/').headers).toEqual({ Authorization: 'Bearer tech' });
  });

  it('calls the Admin API with the technical token only as Authorization', async () => {
    const seen = stubNetwork();
    await techFetch(routeEnv())('helix', '/config/scdemos/sites/acme.json');
    expect(seen.find((s) => s.url === 'https://admin.hlx.page/config/scdemos/sites/acme.json').headers).toEqual({ Authorization: 'Bearer tech' });
  });

  it('lets CloneIt on demo-hlx6 pages call the worker, in production and Previews', () => {
    const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    const [production, previews] = [...toml.matchAll(/^ALLOWED_ORIGINS = "([^"]*)"/gm)].map((m) => ({ ALLOWED_ORIGINS: m[1] }));
    expect(originMatches('https://main--demo-hlx6--scdemos.preview.da.live', production)).toBe(true);
    expect(originMatches('https://clonehx6--demo-hlx6--scdemos.aem.page', production)).toBe(true);
    expect(originMatches('https://main--demo-hlx6--scdemos.aem.live', production)).toBe(true);
    expect(originMatches('https://main--demo-hlx6--scdemos.preview.da.live', previews)).toBe(true);
    expect(originMatches('https://clonehx6--demo-hlx6--scdemos.aem.page', previews)).toBe(true);
    expect(originMatches('https://main--demo-hlx6--scdemos.aem.live', previews)).toBe(true);
    expect(originMatches('https://main--other--scdemos.aem.page', production)).toBe(false);
  });
});

describe("the requester's access to a Helix 6 template", () => {
  const gh = async (path) => {
    if (path.endsWith('/topics')) return { ok: true, status: 200, json: { names: ['customer-demo'] } };
    return { ok: true, status: 200, json: { description: 'Customer demo: acme (requested by sc@adobe.com)' } };
  };
  const grant = (adminFetch) => grantDemoPermissions({
    site: 'acme', email: 'sc@adobe.com', template: 'demo-hlx6', platform: 'hlx6',
  }, { ORG }, { adminFetch, gh }, async () => {});

  it("adds the requester to the template's view role, never to author, publish, config_admin or the DA sheet", async () => {
    const aem = fakeAem({
      roles: {
        'demo-hlx6': {
          admin: ['lead@adobe.com'], author: ['team@adobe.com'], publish: [], config_admin: ['lead@adobe.com'], view: ['rugh@adobe.com'],
        },
      },
    });
    expect(await grant(aem.adminFetch)).toEqual({ site: 'acme', email: 'sc@adobe.com', joined: ['view'] });
    expect(aem.roleSheets['demo-hlx6']).toEqual({
      admin: ['lead@adobe.com'], author: ['team@adobe.com'], publish: [], config_admin: ['lead@adobe.com'], view: ['rugh@adobe.com', 'sc@adobe.com'],
    });
    expect(aem.calls.every((c) => c.includes('/config/scdemos/sites/demo-hlx6/access/admin/role.json'))).toBe(true);
  });

  it('makes the view role when the template has none', async () => {
    const aem = fakeAem({ roles: { 'demo-hlx6': { admin: ['lead@adobe.com'] } } });
    expect((await grant(aem.adminFetch)).joined).toEqual(['view']);
    expect(aem.roleSheets['demo-hlx6']).toEqual({ admin: ['lead@adobe.com'], view: ['sc@adobe.com'] });
  });

  it('changes nothing for a requester the view role names', async () => {
    const aem = fakeAem({ roles: { 'demo-hlx6': { view: ['SC@adobe.com'] } } });
    expect((await grant(aem.adminFetch)).joined).toEqual([]);
    expect(aem.calls).toEqual(['helix GET /config/scdemos/sites/demo-hlx6/access/admin/role.json']);
  });

  it("changes nothing for a requester the view role's *@domain entry takes in (demo-hlx6 has *@adobe.com)", async () => {
    const aem = fakeAem({ roles: { 'demo-hlx6': { author: ['team@adobe.com'], view: ['*@ADOBE.com'] } } });
    expect((await grant(aem.adminFetch)).joined).toEqual([]);
    expect(aem.calls).toEqual(['helix GET /config/scdemos/sites/demo-hlx6/access/admin/role.json']);
  });

  it("says so when the roles can't be read", async () => {
    await expect(grant(async () => text('', 403))).rejects.toMatchObject({ message: 'template_roles_read_failed_403', status: 502 });
  });
});

describe('browsing the templates before cloning (people outside Adobe)', () => {
  /** A fake AEM with a DA template (demo) and a Helix 6 one (demo-hlx6), and the org's DA permissions sheet. */
  function browseAem(over = {}) {
    let org = { ':type': 'multi-sheet', permissions: { total: 0, data: [] } };
    const aem = fakeAem({
      sites: { demo: { content: { source: { url: 'https://content.da.live/scdemos/demo/' } } }, 'demo-hlx6': HLX6_CONFIG },
      roles: { 'demo-hlx6': structuredClone(HLX6_CONFIG.access.admin.role) },
      override: async (kind, method, path, init) => {
        if (kind !== 'da' || path !== '/config/scdemos/') return null;
        if (method === 'GET') return json(org);
        org = JSON.parse(init.body.get('config'));
        return text('', 200);
      },
      ...over,
    });
    return { aem, org: () => org };
  }
  const browse = (aem) => grantBrowse({ email: 'bob@partnerco.com', templates: ['demo', 'demo-hlx6'] }, { ORG }, aem.adminFetch, async () => {});

  it("adds them to every template's read rows, and to a Helix 6 template's view role too, once", async () => {
    const { aem, org } = browseAem();
    expect(await browse(aem)).toEqual({
      email: 'bob@partnerco.com', joined: ['/demo/CONFIG', '/demo/+**', '/demo-hlx6/CONFIG', '/demo-hlx6/+**', 'demo-hlx6: view'],
    });
    expect(aem.roleSheets['demo-hlx6'].view).toEqual(['*@adobe.com', 'bob@partnerco.com']);
    expect(aem.roleSheets['demo-hlx6'].author).toEqual(HLX6_CONFIG.access.admin.role.author);
    // EW still reads a Helix 6 site's comments and library sources through DA, which checks these rows first
    expect(org().permissions.data.map((r) => `${r.path} ${r.groups} ${r.actions}`)).toEqual([
      '/demo/CONFIG bob@partnerco.com read', '/demo/+** bob@partnerco.com read',
      '/demo-hlx6/CONFIG bob@partnerco.com read', '/demo-hlx6/+** bob@partnerco.com read',
    ]);
    expect((await browse(aem)).joined).toEqual([]);
  });

  it("says so when a template's site config can't be read", async () => {
    const { aem } = browseAem({ override: async (kind, method, path) => (path === '/config/scdemos/sites/demo-hlx6.json' ? text('', 503) : null) });
    await expect(browse(aem)).rejects.toMatchObject({ message: 'template_config_read_failed', status: 502 });
  });
});

describe('provisionStandalone for a Helix 6 template', () => {
  it("makes the repo from the code repo the template's config names", async () => {
    const calls = [];
    const gh = async (path, init = {}) => {
      calls.push(`${init.method || 'GET'} ${path}`);
      if (path.includes('/members/')) return { ok: true, status: 204, json: null };
      if (path === '/repos/scdemos/acme' && !init.method) return { ok: false, status: 404, json: null };
      if (path.endsWith('/generate')) return { ok: true, status: 201, json: { id: 7, html_url: 'https://github.com/scdemos/acme' } };
      return { ok: true, status: 200, json: {} };
    };
    await provisionStandalone({
      site: 'acme', githubUser: 'octo', email: 'sc@adobe.com', template: 'demo-hlx6', templateRepo: 'demo',
    }, { ORG, CODE_SYNC_INSTALLATION_ID: '1' }, gh, async () => {});
    expect(calls).toContain('POST /repos/scdemos/demo/generate');
  });
});
