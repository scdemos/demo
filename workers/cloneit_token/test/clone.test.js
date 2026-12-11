import {
  describe, it, expect, vi, afterEach,
} from 'vitest';
import {
  advance, newJob, publicView, failJob, ownerToRecord, checkNameFree, siteNameError, normalizeCustomerUrl,
  buildNewSiteConfig, rewriteDaConfig, rewriteContentRefs, daPathsToApiPaths, redirectSources,
} from '../clone.js';
import worker, { provisionStandalone } from '../index.js';
import { helix5 } from '../platform.js';
import { Buffer } from 'node:buffer';

const ORG = 'scdemos';
const CTX = { org: ORG, template: 'demo', site: 'acme' };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const text = (body, status = 200) => new Response(body, { status });
const file = (name, path) => ({
  name: name.replace(/\.\w+$/, ''), ext: name.split('.').pop(), lastModified: 1, path: `/${ORG}/demo/${path}`,
});
const folder = (name) => ({ name, path: `/${ORG}/demo/${name}` });

/**
 * In-memory DA + Admin API. `tree` maps a template folder ('' = root) to its listing; `sources` holds
 * page bodies by path. Records every call.
 */
function fakeAdmin({
  tree, sources = {}, aemSites = {}, daConfig = '{}', queryYaml = 'indices: {}', bulk = {}, codeReadyAfter = 0,
} = {}) {
  const calls = [];
  const written = { ...sources };
  const versions = {};
  const sites = { ...aemSites };
  const yaml = {};
  let codeChecks = 0;
  let jobN = 0;
  const jobs = {};
  const adminFetch = async (kind, path, init = {}) => {
    const method = init.method || 'GET';
    calls.push(`${kind} ${method} ${path}`);
    if (kind === 'da') {
      let m = /^\/list\/scdemos\/demo(?:\/(.*))?$/.exec(path);
      if (m) {
        const listing = tree[m[1] || ''];
        return listing ? json(listing) : json([], 404);
      }
      m = /^\/list\/scdemos\/([^/]+)$/.exec(path);
      if (m) return json([]);
      m = /^\/copy\/scdemos\/demo\/(.*)$/.exec(path);
      if (m) {
        const dest = init.body.get('destination').replace(`/${ORG}/`, '');
        if (bulk.copyFails?.includes(m[1])) return text('nope', 500);
        written[dest] = sources[`demo/${m[1]}`] ?? '';
        return text('', 200);
      }
      m = /^\/source\/scdemos\/(.*)$/.exec(path);
      if (m) {
        // like DA: every file has a version (ETag) that a conditional write must match
        const version = `"v${versions[m[1]] || 0}"`;
        if (method === 'GET') return m[1] in written ? new Response(written[m[1]], { headers: { ETag: `W/${version}` } }) : text('', 404);
        const h = init.headers || {};
        if ((h['If-Match'] && h['If-Match'] !== version) || (h['If-None-Match'] === '*' && m[1] in written)) return text('', 412);
        written[m[1]] = await init.body.get('data').text();
        versions[m[1]] = (versions[m[1]] || 0) + 1;
        return text('', 201);
      }
      if (path === '/config/scdemos/demo') return text(daConfig);
      if (/^\/config\/scdemos\/acme$/.test(path)) return text('', 201);
    }
    if (kind === 'helix') {
      let m = /^\/config\/scdemos\/sites\/([^/]+)\.json$/.exec(path);
      if (m) {
        if (method === 'GET') return sites[m[1]] ? json(sites[m[1]]) : text('', 404);
        if (method === 'PUT' && sites[m[1]]) return text('', 409);
        sites[m[1]] = JSON.parse(init.body);
        return json(sites[m[1]]);
      }
      m = /^\/config\/scdemos\/sites\/([^/]+)\/content\/query\.yaml$/.exec(path);
      if (m) {
        if (method === 'GET') return m[1] === 'demo' ? text(queryYaml) : text(yaml[m[1]] || '', yaml[m[1]] ? 200 : 404);
        yaml[m[1]] = init.body;
        return text('', 200);
      }
      if (/^\/code\/scdemos\/acme\/main\/\*$/.test(path)) return text('', 202);
      if (path.endsWith('/scripts/aem.js')) {
        codeChecks += 1;
        return text('', codeChecks > codeReadyAfter ? 200 : 404);
      }
      m = /^\/(preview|live)\/scdemos\/acme\/main\/\*$/.exec(path);
      if (m) {
        if (bulk.startFails === m[1]) return text('', 503);
        jobN += 1;
        const name = `job-${jobN}`;
        const { paths } = JSON.parse(init.body);
        jobs[name] = { route: m[1], paths, polls: 0 };
        return json({ job: { name } }, 202);
      }
      m = /^\/job\/scdemos\/acme\/main\/(preview|publish)\/(job-\d+)\/details$/.exec(path);
      if (m) {
        const j = jobs[m[2]];
        j.polls += 1;
        if (j.polls < 2) return json({ state: 'running', progress: { processed: 0, total: j.paths.length } });
        const status = (p) => bulk.status?.(j.route, p, j) ?? 200;
        return json({ state: 'stopped', data: { resources: j.paths.map((p) => ({ path: p, status: status(p) })) } });
      }
    }
    return text(`unexpected ${kind} ${method} ${path}`, 599);
  };
  return {
    adminFetch, calls, written, sites, yaml, jobs,
  };
}

const TREE = {
  '': [
    file('index.html', 'index.html'), folder('en'), folder('drafts'), folder('demo-docs'), folder('media'),
    file('drafts.html', 'drafts.html'), file('nav.html', 'nav.html'),
  ],
  en: [file('index.html', 'en/index.html'), folder('drafts'), file('products.json', 'en/products.json')],
  'en/drafts': [file('x.html', 'en/drafts/x.html')],
  '.index': [file('a.png', '.index/a.png')],
  media: [file('logo.png', 'media/logo.png')],
};
const SOURCES = {
  'demo/index.html': '<img src="https://content.da.live/scdemos/demo/media/logo.png"><a href="https://main--demo--scdemos.aem.live/en/">x</a><a href="https://main--demo--scdemos.aem.network/p">p</a>',
  'demo/en/index.html': '<p>plain</p>',
};
const BASE_CONFIG = {
  version: 2,
  code: {
    owner: ORG, repo: 'demo', source: { type: 'github', url: 'https://github.com/scdemos/demo' },
  },
  sidekick: { project: 'demo', previewHost: 'x', host: 'main--demo--scdemos.aem.live' },
  headers: { '/**': [{ key: 'x', value: 'y' }] },
  robots: { txt: 'User-agent: *\nSitemap: https://demo.bbird.live/sitemap.xml' },
  public: {
    paths: { a: 1 }, xwalk: 1, home: 'https://main--demo--scdemos.aem.page/', mixerConfig: { backends: { adobe_productbus: { host: 'scdemos/demo/' } } },
  },
  access: { admin: { role: { admin: ['a@adobe.com', 'bot@techacct.adobe.com'], author: ['c@techacct.adobe.com'] } } },
};

function deps(admin, over = {}) {
  return {
    org: ORG,
    template: 'demo',
    platform: helix5({ org: ORG, adminFetch: admin.adminFetch }),
    provision: vi.fn(async () => ({
      repoUrl: 'https://github.com/scdemos/acme', repoId: 7, codeSync: { added: true }, steps: ['repository created from template'],
    })),
    grantPermissions: vi.fn(async ({ email }) => ({
      site: 'acme', email, rows: [], added: [], joined: [],
    })),
    sleep: async () => {},
    now: () => Date.parse('2026-12-08T10:00:00Z'),
    ...over,
  };
}

/** Runs the job to the end like CloneJob: one slice at a time, state stored between slices. */
async function runJob(job, d, max = 500) {
  let state = job;
  const delays = [];
  for (let i = 0; i < max; i += 1) {
    const delay = await advance(state, d);
    state = structuredClone(state); // what Durable Object storage keeps
    if (delay === null) return { job: state, delays, slices: i + 1 };
    delays.push(delay);
  }
  throw new Error('job did not end');
}

const start = () => newJob({
  site: 'acme', githubUser: 'octo', customerSite: 'https://acme.com', email: 'sc@adobe.com',
}, Date.parse('2026-12-08T10:00:00Z'));

describe('redirect sources', () => {
  it('reads the source paths of a redirects sheet', () => {
    const one = { data: [{ Source: '/a?x=1#y', Destination: '/b' }, { source: '/c', destination: '' }, { source: 'https://x.com/d', destination: '/e' }, { source: '/a', destination: '/z' }, { destination: '/no-source' }, null] };
    expect(redirectSources(JSON.stringify(one))).toEqual(['/a']);
    const multi = { ':names': ['redirects', 'other'], redirects: { data: [{ source: '/', destination: '/en/' }] }, other: { data: [{ source: '/x', destination: '/y' }] } };
    expect(redirectSources(JSON.stringify(multi))).toEqual(['/']);
    expect(redirectSources('not json')).toEqual([]);
    expect(redirectSources(null)).toEqual([]);
  });
});

describe('input checks', () => {
  it('rejects bad site names', () => {
    expect(siteNameError('', 'demo')).toBe('site_required');
    expect(siteNameError('Acme', 'demo')).toBe('invalid_site_name');
    expect(siteNameError('a'.repeat(51), 'demo')).toBe('invalid_site_name');
    expect(siteNameError('demo', 'demo')).toBe('site_name_is_template');
    expect(siteNameError('admin', 'demo')).toBe('site_name_reserved');
    expect(siteNameError('acme-2', 'demo')).toBe('');
  });
  it('normalizes customer URLs', () => {
    expect(normalizeCustomerUrl('acme.com/en/')).toBe('https://acme.com/en');
    expect(normalizeCustomerUrl('not a url')).toBe('');
    expect(normalizeCustomerUrl('')).toBe('');
  });
});

describe('checkNameFree', () => {
  const run = (aem, da) => checkNameFree('acme', {
    platform: helix5({ org: ORG, adminFetch: async (kind) => (kind === 'helix' ? aem() : da()) }),
  });
  it('passes when AEM has no config and the DA folder is empty', async () => {
    await expect(run(() => text('', 404), () => json([]))).resolves.toBeUndefined();
  });
  it('allows a config from an earlier run of this demo (its own repo)', async () => {
    await expect(run(() => json({ code: { repo: 'acme' } }), () => json([]))).resolves.toBeUndefined();
  });
  it('refuses an existing site', async () => {
    await expect(run(() => json({ code: { repo: 'other' } }), () => json([]))).rejects.toMatchObject({ code: 'site_exists', status: 409 });
  });
  it('refuses an existing DA folder', async () => {
    await expect(run(() => text('', 404), () => json([{ name: 'x' }]))).rejects.toMatchObject({ code: 'da_folder_exists' });
  });
  it('stops when a check fails', async () => {
    await expect(run(() => text('', 500), () => json([]))).rejects.toMatchObject({ code: 'name_check_failed_aem_500' });
    await expect(run(() => text('', 404), () => text('', 401))).rejects.toMatchObject({ code: 'name_check_failed_content_401' });
  });
});

describe('config rewrites', () => {
  it('builds the new site config', () => {
    const contentSource = { type: 'markup', url: 'https://content.da.live/scdemos/acme/' };
    const c = buildNewSiteConfig(BASE_CONFIG, {
      ...CTX, email: 'sc@adobe.com', contentSource, now: new Date(0),
    });
    expect(c.content.source.url).toBe('https://content.da.live/scdemos/acme/');
    expect(c.code).toMatchObject({ owner: ORG, repo: 'acme', source: { url: 'https://github.com/scdemos/acme' } });
    expect(c.sidekick).toEqual({ project: 'demo', host: 'main--acme--scdemos.aem.live' });
    expect(c.robots.txt).toBe('User-agent: *\n');
    expect(c.public.paths).toBeUndefined();
    expect(c.public.xwalk).toBeUndefined();
    expect(c.public.home).toBe('https://main--acme--scdemos.aem.page/');
    expect(c.public.mixerConfig.backends.adobe_productbus.host).toBe('scdemos/demo/');
    // only the requester (and the template's technical accounts): nobody else previews or publishes it unshared
    expect(c.access.admin.role).toEqual({
      admin: ['sc@adobe.com', 'bot@techacct.adobe.com'], author: ['c@techacct.adobe.com'],
    });
  });
  it('rewrites the DA config and makes the requester the only approver', () => {
    const cfg = JSON.stringify({
      library: { data: [{ path: 'https://content.da.live/scdemos/demo/library/blocks.json' }, { path: 'scdemos/demo-registry' }] },
      'publish-workflow-config': { data: [{ pattern: '/*', approvers: 'x@adobe.com' }], total: 1 },
    });
    const out = JSON.parse(rewriteDaConfig(cfg, { ...CTX, email: 'sc@adobe.com' }));
    expect(out.library.data[0].path).toBe('https://content.da.live/scdemos/acme/library/blocks.json');
    expect(out.library.data[1].path).toBe('scdemos/demo-registry');
    expect(out['publish-workflow-config'].data).toEqual([{
      pattern: '/*', approvers: 'sc@adobe.com', cc: '', notifyonreject: 'true',
    }]);
  });
  it('points content links at the new site, except aem.network', () => {
    const bases = { fromBase: 'https://content.da.live/scdemos/demo/', toBase: 'https://content.da.live/scdemos/acme/' };
    expect(rewriteContentRefs(SOURCES['demo/index.html'], { ...CTX, ...bases })).toBe('<img src="https://content.da.live/scdemos/acme/media/logo.png"><a href="https://main--acme--scdemos.aem.live/en/">x</a><a href="https://main--demo--scdemos.aem.network/p">p</a>');
  });
  it('maps DA files to site paths', () => {
    expect(daPathsToApiPaths(['index.html', 'en/index.html', 'en/a.html', 'media/x.png'])).toEqual(['/', '/en/', '/en/a', '/media/x.png']);
  });
});

describe('clone job', () => {
  it('runs every phase and ends with the result', async () => {
    const admin = fakeAdmin({
      tree: TREE, sources: SOURCES, aemSites: { demo: BASE_CONFIG }, daConfig: '{"x":{"data":[]}}', codeReadyAfter: 2,
    });
    const d = deps(admin);
    const { job, delays } = await runJob(start(), d);

    expect(job.status).toBe('done');
    expect(job.percent).toBe(100);
    // top-level drafts and demo-docs are skipped, /en/drafts and hidden attachment folders are copied
    const copied = admin.calls.filter((c) => c.includes('/copy/')).map((c) => c.split('/copy/scdemos/demo/')[1]);
    expect(copied.sort()).toEqual(['.index/a.png', 'en/drafts/x.html', 'en/index.html', 'en/products.json', 'index.html', 'media/logo.png', 'nav.html']);
    expect(admin.written['acme/index.html']).toContain('content.da.live/scdemos/acme/media/logo.png');
    expect(admin.sites.acme.code.repo).toBe('acme');
    expect(admin.yaml.acme).toBe('indices: {}');
    // waited for code sync, 3s apart
    expect(delays.filter((x) => x === 3000)).toHaveLength(2);
    // hidden attachments are previewed, not published
    const published = Object.values(admin.jobs).filter((j) => j.route === 'live').flatMap((j) => j.paths);
    expect(published).not.toContain('/.index/a.png');
    expect(d.grantPermissions).toHaveBeenCalledWith({ site: 'acme', email: 'sc@adobe.com', external: false });
    const registry = JSON.parse(admin.written['demo-registry/demos.json']);
    expect(registry.data).toEqual([{
      date: '2026-12-08T10:00:00.000Z', site: 'acme', template: 'demo', customer: 'https://acme.com', requester: 'sc@adobe.com', repo: 'https://github.com/scdemos/acme',
    }]);
    expect(job.result).toMatchObject({
      site: 'acme',
      previewUrl: 'https://main--acme--scdemos.aem.page/',
      daUrl: 'https://da.live/#/scdemos/acme',
      repoUrl: 'https://github.com/scdemos/acme',
      codeSynced: true,
      daConfigCopied: true,
      queryIndex: { copied: true, verified: true },
      copyFailed: [],
      publish: { previewed: 7, published: 6, failed: [] },
      permissions: { email: 'sc@adobe.com' },
      customerSite: 'https://acme.com',
    });
    expect(job.result.contentPaths).toContain('/en/');
  });

  it("leaves out the paths in the template's skip column, from the template's root", async () => {
    const admin = fakeAdmin({ tree: TREE, aemSites: { demo: BASE_CONFIG } });
    const { job } = await runJob(start(), deps(admin, { skip: ['en/drafts', 'nav', 'drafts/none', 'en/products.json', 'media/logo.png'] }));
    expect(job.status).toBe('done');
    const copied = admin.calls.filter((c) => c.includes('/copy/')).map((c) => c.split('/copy/scdemos/demo/')[1]);
    // drafts and demo-docs are always skipped; the rest by this template's list: a folder, a page (no .html),
    // a sheet and an asset (with their extension)
    expect(copied.sort()).toEqual(['.index/a.png', 'en/index.html', 'index.html']);
  });

  it("previews the redirects sheet's sources too, so its redirects work on preview", async () => {
    const tree = { '': [file('redirects.json', 'redirects.json'), folder('en')], en: [file('index.html', 'en/index.html')] };
    const sheet = { total: 2, data: [{ source: '/', destination: '/en/' }, { source: '/access', destination: 'https://da.live/x' }] };
    const admin = fakeAdmin({ tree, aemSites: { demo: BASE_CONFIG }, sources: { 'demo/redirects.json': JSON.stringify(sheet) } });
    const { job } = await runJob(start(), deps(admin));
    expect(job.status).toBe('done');
    const previewed = Object.values(admin.jobs).filter((j) => j.route === 'preview').flatMap((j) => j.paths);
    expect(previewed).toEqual(['/redirects.json', '/en/', '/', '/access']);
  });

  it('counts a redirect source that previews as 404 as failed: its redirect is not in place', async () => {
    const tree = { '': [file('redirects.json', 'redirects.json'), folder('en')], en: [file('index.html', 'en/index.html')] };
    const sheet = { total: 1, data: [{ source: '/access', destination: 'https://da.live/x' }] };
    const admin = fakeAdmin({
      tree, aemSites: { demo: BASE_CONFIG }, sources: { 'demo/redirects.json': JSON.stringify(sheet) }, bulk: { status: (route, p) => (p === '/access' ? 404 : 200) },
    });
    const { job } = await runJob(start(), deps(admin));
    expect(job.status).toBe('done');
    expect(job.result.publish.failed).toEqual(['preview /access (404)']);
  });

  it('works in small slices and keeps going after a failed file', async () => {
    const many = Array.from({ length: 45 }, (_, i) => file(`p${i}.png`, `p${i}.png`));
    const admin = fakeAdmin({ tree: { '': many }, aemSites: { demo: BASE_CONFIG }, bulk: { copyFails: ['p3.png'] } });
    const { job } = await runJob(start(), deps(admin));
    expect(job.status).toBe('done');
    expect(job.result.copyFailed).toEqual(['p3.png']);
    expect(job.result.contentPaths).toHaveLength(44);
  });

  it('copies 48 files per slice, 8 at a time', async () => {
    const many = Array.from({ length: 100 }, (_, i) => file(`p${i}.png`, `p${i}.png`));
    const admin = fakeAdmin({ tree: { '': many }, aemSites: { demo: BASE_CONFIG } });
    let inFlight = 0;
    let most = 0;
    const slow = async (kind, path, init) => {
      if (!path.startsWith('/copy/')) return admin.adminFetch(kind, path, init);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => { setTimeout(r, 2); });
      inFlight -= 1;
      return admin.adminFetch(kind, path, init);
    };
    const job = start();
    const d = deps(admin, { platform: helix5({ org: ORG, adminFetch: slow }) });
    await advance(job, d); // repo
    await advance(job, d); // config
    await advance(job, d); // list
    await advance(job, d); // copy 1
    expect(job.count).toBe('48 / 100');
    expect(job.recent.at(-1)).toBe('p47.png');
    expect(job.lines).toBeGreaterThanOrEqual(48);
    expect(most).toBe(8);
  });

  it('starts code sync before copying the content', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG } });
    await runJob(start(), deps(admin));
    const sync = admin.calls.indexOf('helix POST /code/scdemos/acme/main/*');
    const firstCopy = admin.calls.findIndex((c) => c.includes('/copy/'));
    expect(sync).toBeGreaterThan(-1);
    expect(sync).toBeLessThan(firstCopy);
    expect(admin.calls.filter((c) => c === 'helix POST /code/scdemos/acme/main/*')).toHaveLength(1);
  });

  it('skips preview and publish when asked to', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG } });
    const job = newJob({
      site: 'acme', githubUser: 'octo', email: 'sc@adobe.com', preview: false,
    });
    const d = deps(admin);
    const { job: done } = await runJob(job, d);
    expect(done.status).toBe('done');
    expect(Object.keys(admin.jobs)).toHaveLength(0);
    expect(done.result.publish).toEqual({ skipped: true });
    expect(done.result.contentPaths).toEqual(['/a']);
    expect(d.grantPermissions).toHaveBeenCalled();
    expect(publicView(done)).toMatchObject({ preview: false, publish: false });
  });

  it('previews without publishing when asked to', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html'), file('b.html', 'b.html')] }, aemSites: { demo: BASE_CONFIG } });
    const job = newJob({
      site: 'acme', githubUser: 'octo', email: 'sc@adobe.com', publish: false,
    });
    const { job: done } = await runJob(job, deps(admin));
    expect(done.status).toBe('done');
    const routes = Object.values(admin.jobs).map((j) => j.route);
    expect(routes).toContain('preview');
    expect(routes).not.toContain('live');
    expect(done.result.publish).toEqual({
      previewed: 2, published: 0, failed: [], publishSkipped: true,
    });
    expect(publicView(done)).toMatchObject({ preview: true, publish: false });
  });

  it('treats a job from before the preview option with publish: false as skipping both', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG } });
    const old = newJob({
      site: 'acme', githubUser: 'octo', email: 'sc@adobe.com', publish: false,
    });
    delete old.preview;
    const { job: done } = await runJob(old, deps(admin));
    expect(Object.keys(admin.jobs)).toHaveLength(0);
    expect(done.result.publish).toEqual({ skipped: true });
  });

  it('previews 5xx failures once more, then publishes what previewed', async () => {
    let tries = 0;
    const admin = fakeAdmin({
      tree: { '': [file('a.html', 'a.html'), file('b.html', 'b.html')] },
      aemSites: { demo: BASE_CONFIG },
      bulk: {
        status: (route, p) => {
          if (route === 'preview' && p === '/a') { tries += 1; return tries === 1 ? 503 : 200; }
          if (route === 'preview' && p === '/b') return 404;
          return 200;
        },
      },
    });
    const { job } = await runJob(start(), deps(admin));
    expect(job.result.publish).toEqual({ previewed: 1, published: 1, failed: ['preview /b (404)'] });
  });

  it('keeps going when bulk publish fails as a whole', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG }, bulk: { startFails: 'preview' } });
    const { job } = await runJob(start(), deps(admin));
    expect(job.status).toBe('done');
    expect(job.result.publish).toEqual({ error: 'preview: 503' });
  });

  it('records permission failures in the result', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG } });
    const d = deps(admin, { grantPermissions: async () => { throw new Error('not_demo_requester'); } });
    const { job } = await runJob(start(), d);
    expect(job.result.permissions).toEqual({ error: 'not_demo_requester' });
  });

  it('resumes a demo repo from an earlier run', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG } });
    const provision = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('repo_exists'), { status: 409 }))
      .mockResolvedValueOnce({ codeSync: { added: true }, steps: [] });
    const { job } = await runJob(start(), deps(admin, { provision }));
    expect(provision).toHaveBeenLastCalledWith(expect.objectContaining({ resume: true }));
    expect(job.status).toBe('done');
  });

  it('records who may delete the demo only once this clone created its repo', async () => {
    const admin = fakeAdmin({ tree: TREE, aemSites: { demo: BASE_CONFIG } });
    const job = start();
    expect(ownerToRecord(job)).toBe(null);
    await advance(job, deps(admin));
    expect(ownerToRecord(job)).toEqual({ email: 'sc@adobe.com', repoId: 7 });
    expect(publicView(job)).not.toHaveProperty('repoCreated');
  });

  it('records the owner even when Code Sync then fails', async () => {
    const admin = fakeAdmin({ tree: TREE, aemSites: { demo: BASE_CONFIG } });
    const job = start();
    const provision = async () => ({ repoId: 7, codeSync: { added: false, reason: 'x' }, steps: [] });
    await advance(job, deps(admin, { provision })).catch((e) => failJob(job, e));
    expect(job.status).toBe('failed');
    expect(ownerToRecord(job)).toEqual({ email: 'sc@adobe.com', repoId: 7 });
  });

  it("doesn't make a caller the owner of a repo it was refused or only resumed", async () => {
    const admin = fakeAdmin({ tree: TREE, aemSites: { demo: BASE_CONFIG } });
    const refused = start();
    const owned = async () => { throw Object.assign(new Error('repo_owned_by_someone_else'), { status: 409 }); };
    await advance(refused, deps(admin, { provision: owned })).catch((e) => failJob(refused, e));
    expect(ownerToRecord(refused)).toBe(null);
    // resuming trusts the repo description, which repo maintainers can edit
    const resumed = start();
    const provision = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('repo_exists'), { status: 409 }))
      .mockResolvedValueOnce({ repoId: 7, codeSync: { added: true }, steps: [] });
    await advance(resumed, deps(admin, { provision }));
    expect(ownerToRecord(resumed)).toBe(null);
  });

  it('stops for good when Code Sync was not added', async () => {
    const admin = fakeAdmin({ tree: TREE, aemSites: { demo: BASE_CONFIG } });
    const provision = async () => ({ codeSync: { added: false, reason: 'code_sync_add_failed_403' }, steps: [] });
    const job = start();
    const err = await advance(job, deps(admin, { provision })).catch((e) => e);
    expect(err).toMatchObject({ code: 'code_sync_not_added', final: true });
    failJob(job, err);
    expect(publicView(job)).toMatchObject({ status: 'failed', error: 'code_sync_not_added', details: { reason: 'code_sync_add_failed_403', phase: 'repo' } });
  });

  it('fails when the template has no content', async () => {
    const admin = fakeAdmin({ tree: { '': [] }, aemSites: { demo: BASE_CONFIG } });
    const job = start();
    const d = deps(admin);
    await advance(job, d); // repo
    await advance(job, d); // config
    await expect(advance(job, d)).rejects.toMatchObject({ code: 'no_content' });
  });

  it('shows callers no working lists', async () => {
    const admin = fakeAdmin({ tree: TREE, aemSites: { demo: BASE_CONFIG } });
    const job = start();
    const d = deps(admin);
    while (job.phase !== 'copy') await advance(job, d); // repo, config, list (a folder level per slice)
    const view = publicView(job);
    expect(view).not.toHaveProperty('copy');
    expect(view).not.toHaveProperty('githubUser');
    expect(view).not.toHaveProperty('result');
    expect(view).toMatchObject({ site: 'acme', status: 'running', phase: 'copy', requester: 'sc@adobe.com' });
  });
});

// a DA template's clone, call by call: the Helix 6 platform leaves it as it was
describe('clone job of a DA template', () => {
  const one = () => fakeAdmin({ tree: { '': [file('a.html', 'a.html')] }, aemSites: { demo: BASE_CONFIG } });
  const configCalls = (admin) => admin.calls.filter((c) => c.endsWith('/config/scdemos/sites/acme.json'));

  it('makes these calls, in this order, and ends with this result', async () => {
    const admin = one();
    const { job, delays } = await runJob(start(), deps(admin));
    expect(admin.calls).toEqual([
      'da GET /config/scdemos/demo',
      'da POST /config/scdemos/acme',
      'helix GET /config/scdemos/sites/demo.json',
      'helix PUT /config/scdemos/sites/acme.json',
      'helix GET /config/scdemos/sites/demo/content/query.yaml',
      'helix PUT /config/scdemos/sites/acme/content/query.yaml',
      'helix GET /config/scdemos/sites/acme/content/query.yaml',
      'helix POST /code/scdemos/acme/main/*',
      'da GET /list/scdemos/demo',
      'da GET /list/scdemos/demo/.a',
      'da POST /copy/scdemos/demo/a.html',
      'da GET /source/scdemos/acme/a.html',
      'helix GET /code/scdemos/acme/main/scripts/aem.js',
      'helix POST /preview/scdemos/acme/main/*',
      'helix GET /job/scdemos/acme/main/preview/job-1/details',
      'helix GET /job/scdemos/acme/main/preview/job-1/details',
      'helix POST /live/scdemos/acme/main/*',
      'helix GET /job/scdemos/acme/main/publish/job-2/details',
      'helix GET /job/scdemos/acme/main/publish/job-2/details',
      'da GET /source/scdemos/demo-registry/demos.json',
      'da POST /source/scdemos/demo-registry/demos.json',
    ]);
    expect(delays).toEqual([0, 0, 0, 0, 0, 0, 2000, 2000, 0, 2000, 2000, 0, 0]);
    expect(job.recent).toEqual(['GitHub: repository created from template', 'a.html', 'Previewing in bulk (one AEM job)', 'Publishing in bulk (one AEM job)']);
    expect(job.result).toEqual({
      site: 'acme',
      previewUrl: 'https://main--acme--scdemos.aem.page/',
      liveUrl: 'https://main--acme--scdemos.aem.live/',
      daUrl: 'https://da.live/#/scdemos/acme',
      repoUrl: 'https://github.com/scdemos/acme',
      customerSite: 'https://acme.com',
      daConfigCopied: true,
      queryIndex: {
        copied: true, verified: true, skippedNoBaseline: false, error: null,
      },
      copyFailed: [],
      contentPaths: ['/a'],
      codeSynced: true,
      publish: { previewed: 1, published: 1, failed: [] },
      permissions: {
        site: 'acme', email: 'sc@adobe.com', rows: [], added: [], joined: [],
      },
    });
  });

  it("never reads the new site's config back, so an error or a URL without its slash there changes nothing", async () => {
    const admin = one();
    const failing = async (kind, path, init = {}) => {
      const res = await admin.adminFetch(kind, path, init);
      return path === '/config/scdemos/sites/acme.json' && !init.method ? text('', 503) : res;
    };
    expect((await runJob(start(), deps(admin, { platform: helix5({ org: ORG, adminFetch: failing }) }))).job.status).toBe('done');
    expect(configCalls(admin)).toEqual(['helix PUT /config/scdemos/sites/acme.json']);

    const other = one();
    const noSlash = async (kind, path, init = {}) => {
      const res = await other.adminFetch(kind, path, init);
      if (path !== '/config/scdemos/sites/acme.json' || init.method || !res.ok) return res;
      const config = await res.json();
      return json({ ...config, content: { source: { type: 'markup', url: 'https://content.da.live/scdemos/acme' } } });
    };
    expect((await runJob(start(), deps(other, { platform: helix5({ org: ORG, adminFetch: noSlash }) }))).job.status).toBe('done');
    expect(configCalls(other)).toEqual(['helix PUT /config/scdemos/sites/acme.json']);
  });

  it("leaves the template's editor config and content overlay out, and the result says nothing of them", async () => {
    const admin = fakeAdmin({
      tree: { '': [file('a.html', 'a.html')] },
      aemSites: {
        demo: {
          ...BASE_CONFIG,
          content: {
            source: { type: 'markup', url: 'https://content.da.live/scdemos/demo/' },
            overlay: { url: 'https://json2html.adobeaem.workers.dev/scdemos/demo/main', type: 'markup' },
          },
          editor: { da: { 'publish-workflow-config': [{ approvers: 'boss@adobe.com' }] } },
        },
      },
    });
    const { job } = await runJob(start(), deps(admin));
    expect(admin.sites.acme).toEqual({
      version: 2,
      name: 'acme',
      created: '2026-12-08T10:00:00.000Z',
      lastModified: '2026-12-08T10:00:00.000Z',
      content: { source: { type: 'markup', url: 'https://content.da.live/scdemos/acme/' } },
      code: { owner: ORG, repo: 'acme', source: { type: 'github', url: 'https://github.com/scdemos/acme' } },
      sidekick: { project: 'demo', host: 'main--acme--scdemos.aem.live' },
      headers: { '/**': [{ key: 'x', value: 'y' }] },
      robots: { txt: 'User-agent: *\n' },
      public: { home: 'https://main--acme--scdemos.aem.page/', mixerConfig: { backends: { adobe_productbus: { host: 'scdemos/demo/' } } } },
      // only the requester (and the template's technical accounts): nobody else previews or publishes it unshared
      access: {
        admin: {
          role: {
            admin: ['sc@adobe.com', 'bot@techacct.adobe.com'], author: ['c@techacct.adobe.com'],
          },
        },
      },
    });
    expect(job.result).not.toHaveProperty('overlaySkipped');
  });

  it('writes the site config once, even when AEM Code Sync replaces it with its default', async () => {
    const admin = one();
    const codeSyncDefault = { code: { owner: ORG, repo: 'acme' }, content: { source: { type: 'markup', url: 'https://content.da.live/scdemos/acme/' } } };
    // like AEM Code Sync for a new repo: its default config replaces the clone's when the code sync starts
    const adminFetch = async (kind, path, init) => {
      if (path === '/code/scdemos/acme/main/*') admin.sites.acme = codeSyncDefault;
      return admin.adminFetch(kind, path, init);
    };
    const { job } = await runJob(start(), deps(admin, { platform: helix5({ org: ORG, adminFetch }) }));
    expect(job.status).toBe('done');
    expect(configCalls(admin)).toEqual(['helix PUT /config/scdemos/sites/acme.json']);
    expect(admin.sites.acme).toEqual(codeSyncDefault);
  });

  it('counts a file DA fails to copy as failed, without waiting to copy it again', async () => {
    const admin = fakeAdmin({ tree: { '': [file('a.html', 'a.html'), file('b.html', 'b.html')] }, aemSites: { demo: BASE_CONFIG }, bulk: { copyFails: ['b.html'] } });
    const { job, delays } = await runJob(start(), deps(admin));
    expect(job.status).toBe('done');
    expect(job.result.copyFailed).toEqual(['b.html']);
    expect(admin.calls.filter((c) => c === 'da POST /copy/scdemos/demo/b.html')).toHaveLength(1);
    expect(delays.filter((x) => x > 3000)).toEqual([]);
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
        if (jobs[name]?.status === 'running') return { conflict: true, job: jobs[name] };
        jobs[name] = publicView(newJob(input));
        return { job: jobs[name] };
      },
    }),
  };
}

function routeEnv(over = {}) {
  return {
    ALLOWED_ORIGINS: 'https://x.test',
    ADOBE_CLIENT_ID: 'a',
    ADOBE_CLIENT_SECRET: 'b',
    ORG,
    GITHUB_PROVISION_TOKEN: 'gh',
    GITHUB_TEAM: 'sc-team',
    CLONE_JOB: fakeDo(),
    ...over,
  };
}

/** IMS (email per token), GitHub team membership, Admin API and DA name checks. */
function stubNetwork({
  emails = {}, member = true, aem = 404, daItems = [],
} = {}) {
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    const auth = init.headers?.Authorization || '';
    if (u.includes('/ims/validate_token')) return json({ valid: true });
    if (u.includes('/ims/profile')) return json({ email: emails[auth.slice(7)] || 'sc@adobe.com' });
    if (u.includes('/ims/token')) return json({ access_token: 'tech', expires_in: 3600 });
    if (u.endsWith('/source/scdemos/demo-registry/templates.json')) return Response.json({ data: [{ site: 'demo', title: 'Demo' }] });
    if (u.includes('/teams/sc-team/memberships/')) return member ? json({ state: 'active' }) : json({}, 404);
    if (u.startsWith('https://admin.hlx.page/config/')) return aem === 404 ? text('', 404) : json({ code: { repo: 'other' } });
    if (u.startsWith('https://admin.da.live/list/')) return json(daItems);
    return text(`unexpected ${u}`, 599);
  });
}

const call = (env, path, {
  method = 'POST', body, tok = token(1), origin = 'https://x.test',
} = {}) => worker.fetch(new Request(`https://w.test${path}`, {
  method,
  headers: { ...(origin ? { Origin: origin } : {}), ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
}), env);

describe('clone routes', () => {
  afterEach(() => vi.unstubAllGlobals());
  const good = { site: 'acme', githubUser: 'octo', customerSite: 'acme.com' };

  it('starts a clone and returns its status', async () => {
    stubNetwork();
    const env = routeEnv();
    const res = await call(env, '/clones', { body: good });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      site: 'acme', status: 'running', requester: 'sc@adobe.com', customerSite: 'https://acme.com', publish: true,
    });
    const st = await call(env, '/clones/acme', { method: 'GET' });
    expect(st.status).toBe(200);
    expect((await st.json()).phase).toBe('repo');
  });

  it('previews and publishes by default, and takes preview and publish: false', async () => {
    stubNetwork();
    const options = async (extra, site) => {
      const res = await call(routeEnv(), '/clones', { body: { ...good, site, ...extra } });
      expect(res.status).toBe(202);
      const { preview, publish } = await res.json();
      return { preview, publish };
    };
    expect(await options({}, 'acme1')).toEqual({ preview: true, publish: true });
    expect(await options({ publish: false }, 'acme2')).toEqual({ preview: true, publish: false });
    expect(await options({ preview: false }, 'acme3')).toEqual({ preview: false, publish: false });
    expect(await options({ preview: false, publish: false }, 'acme4')).toEqual({ preview: false, publish: false });
  });

  it('checks the input', async () => {
    stubNetwork();
    const env = routeEnv();
    const code = async (body) => (await (await call(env, '/clones', { body })).json()).error;
    expect(await code({ ...good, site: 'demo' })).toBe('site_name_is_template');
    expect(await code({ ...good, site: 'Bad Name' })).toBe('invalid_site_name');
    expect(await code({ ...good, site: 'demo-registry-foo' })).toBe('site_name_reserved');
    expect(await code({ ...good, githubUser: '' })).toBe('github_user_required');
    expect(await code({ ...good, customerSite: 'not a url' })).toBe('invalid_customer_site');
    expect(await code({ ...good, publish: 'no' })).toBe('invalid_publish');
    expect(await code({ ...good, preview: 'no' })).toBe('invalid_preview');
    expect(await code({ ...good, preview: false, publish: true })).toBe('publish_needs_preview');
    expect(await code({ ...good, site: 'acme' })).toBeUndefined();
  });

  it('keeps Previews to their prefix', async () => {
    stubNetwork();
    const res = await call(routeEnv({ SITE_PREFIX: 'ci-' }), '/clones', { body: good });
    expect((await res.json()).error).toBe('site_name_needs_prefix');
  });

  it('refuses GitHub users outside the team', async () => {
    stubNetwork({ member: false });
    const res = await call(routeEnv(), '/clones', { body: good });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('github_user_not_in_team_sc-team');
    // other apps can send the person to sign up
    expect(body.signUpUrl).toBe('https://da.live/app/scdemos/demo/tools/access/access');
  });

  it('refuses a taken name', async () => {
    stubNetwork({ aem: 200 });
    const res = await call(routeEnv(), '/clones', { body: good });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('site_exists');
  });

  it('refuses a second clone of the same name while one runs', async () => {
    stubNetwork();
    const env = routeEnv();
    await call(env, '/clones', { body: good });
    const res = await call(env, '/clones', { body: good });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('clone_in_progress');
  });

  it("shows the requester their finished demo again instead of an error", async () => {
    stubNetwork({ aem: 200, daItems: [{ name: 'index', ext: 'html' }] });
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'done', phase: 'done', requester: 'sc@adobe.com', result: { site: 'acme' },
    };
    const res = await call(env, '/clones', { body: good });
    expect(res.status).toBe(200);
    expect((await res.json()).result).toEqual({ site: 'acme' });
  });

  it("frees a deleted demo's name for anyone", async () => {
    stubNetwork({ emails: { [token(2)]: 'other@adobe.com' } });
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'done', phase: 'done', requester: 'sc@adobe.com', result: {},
    };
    const res = await call(env, '/clones', { body: good, tok: token(2) });
    expect(res.status).toBe(202);
    expect((await res.json()).requester).toBe('other@adobe.com');
  });

  it("doesn't hand someone else's finished demo to another requester", async () => {
    stubNetwork({ aem: 200, emails: { [token(2)]: 'other@adobe.com' } });
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'done', phase: 'done', requester: 'sc@adobe.com', result: { site: 'acme' },
    };
    const res = await call(env, '/clones', { body: good, tok: token(2) });
    expect(await res.json()).toEqual({ error: 'site_exists', source: 'cloneit-worker' });
  });

  it("lets the requester run their failed clone again over the content it copied", async () => {
    stubNetwork({ daItems: [{ name: 'index', ext: 'html' }] });
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'failed', phase: 'config', requester: 'sc@adobe.com', error: 'x',
    };
    expect((await call(env, '/clones', { body: good })).status).toBe(202);
  });

  it('refuses existing content when the earlier run failed before copying', async () => {
    stubNetwork({ daItems: [{ name: 'index', ext: 'html' }] });
    const env = routeEnv();
    env.CLONE_JOB.jobs.acme = {
      status: 'failed', phase: 'repo', requester: 'sc@adobe.com', error: 'x',
    };
    expect((await (await call(env, '/clones', { body: good })).json()).error).toBe('da_folder_exists');
  });

  it('still refuses a DA folder that no clone of the caller made', async () => {
    stubNetwork({ daItems: [{ name: 'index', ext: 'html' }] });
    const res = await call(routeEnv(), '/clones', { body: good });
    expect((await res.json()).error).toBe('da_folder_exists');
  });

  it("doesn't show someone else's running clone in a conflict", async () => {
    stubNetwork({ emails: { [token(4)]: 'other@adobe.com' } });
    const env = routeEnv();
    await call(env, '/clones', { body: good });
    const theirs = await (await call(env, '/clones', { body: good, tok: token(4) })).json();
    expect(theirs).toEqual({ error: 'clone_in_progress', source: 'cloneit-worker' });
    const mine = await (await call(env, '/clones', { body: good })).json();
    expect(mine.job.requester).toBe('sc@adobe.com');
  });

  it("doesn't show someone else's job that started between the checks", async () => {
    stubNetwork();
    const env = routeEnv();
    // the caller's own earlier delete is done; someone else starts a clone just before the caller's start
    env.CLONE_JOB.jobs.acme = { status: 'done', action: 'delete', requester: 'sc@adobe.com' };
    const { getByName } = env.CLONE_JOB;
    env.CLONE_JOB.getByName = (name) => ({
      ...getByName(name),
      start: async () => ({ conflict: true, job: { status: 'running', action: 'clone', requester: 'other@adobe.com' } }),
    });
    const res = await call(env, '/clones', { body: good });
    expect(await res.json()).toEqual({ error: 'clone_in_progress', source: 'cloneit-worker' });
  });

  it('shows a clone only to its requester', async () => {
    stubNetwork({ emails: { [token(3)]: 'other@adobe.com' } });
    const env = routeEnv();
    await call(env, '/clones', { body: good });
    expect((await call(env, '/clones/acme', { method: 'GET', tok: token(3) })).status).toBe(404);
    expect((await call(env, '/clones/nope', { method: 'GET' })).status).toBe(404);
  });

  it('lets servers call with a token and no Origin, never without a token', async () => {
    stubNetwork();
    const env = routeEnv();
    expect((await call(env, '/clones', { body: good, origin: null })).status).toBe(202);
    expect((await call(env, '/clones/acme', { method: 'GET', origin: null, tok: null })).status).toBe(403);
    // no token: nothing, with or without an Origin
    expect((await call(env, '/', { origin: null, tok: null })).status).toBe(403);
    expect((await call(env, '/clones', { body: good, origin: 'https://evil.test' })).status).toBe(403);
  });

  it('allows GET in CORS', async () => {
    const res = await worker.fetch(new Request('https://w.test/clones/acme', { method: 'OPTIONS', headers: { Origin: 'https://x.test' } }), routeEnv());
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET');
  });
});

describe('provisionStandalone', () => {
  const env = {
    ORG, GITHUB_TEAM: 'sc-team', CODE_SYNC_INSTALLATION_ID: '1',
  };
  /** GitHub with one repo (or none); `readyAfter` ref checks fail before main exists. */
  function fakeGh({ repo = null, topics = [], readyAfter = 0 } = {}) {
    const calls = [];
    let refChecks = 0;
    let state = repo;
    let tags = topics;
    const gh = async (path, init = {}) => {
      const method = init.method || 'GET';
      calls.push(`${method} ${path}`);
      const ok = (body = {}, status = 200) => ({ ok: true, status, json: body });
      if (path.includes('/memberships/')) return ok({ state: 'active' });
      if (path === '/repos/scdemos/acme' && method === 'GET') return state ? ok(state) : { ok: false, status: 404, json: null };
      if (path === '/repos/scdemos/acme/topics') {
        if (method === 'PUT') tags = JSON.parse(init.body).names;
        return ok({ names: tags });
      }
      if (path === '/repos/scdemos/demo/generate') {
        state = { id: 7, html_url: 'https://github.com/scdemos/acme', description: JSON.parse(init.body).description };
        return ok(state, 201);
      }
      if (path.endsWith('/git/ref/heads/main')) {
        refChecks += 1;
        return refChecks > readyAfter ? ok({}) : { ok: false, status: 404, json: null };
      }
      return ok({}, 204);
    };
    return { gh, calls };
  }
  const args = {
    site: 'acme', githubUser: 'octo', email: 'sc@adobe.com', resume: true, template: 'demo',
  };

  it("refuses to resume someone else's demo", async () => {
    const { gh, calls } = fakeGh({
      repo: { id: 7, description: 'Customer demo: acme (requested by other@adobe.com)' }, topics: ['customer-demo'],
    });
    await expect(provisionStandalone(args, env, gh, async () => {})).rejects.toMatchObject({ message: 'repo_owned_by_someone_else', status: 409 });
    expect(calls.some((c) => c.includes('/collaborators/'))).toBe(false);
  });

  it('resumes the requester\'s own demo after GitHub took too long to make it', async () => {
    const { gh, calls } = fakeGh({ readyAfter: 25 });
    const first = await provisionStandalone({ ...args, resume: false }, env, gh, async () => {}).catch((e) => e);
    expect(first.message).toBe('repo_not_ready');
    // tagged before waiting for it
    expect(calls.indexOf('PUT /repos/scdemos/acme/topics')).toBeLessThan(calls.indexOf('GET /repos/scdemos/acme/git/ref/heads/main'));
    const second = await provisionStandalone(args, env, gh, async () => {});
    expect(second.steps).toContain('repository exists (resumed)');
    expect(second.codeSync.added).toBe(true);
  });
});
