import {
  describe, it, expect, vi, afterEach,
} from 'vitest';
import { Buffer } from 'node:buffer';
import { newDeleteJob, advanceDelete } from '../admin.js';
import { publicView, failJob, newJob } from '../clone.js';
import worker from '../index.js';

const env = { ORG: 'scdemos' };
const demoConfig = { code: { owner: 'scdemos', repo: 'acme' }, content: { source: { url: 'https://content.da.live/scdemos/acme/' } } };
const hlx6DemoConfig = { code: { owner: 'scdemos', repo: 'acme' }, content: { source: { type: 'sourcebus', url: 'https://api.aem.live/scdemos/sites/acme/source' } } };
const orgConfig = {
  permissions: {
    total: 3,
    limit: 3,
    data: [
      { path: 'CONFIG', groups: 'g', actions: 'write' },
      { path: '/acme/CONFIG', groups: 'sc@adobe.com', actions: 'write' },
      { path: '/acme/**', groups: 'sc@adobe.com', actions: 'write' },
    ],
  },
};

const registryRow = {
  date: '2026-12-01T00:00:00.000Z', site: 'acme', template: 'demo', requester: 'sc@adobe.com', repo: 'https://github.com/scdemos/acme',
};

/**
 * GitHub + Admin API + DA for one demo, acme; records what was deleted. `gone` starts it with parts already
 * deleted by hand (repo, site, content); `registry` is its demo registry rows, written only with If-Match.
 */
function fakes({
  failed = 0, contentRounds = 1, gone = [], registry = [registryRow], conflicts = 0, config = demoConfig,
  failedPath = '', stubborn = 0, limited = '', limitedTimes = 1, refused = '', stuck = false,
} = {}) {
  const deleted = [];
  const repo = { id: 1 };
  let repoGone = gone.includes('repo');
  let siteGone = gone.includes('site');
  let contentGone = gone.includes('content');
  let org = JSON.stringify(orgConfig);
  let rounds = contentRounds;
  const reg = { rows: structuredClone(registry), version: 1, conflicts };
  // Helix 6: the demo's Source Bus root, its sheets on preview and live, its bulk jobs' polls, and the call a rate
  // limit refuses (`limitedTimes` times) or the API refuses for good
  const source = new Set(['en/', 'index.html']);
  const sheets = { live: new Set(['/redirects.json', '/metadata.json']), preview: new Set(['/redirects.json', '/metadata.json']) };
  const polls = {};
  let limits = limitedTimes;
  let left = stubborn;
  const gh = async (path, init = {}) => {
    if (path === '/repos/scdemos/acme' && init.method === 'DELETE') { repoGone = true; deleted.push('repo'); return { ok: true, status: 204 }; }
    if (repoGone) return { ok: false, status: 404, json: null };
    if (path === '/repos/scdemos/acme/topics') return { ok: true, status: 200, json: { names: ['customer-demo'] } };
    if (path === '/repos/scdemos/acme') return { ok: true, status: 200, json: { id: repo.id, description: 'Customer demo: acme (requested by sc@adobe.com)' } };
    return { ok: false, status: 404, json: null };
  };
  const adminFetch = async (kind, path, init = {}) => {
    if (path === '/source/scdemos/demo-registry/templates.json') return Response.json({ data: [{ site: 'demo', title: 'Demo' }] });
    const method = init.method || 'GET';
    if (path === '/source/scdemos/demo-registry/demos.json') {
      if (method === 'POST') {
        // someone else wrote it in between (as many times as asked)
        if (reg.conflicts > 0) { reg.conflicts -= 1; reg.version += 1; return new Response('', { status: 412 }); }
        if (init.headers?.['If-Match'] !== `"v${reg.version}"`) return new Response('', { status: 412 });
        reg.rows = JSON.parse(await init.body.get('data').text()).data;
        reg.version += 1;
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify({ data: reg.rows, ':type': 'sheet' }), { headers: { ETag: `W/"v${reg.version}"` } });
    }
    if (path === '/config/scdemos/sites/acme.json') {
      if (method === 'DELETE') { siteGone = true; deleted.push('site'); return new Response(null, { status: 204 }); }
      return siteGone ? new Response('', { status: 404 }) : Response.json(config);
    }
    if (kind === 'da' && path === '/config/scdemos/') {
      if (method === 'POST') { org = init.body.get('config'); deleted.push('permissions'); return new Response(null, { status: 200 }); }
      return new Response(org);
    }
    if (kind === 'da' && path === '/source/scdemos/acme' && method === 'DELETE') {
      if (contentGone) return new Response(null, { status: 404 });
      rounds -= 1;
      if (rounds > 0) return new Response(null, { status: 206 });
      deleted.push('content');
      contentGone = true;
      return new Response(null, { status: 204 });
    }
    if (path.endsWith('/status/job-scan/details')) {
      return Response.json({
        state: 'stopped',
        data: {
          resources: [
            { path: '/', previewLastModified: 1, publishLastModified: 1 },
            { path: '/about', previewLastModified: 1 },
          ],
        },
      });
    }
    const start = /^\/(status|live|preview)\/scdemos\/acme\/main\/\*$/.exec(path);
    if (start && method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.delete) deleted.push(`${start[1]}:${body.paths.join(',')}`);
      const topic = start[1] === 'status' ? 'status' : `${start[1]}-remove`;
      return Response.json({ job: { topic, name: start[1] === 'status' ? 'job-scan' : `job-${start[1]}` } });
    }
    const poll = /^\/job\/scdemos\/acme\/main\/([a-z-]+)\/(job-[a-z]+)$/.exec(path);
    // like AEM: a status job's progress doesn't count pages
    if (poll) {
      const progress = poll[1] === 'status' ? { processed: 0, total: 0, failed: 0 } : { processed: 2, total: 2, failed };
      return Response.json({ state: 'stopped', progress });
    }
    const api = kind === 'api' && /^\/scdemos\/sites\/acme\/(.*)$/.exec(path)?.[1];
    if (api && `${method} ${api}` === limited && limits > 0) {
      limits -= 1;
      return new Response('', { status: 429, headers: { 'retry-after': '60' } });
    }
    if (api && `${method} ${api}` === refused) return new Response('', { status: 403, headers: { 'x-error': 'not allowed' } });
    if (api === 'source/' && method === 'GET') {
      return Response.json([...source].map((name) => (name.endsWith('/') ? { name, 'content-type': 'application/folder' } : { name, 'content-type': 'text/html' })));
    }
    if (api?.startsWith('source/') && method === 'DELETE') {
      const name = api.slice('source/'.length);
      deleted.push(`source:${name}`);
      // like the API: a deleted file or folder moves to .trash, deleting .trash/ empties it
      if (name === '.trash/') source.delete(name);
      else if (left > 0 && name === 'en/') left -= 1;
      else if (source.delete(name)) source.add('.trash/');
      return new Response(null, { status: 204 });
    }
    const single = /^(live|preview)(\/.+)$/.exec(api || '');
    if (single && method === 'DELETE') {
      deleted.push(`${single[1]}:${single[2]}`);
      return new Response(null, { status: sheets[single[1]].delete(single[2]) ? 204 : 404 });
    }
    const bulk = /^(live|preview)\/$/.exec(api || '');
    if (bulk && method === 'POST') {
      const body = JSON.parse(init.body);
      if (!body.delete || !body.forceAsync) return new Response('', { status: 400 });
      deleted.push(`${bulk[1]}:${body.paths.join(',')}`);
      return Response.json({ job: { topic: `${bulk[1]}-remove`, name: `job-${bulk[1]}`, state: 'created' } }, { status: 202 });
    }
    const removeJob = /^jobs\/(live-remove|preview-remove)\/(job-[a-z]+)\/details$/.exec(api || '');
    if (removeJob) {
      // like the API: a page already gone is 404; the job runs while polled the first time
      const found = removeJob[1] === 'live-remove' ? ['/en/index.md', '/index.md'] : ['/en/index.md', '/index.md', '/about.md'];
      const status = (p) => ({ [failedPath]: 403, '/about.md': 404 }[p] || 204);
      polls[removeJob[2]] = (polls[removeJob[2]] || 0) + 1;
      if (stuck || polls[removeJob[2]] < 2) {
        return Response.json({ topic: removeJob[1], name: removeJob[2], state: 'running', progress: { processed: 0, total: found.length, failed: 0 } });
      }
      return Response.json({
        topic: removeJob[1],
        name: removeJob[2],
        state: 'stopped',
        progress: { processed: found.length, total: found.length, failed: 0 },
        data: { resources: found.map((p) => ({ path: p, status: status(p) })) },
      });
    }
    return new Response(`unexpected ${method} ${path}`, { status: 599 });
  };
  return {
    deleted, repo, reg, deps: { env, gh, adminFetch, wait: async () => {}, now: () => 0 },
  };
}

async function runAll(job, deps) {
  for (let i = 0; i < 50 && job.status === 'running'; i += 1) {
    try {
      await advanceDelete(job, deps);
    } catch (e) {
      failJob(job, e);
    }
  }
  return publicView(job);
}

describe('delete job', () => {
  it('deletes everything in order and says what went', async () => {
    const { deleted, deps } = fakes({ contentRounds: 2 });
    const view = await runAll(newDeleteJob({
      site: 'acme', email: 'admin@adobe.com', demoRequester: 'sc@adobe.com', repoId: 1,
    }), deps);
    expect(view).toMatchObject({ action: 'delete', status: 'done', percent: 100, requester: 'admin@adobe.com' });
    expect(deleted).toEqual(['live:/', 'preview:/,/about', 'permissions', 'content', 'site', 'repo']);
    expect(view.result).toEqual({
      unpublished: 1, unpreviewed: 2, permissionsRemoved: ['/acme/CONFIG', '/acme/**'], content: true, site: true, repo: true, registry: true,
    });
    expect(view.recent).toEqual([
      'Found 2 pages', 'Unpublished 1 page', 'Unpreviewed 2 pages', 'Removed permissions for /acme/CONFIG, /acme/**',
      'Deleted its content in DA', 'Deleted the site', 'Deleted the GitHub repo scdemos/acme',
      'Marked it deleted in the demo registry', 'acme is deleted',
    ]);
  });

  it('keeps the registry row as a log, dated deleted, and retries when someone wrote the registry meanwhile', async () => {
    const { reg, deps } = fakes({ conflicts: 2 });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view.status).toBe('done');
    expect(reg.rows).toEqual([{ ...registryRow, deleted: '1970-01-01T00:00:00.000Z' }]);
  });

  it('finishes when the registry is down at the end, and says to delete again to mark it', async () => {
    const { deleted, deps } = fakes();
    const { adminFetch } = deps;
    deps.adminFetch = async (kind, path, init = {}) => (path.endsWith('/demos.json') && (init.method || 'GET') === 'GET'
      ? new Response('', { status: 503 })
      : adminFetch(kind, path, init));
    const job = newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 });
    // the registry is only read at the last step (the repo is there before it)
    const view = await runAll(job, deps);
    expect(view.status).toBe('done');
    expect(deleted).toContain('repo');
    expect(view.result.registry).toMatchObject({ error: expect.stringContaining('read_failed') });
    expect(view.recent.at(-2)).toMatch(/^Couldn't mark it deleted in the demo registry .*delete it again/);
  });

  it('deletes what is left when the repo was deleted by hand', async () => {
    const { deleted, reg, deps } = fakes({ gone: ['repo'] });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'admin@adobe.com', repoGone: true }), deps);
    expect(view.status).toBe('done');
    expect(deleted).toEqual(['live:/', 'preview:/,/about', 'permissions', 'content', 'site']);
    expect(view.recent).toContain('The GitHub repo was already gone');
    expect(reg.rows[0].deleted).toBeTruthy();
  });

  it('goes on past anything else already gone: repo, site and DA folder, only the permissions left', async () => {
    const { deleted, deps } = fakes({ gone: ['repo', 'site', 'content'] });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'admin@adobe.com', repoGone: true }), deps);
    expect(view.status).toBe('done');
    expect(deleted).toEqual(['permissions']);
    expect(view.recent).toEqual([
      'The site has no config, so nothing of it is online', 'Nothing to unpublish', 'Nothing to unpreview',
      'Removed permissions for /acme/CONFIG, /acme/**', 'Deleted its content in DA', 'The site was already gone',
      'The GitHub repo was already gone', 'Marked it deleted in the demo registry', 'acme is deleted',
    ]);
  });

  it('goes on when only the DA folder was deleted by hand', async () => {
    const { deleted, deps } = fakes({ gone: ['content'] });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view.status).toBe('done');
    expect(deleted).toEqual(['live:/', 'preview:/,/about', 'permissions', 'site', 'repo']);
  });

  it("without its repo, only deletes a site the registry still has as a demo", async () => {
    const { deleted, deps } = fakes({ gone: ['repo'], registry: [{ ...registryRow, deleted: '2026-12-02T00:00:00.000Z' }] });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'admin@adobe.com', repoGone: true }), deps);
    expect(view).toMatchObject({ status: 'failed', error: 'not_a_cloneit_demo' });
    expect(deleted).toEqual([]);
  });

  it('stops if a repo of that name shows up during a delete that started without one', async () => {
    const { deleted, deps } = fakes({ gone: ['repo'] });
    const job = newDeleteJob({ site: 'acme', email: 'admin@adobe.com', repoGone: true });
    await advanceDelete(job, deps); // scan started
    const { gh } = deps;
    deps.gh = async (path, init) => (path === '/repos/scdemos/acme' && !init?.method
      ? { ok: true, status: 200, json: { id: 5 } }
      : (path.endsWith('/topics') ? { ok: true, status: 200, json: { names: ['customer-demo'] } } : gh(path, init)));
    const view = await runAll(job, deps);
    expect(view).toMatchObject({ status: 'failed', error: 'repo_changed' });
    expect(deleted).toEqual([]);
  });

  it('stops before deleting anything for good when pages fail to unpublish', async () => {
    const { deleted, deps } = fakes({ failed: 1 });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com' }), deps);
    expect(view).toMatchObject({ status: 'failed', error: 'unpublish_failed', details: { failed: 1, phase: 'unpublish' } });
    expect(deleted).toEqual(['live:/']);
  });

  it('stops if another repo took the name since the delete was allowed', async () => {
    const { deleted, repo, deps } = fakes();
    const job = newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 });
    await advanceDelete(job, deps); // scan started
    repo.id = 2; // the demo was replaced outside the worker
    const view = await runAll(job, deps);
    expect(view).toMatchObject({ status: 'failed', error: 'repo_changed' });
    expect(deleted).toEqual([]);
  });

  it('checks the repo once more right before deleting it', async () => {
    const { deleted, repo, deps } = fakes();
    const job = newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 });
    // replaced while the repo step checks the site config, just before GitHub's delete
    const { adminFetch } = deps;
    deps.adminFetch = async (kind, path, init) => {
      if (job.phase === 'repo' && path === '/config/scdemos/sites/acme.json') repo.id = 2;
      return adminFetch(kind, path, init);
    };
    const view = await runAll(job, deps);
    expect(view).toMatchObject({ status: 'failed', error: 'repo_changed' });
    expect(deleted).not.toContain('repo');
  });

  it('deletes a Helix 6 demo: its pages, the sheets the bulk jobs leave out, its Source Bus content and trash', async () => {
    // the API stores a site's own Source Bus as type sourcebus without a url
    const { deleted, deps } = fakes({ config: { ...hlx6DemoConfig, content: { source: { type: 'sourcebus' } } } });
    const view = await runAll(newDeleteJob({
      site: 'acme', email: 'admin@adobe.com', demoRequester: 'sc@adobe.com', repoId: 1,
    }), deps);
    expect(view).toMatchObject({ action: 'delete', status: 'done', percent: 100 });
    expect(deleted).toEqual([
      'live:/redirects.json', 'live:/metadata.json', 'live:/*',
      'preview:/redirects.json', 'preview:/metadata.json', 'preview:/*',
      'permissions', 'source:en/', 'source:index.html', 'source:.trash/', 'site', 'repo',
    ]);
    expect(view.result).toEqual({
      unpublished: 2, unpreviewed: 3, permissionsRemoved: ['/acme/CONFIG', '/acme/**'], content: true, site: true, repo: true, registry: true,
    });
    expect(view.recent).toEqual([
      'No scan needed on Helix 6', 'Unpublished 2 pages', 'Unpreviewed 3 pages', 'Removed permissions for /acme/CONFIG, /acme/**',
      'Deleted its content in the Source Bus', 'Deleted the site', 'Deleted the GitHub repo scdemos/acme',
      'Marked it deleted in the demo registry', 'acme is deleted',
    ]);
  });

  it('removes the metadata sheets the Helix 6 site config names', async () => {
    const { deleted, deps } = fakes({ config: { ...hlx6DemoConfig, metadata: { source: ['/meta/a.json', 'meta/b.json'] } } });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view.status).toBe('done');
    expect(deleted.slice(0, 4)).toEqual(['live:/redirects.json', 'live:/meta/a.json', 'live:/meta/b.json', 'live:/*']);
  });

  it('stops before deleting anything for good when a Helix 6 page fails to unpublish', async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig, failedPath: '/index.md' });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view).toMatchObject({ status: 'failed', error: 'unpublish_failed', details: { failed: 1, phase: 'unpublish' } });
    expect(deleted).toEqual(['live:/redirects.json', 'live:/metadata.json', 'live:/*']);
  });

  it("refuses a Helix 6 site that shows another site's Source Bus", async () => {
    const config = { ...hlx6DemoConfig, content: { source: { type: 'sourcebus', url: 'https://api.aem.live/scdemos/sites/demo-hlx6/source' } } };
    const { deleted, deps } = fakes({ config });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view).toMatchObject({ status: 'failed', error: 'content_source_not_the_demo_folder' });
    expect(deleted).toEqual([]);
  });

  it('deletes the Source Bus content again until nothing is left', async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig, stubborn: 1 });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view.status).toBe('done');
    expect(deleted.filter((d) => d.startsWith('source:'))).toEqual(['source:en/', 'source:index.html', 'source:.trash/', 'source:en/', 'source:.trash/']);
  });

  it('waits when the Helix 6 API refuses requests for now, then goes on', async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig, limited: 'DELETE live/redirects.json' });
    const job = newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 });
    await advanceDelete(job, deps); // no scan on Helix 6
    expect(await advanceDelete(job, deps)).toBe(60000);
    expect(job.recent.at(-1)).toBe('AEM is busy: waiting 60s');
    await advanceDelete(job, deps);
    expect(job.message).toBe('Unpublishing its pages');
    const view = await runAll(job, deps);
    expect(view.status).toBe('done');
    expect(deleted).toContain('live:/redirects.json');
  });

  it('stops after 3 minutes of the Helix 6 API refusing requests, before deleting anything for good', async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig, limited: 'DELETE live/redirects.json', limitedTimes: Infinity });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view).toMatchObject({ status: 'failed', error: 'rate_limited' });
    expect(view.recent.filter((l) => l === 'AEM is busy: waiting 60s')).toHaveLength(3);
    expect(deleted).toEqual([]);
  });

  it('stops when the Helix 6 API refuses a sheet, before deleting anything for good', async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig, refused: 'DELETE live/redirects.json' });
    const view = await runAll(newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 }), deps);
    expect(view).toMatchObject({ status: 'failed', error: expect.stringContaining('live_delete_failed /redirects.json: 403') });
    expect(deleted).toEqual([]);
  });

  it('stops waiting for a bulk job that never ends', async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig, stuck: true });
    const job = newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 });
    for (let i = 0; i < 1000 && job.status === 'running'; i += 1) {
      try {
        await advanceDelete(job, deps);
      } catch (e) {
        failJob(job, e);
      }
    }
    expect(publicView(job)).toMatchObject({ status: 'failed', error: 'unpublish_job_stuck' });
    expect(deleted).toEqual(['live:/redirects.json', 'live:/metadata.json', 'live:/*']);
  });

  it("leaves a Helix 6 demo's content when its site config went away during the delete, and DA alone", async () => {
    const { deleted, deps } = fakes({ config: hlx6DemoConfig });
    const job = newDeleteJob({ site: 'acme', email: 'sc@adobe.com', repoId: 1 });
    const { adminFetch } = deps;
    deps.adminFetch = async (kind, path, init = {}) => (job.phase === 'content' && path === '/config/scdemos/sites/acme.json'
      ? new Response('', { status: 404 })
      : adminFetch(kind, path, init));
    const view = await runAll(job, deps);
    expect(view.status).toBe('done');
    expect(deleted.filter((d) => d.startsWith('source:') || d === 'content')).toEqual([]);
    expect(view.result.content).toBe(false);
    expect(view.recent).toContain('Its content in the Source Bus is left: its site config was gone before the delete got to it');
  });

  it('a clone view says it is a clone', () => {
    expect(publicView(newJob({ site: 'acme', githubUser: 'x', email: 'sc@adobe.com' })).action).toBe('clone');
  });
});

/* ---------- routes ---------- */

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (n) => `h.${b64({ client_id: 'darkalley', n })}.s`;

function fakeDo() {
  const jobs = {};
  const owners = { acme: { email: 'sc@adobe.com', repoId: 1 } };
  return {
    jobs,
    owners,
    getByName: (name) => ({
      status: async () => jobs[name] || null,
      owner: async () => owners[name] || null,
      startDelete: async (input) => {
        if (jobs[name]?.status === 'running') return { conflict: true, job: jobs[name] };
        jobs[name] = publicView(newDeleteJob(input));
        return { job: jobs[name] };
      },
    }),
  };
}

const routeEnv = () => ({
  ALLOWED_ORIGINS: 'https://x.test', ADOBE_CLIENT_ID: 'a', ADOBE_CLIENT_SECRET: 'b', ORG: 'scdemos', GITHUB_PROVISION_TOKEN: 'gh', CLONE_JOB: fakeDo(),
});

/** IMS (email per token), GitHub (acme, requested by sc@adobe.com), Admin API, DA (admin per token). */
function stubNetwork({
  emails = {}, admins = [], topics = ['customer-demo'], repoGone = false,
} = {}) {
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const u = String(url);
    const auth = (init.headers?.Authorization || '').slice(7);
    if (u.includes('/ims/validate_token')) return Response.json({ valid: true });
    if (u.includes('/ims/profile')) return Response.json({ email: emails[auth] || 'sc@adobe.com' });
    if (u.includes('/ims/token')) return Response.json({ access_token: 'tech', expires_in: 3600 });
    if (u.endsWith('/source/scdemos/demo-registry/templates.json')) return Response.json({ data: [{ site: 'demo', title: 'Demo' }] });
    if (u.endsWith('/source/scdemos/demo-registry/demos.json')) return Response.json({ data: [registryRow] });
    if (repoGone && u.startsWith('https://api.github.com/repos/scdemos/acme')) return new Response('', { status: 404 });
    if (u === 'https://api.github.com/repos/scdemos/acme') return Response.json({ id: 1, description: 'Customer demo: acme (requested by sc@adobe.com)' });
    if (u === 'https://api.github.com/repos/scdemos/acme/topics') return Response.json({ names: topics });
    if (u === 'https://admin.hlx.page/config/scdemos/sites/acme.json') return Response.json(demoConfig);
    if (u === 'https://admin.da.live/list/scdemos') {
      return new Response('[]', { headers: { 'x-da-actions': admins.includes(auth) ? '/=read,write' : '/=read' } });
    }
    return new Response(`unexpected ${u}`, { status: 599 });
  });
}

const call = (e, path, { method = 'DELETE', tok = token(1) } = {}) => worker.fetch(new Request(`https://w.test${path}`, {
  method, headers: { Origin: 'https://x.test', Authorization: `Bearer ${tok}` },
}), e);

describe('DELETE /clones/<site>', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lets the person who requested the demo delete it, and follow it', async () => {
    stubNetwork();
    const e = routeEnv();
    const res = await call(e, '/clones/acme');
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ action: 'delete', status: 'running', requester: 'sc@adobe.com' });
    expect((await call(e, '/clones/acme', { method: 'GET' })).status).toBe(200);
  });

  it("lets a demo admin delete anyone's demo; the requester can follow it too", async () => {
    stubNetwork({ emails: { [token(2)]: 'admin@adobe.com' }, admins: [token(2)] });
    const e = routeEnv();
    expect((await call(e, '/clones/acme', { tok: token(2) })).status).toBe(202);
    expect((await call(e, '/clones/acme', { method: 'GET', tok: token(2) })).status).toBe(200);
    expect((await call(e, '/clones/acme', { method: 'GET' })).status).toBe(200);
  });

  it('refuses anyone else, and hides the job from them', async () => {
    stubNetwork({ emails: { [token(3)]: 'other@adobe.com' } });
    const e = routeEnv();
    const res = await call(e, '/clones/acme', { tok: token(3) });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('demo_admins_only');
    await call(e, '/clones/acme');
    expect((await call(e, '/clones/acme', { method: 'GET', tok: token(3) })).status).toBe(404);
  });

  it("trusts the worker's record of the requester, not the editable repo description", async () => {
    // the repo description names sc@adobe.com, but the worker has no record of who asked for this demo
    stubNetwork();
    const e = routeEnv();
    delete e.CLONE_JOB.owners.acme;
    const res = await call(e, '/clones/acme');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('demo_admins_only');
  });

  it("doesn't let an earlier owner of the name delete a newer demo with that name", async () => {
    stubNetwork();
    const e = routeEnv();
    e.CLONE_JOB.owners.acme = { email: 'sc@adobe.com', repoId: 99 }; // recorded for an earlier acme repo
    expect((await call(e, '/clones/acme')).status).toBe(403);
  });

  it('lets a demo admin delete what is left of a demo whose repo was deleted by hand', async () => {
    stubNetwork({ repoGone: true, admins: [token(2)], emails: { [token(2)]: 'admin@adobe.com' } });
    const e = routeEnv();
    e.CLONE_JOB.owners.acme = { email: 'sc@adobe.com', repoId: 1 };
    // the requester's record was for the repo that's gone: only a demo admin may clean up now
    expect((await call(e, '/clones/acme')).status).toBe(403);
    const res = await call(e, '/clones/acme', { tok: token(2) });
    expect(res.status).toBe(202);
    expect(e.CLONE_JOB.jobs.acme).toMatchObject({ action: 'delete', status: 'running' });
  });

  it('refuses the template and sites that are not CloneIt demos', async () => {
    stubNetwork({ topics: [] });
    expect((await (await call(routeEnv(), '/clones/demo')).json()).error).toBe('site_is_protected');
    expect((await (await call(routeEnv(), '/clones/acme')).json()).error).toBe('not_a_cloneit_demo');
  });

  it('starts the delete of a Helix 6 demo', async () => {
    stubNetwork();
    const stubbed = globalThis.fetch;
    vi.stubGlobal('fetch', async (url, init) => (String(url) === 'https://admin.hlx.page/config/scdemos/sites/acme.json'
      ? Response.json(hlx6DemoConfig)
      : stubbed(url, init)));
    const e = routeEnv();
    const res = await call(e, '/clones/acme');
    expect(res.status).toBe(202);
    expect(e.CLONE_JOB.jobs.acme).toMatchObject({ action: 'delete', status: 'running' });
  });

  it('hands a running delete back to whoever started it, so they can follow it again', async () => {
    stubNetwork();
    const e = routeEnv();
    await call(e, '/clones/acme');
    const again = await call(e, '/clones/acme');
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'delete_in_progress', job: { action: 'delete', status: 'running' } });
  });

  it('refuses while a clone or delete of that name runs', async () => {
    stubNetwork();
    const e = routeEnv();
    e.CLONE_JOB.jobs.acme = { status: 'running', action: 'clone', requester: 'sc@adobe.com' };
    const res = await call(e, '/clones/acme');
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('clone_in_progress');
  });
});
