// Everything a clone asks of AEM, in one place: site config, query index, content, code sync and bulk
// jobs. clone.js only calls these operations, never URLs. helix5 is the Admin API (admin.hlx.page) and DA
// (admin.da.live); hlx6 keeps a site's content in the Source Bus of the Helix 6 API (api.aem.live,
// https://www.aem.live/docs/api.html). A clone uses the platform of its template (platformOf).
//
// Operations (all async unless noted):
//   siteConfig(site)                 → config object, or null when the site has none (throws otherwise)
//   saveSiteConfig(site, config)     → creates or replaces it
//   queryIndex(site)                 → query.yaml text, '' when none
//   saveQueryIndex(site, yaml)       → creates or replaces it
//   contentConfig(site)              → the editor's config (DA sheets) as text, '' when none
//   saveContentConfig(site, text)    → true when written
//   listContent(site, path)          → [{ name, ext, lastModified, path }] of one folder
//   copyContent(from, path, to)      → copies one file to the same path in another site (true: links rewritten)
//   readContent(site, path)          → text, or null when missing
//   writeContent(site, path, text)
//   readContentVersion(site, path)  → { text, version }: text null when missing; version for writeContentIf
//   writeContentIf(site, path, text, version) → false when someone changed it since that read
//   syncCode(site), codeReady(site)  → full code sync; true once code is served
//   startBulk(site, topic, paths)    → job name; topic is preview or publish
//   bulkJob(site, topic, name)       → { done, processed, resources: [{ path, status }] }
//   contentSource(site)              → the site config's content source (sync)
//   contentBase(site)                → absolute URL prefix authored links to the site's content use (sync)
//   editorUrl(site)                  → where authors edit the site (sync)
// hlx6 only: buildIndex(site) builds the query index (a Helix 6 bulk publish updates only the sitemap);
// listsHiddenFolders: its listings have the dot folders, which DA hides. For deleting a demo (admin.js):
//   removeAll(site, topic, sheets)   → { job: { topic, name }, sheets: how many it removed }; topic is preview or publish
//   removeContent(site)              → { deleted: true }, or { more: true } while files are left

async function failText(res) {
  const text = await res.text().catch(() => '');
  return `${res.status} ${res.headers.get('x-error') || ''} ${text}`.replace(/\s+/g, ' ').trim().slice(0, 300);
}

const failed = async (what, res) => Object.assign(new Error(`${what}: ${await failText(res)}`), { upstreamStatus: res.status });

/** Today's platform. `adminFetch(kind, path, init)` calls admin.hlx.page (helix) or admin.da.live (da). */
export function helix5({ org, adminFetch }) {
  const siteJson = (site) => `/config/${org}/sites/${site}.json`;
  const yamlPath = (site) => `/config/${org}/sites/${site}/content/query.yaml`;
  const putOrPost = async (path, body, contentType) => {
    const init = (method) => ({ method, body, headers: { 'Content-Type': contentType } });
    let res = await adminFetch('helix', path, init('PUT'));
    // 409: it exists already (e.g. AEM Code Sync's default config for a new repo): replace it
    if (res.status === 409) res = await adminFetch('helix', path, init('POST'));
    return res;
  };
  const sourceForm = (path, text) => {
    const form = new FormData();
    const type = path.endsWith('.json') ? 'application/json' : 'text/html';
    form.append('data', new Blob([text], { type }), path.split('/').pop() || 'index.html');
    return form;
  };

  return {
    name: 'helix5',

    async siteConfig(site) {
      const res = await adminFetch('helix', siteJson(site));
      if (res.status === 404) return null;
      if (!res.ok) throw await failed('site_config_read_failed', res);
      return res.json();
    },
    async saveSiteConfig(site, config) {
      const res = await putOrPost(siteJson(site), JSON.stringify(config), 'application/json');
      if (!res.ok) throw await failed('site_config_failed', res);
    },

    async queryIndex(site) {
      const res = await adminFetch('helix', yamlPath(site));
      return res.ok ? res.text() : '';
    },
    async saveQueryIndex(site, yaml) {
      const res = await putOrPost(yamlPath(site), yaml, 'text/yaml');
      if (!res.ok) throw await failed('query_index_failed', res);
    },

    async contentConfig(site) {
      const res = await adminFetch('da', `/config/${org}/${site}`);
      return res.ok ? res.text() : '';
    },
    async saveContentConfig(site, text) {
      const form = new FormData();
      form.append('config', text);
      const res = await adminFetch('da', `/config/${org}/${site}`, { method: 'POST', body: form });
      return res.ok;
    },

    async listContent(site, path = '') {
      const res = await adminFetch('da', `/list/${org}/${site}${path ? `/${path}` : ''}`);
      if (!res.ok) throw await failed(`list_failed ${path || '/'}`, res);
      const data = await res.json();
      return Array.isArray(data) ? data : (data.sources || data.children || []);
    },
    async copyContent(from, path, to) {
      const form = new FormData();
      form.append('destination', `/${org}/${to}/${path}`);
      const res = await adminFetch('da', `/copy/${org}/${from}/${path}`, { method: 'POST', body: form });
      if (!res.ok) throw await failed(`copy_failed ${path}`, res);
    },
    async readContent(site, path) {
      const res = await adminFetch('da', `/source/${org}/${site}/${path}`);
      return res.ok ? res.text() : null;
    },
    async writeContent(site, path, text) {
      const res = await adminFetch('da', `/source/${org}/${site}/${path}`, { method: 'POST', body: sourceForm(path, text) });
      if (!res.ok) throw await failed(`write_failed ${path}`, res);
    },

    async readContentVersion(site, path) {
      const res = await adminFetch('da', `/source/${org}/${site}/${path}`);
      if (res.status === 404) return { text: null, version: null };
      if (!res.ok) throw await failed(`read_failed ${path}`, res);
      // a compressed response has a weak ETag (W/"…"); If-Match takes the strong form
      return { text: await res.text(), version: res.headers.get('ETag')?.replace(/^W\//, '') || '' };
    },
    async writeContentIf(site, path, text, version) {
      // null: the file didn't exist when read; otherwise the version (ETag) it had
      const headers = version === null ? { 'If-None-Match': '*' } : { 'If-Match': version };
      const res = await adminFetch('da', `/source/${org}/${site}/${path}`, { method: 'POST', body: sourceForm(path, text), headers });
      if (res.status === 412) return false;
      if (!res.ok) throw await failed(`write_failed ${path}`, res);
      return true;
    },

    async syncCode(site) {
      await adminFetch('helix', `/code/${org}/${site}/main/*`, { method: 'POST' });
    },
    async codeReady(site) {
      return (await adminFetch('helix', `/code/${org}/${site}/main/scripts/aem.js`)).ok;
    },

    async startBulk(site, topic, paths) {
      const route = topic === 'publish' ? 'live' : 'preview';
      const res = await adminFetch('helix', `/${route}/${org}/${site}/main/*`, {
        method: 'POST',
        body: JSON.stringify({ paths, forceUpdate: true }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error(`${route}: ${res.status} ${res.headers.get('x-error') || ''}`.trim());
      const name = (await res.json()).job?.name;
      if (!name) throw new Error(`${route}: no job`);
      return name;
    },
    async bulkJob(site, topic, name) {
      const res = await adminFetch('helix', `/job/${org}/${site}/main/${topic}/${name}/details`);
      const d = await res.json().catch(() => ({}));
      return {
        done: d.state === 'stopped',
        processed: d.progress?.processed ?? null,
        resources: (d.data?.resources || []).map((x) => ({ path: x.path, status: x.status })),
      };
    },

    contentSource: (site) => ({ type: 'markup', url: `https://content.da.live/${org}/${site}/` }),
    contentBase: (site) => `https://content.da.live/${org}/${site}/`,
    editorUrl: (site) => `https://da.live/#/${org}/${site}`,
  };
}

const API_ROOT = 'https://api.aem.live';
// ms between requests to one topic of a site: 4 a second, so two clones of a template stay under the 10 the API
// allows per org, site and topic (the template's authors share them too)
const GAP = 250;
const BUSY = 0.7; // once a response's x-ratelimit-rate is at 70% of x-ratelimit-limit, …
const BUSY_GAP = 1000; // … the next request waits a second
const PENALTY = 60000; // a 429 without retry-after: the API refuses requests for a minute
const FAILED = [500, 502, 503, 504]; // the API failing for now: the clone tries again later (clone.js backs off)
const RETRY = 5000; // the first of those waits
const NOT_READY = 5000; // a new site the Source Bus doesn't know yet: write again after 5s
const TEXT = /\.(html|json)$/i;
const ABSOLUTE = /^(https?:)?\/\//i;
// src, href and srcset values; a media URL's delivery params (?width=…&format=…) up to its #width= fragment
const URL_ATTR = /\b(src|href|srcset)=(["'])(.*?)\2/gi;
const MEDIA_QUERY = /^([^?#]*\/media_[0-9a-f]+\.[a-z0-9]+)\?.*?(#width=.*)?$/i;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The platform of a site config: content in the Source Bus (type sourcebus, or a source URL on api.aem.live) is
 * Helix 6; anything else, or no config, helix5.
 */
export function platformOf(config) {
  const source = config?.content?.source;
  return source?.type === 'sourcebus' || String(source?.url || '').startsWith(`${API_ROOT}/`) ? 'hlx6' : 'helix5';
}

/**
 * A Helix 6 template file for the new site: links to the template's aem.page and aem.live hosts and to its Source
 * Bus point at the new site (aem.network links stay). In html, images (media_…) point at the template's aem.page
 * host without delivery params instead: the new site's Source Bus fetches and stores them when the page is written.
 */
export function rewriteForSite(text, {
  org, template, site, path,
}) {
  const host = new RegExp(`(//[a-z0-9-]+--)${esc(template)}(--${esc(org)}\\.aem\\.(?:page|live)\\b)(?![^\\s"'<>]*/media_)`, 'g');
  const moved = text.replace(host, `$1${site}$2`)
    .split(`${API_ROOT}/${org}/sites/${template}/source/`).join(`${API_ROOT}/${org}/sites/${site}/source/`);
  if (!path.endsWith('.html')) return moved;
  const base = `https://main--${template}--${org}.aem.page/${path}`;
  return moved.replace(URL_ATTR, (all, attr, quote, raw) => {
    let url = raw.trim();
    if (!url.includes('media_')) return all;
    if (!ABSOLUTE.test(url)) {
      try { url = new URL(url, base).href; } catch { return all; }
    }
    url = url.replace(MEDIA_QUERY, '$1$2');
    return url === raw ? all : `${attr}=${quote}${url}${quote}`;
  });
}

/**
 * Helix 6: content in the site's Source Bus (`adminFetch('api', path)`), the rest as on helix5. Requests are paced
 * per site and topic; a 429 or a failure for now throws an error with `retryAfter` (ms) instead of waiting here.
 */
export function hlx6({
  org, adminFetch, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }), now = () => Date.now(),
}) {
  const base = helix5({ org, adminFetch });
  const pace = new Map(); // "<site> <topic>" → { next: earliest next start, until: no requests before }
  const limited = (what, ms, status = 429) => Object.assign(new Error(`rate_limited ${what}`), { upstreamStatus: status, retryAfter: ms });
  const unavailable = (what, status, why = status) => Object.assign(new Error(`unavailable ${what}: ${why}`), {
    upstreamStatus: status, retryAfter: RETRY, transient: true,
  });
  const retryAfter = (res) => {
    const value = res.headers.get('x-retry-after') || res.headers.get('retry-after');
    if (!value) return null;
    const ms = Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - now();
    return Number.isFinite(ms) ? Math.max(ms, 0) : null;
  };
  const api = async (site, path, init) => {
    const key = `${site} ${path.split('/')[0]}`;
    const s = pace.get(key) || { next: 0, until: 0 };
    pace.set(key, s);
    const start = Math.max(now(), s.next);
    s.next = start + GAP;
    if (start > now()) await sleep(start - now());
    if (now() < s.until) throw limited(path, s.until - now());
    let res;
    try {
      res = await adminFetch('api', `/${org}/sites/${site}/${path}`, init);
    } catch (e) {
      throw unavailable(path, undefined, e.message);
    }
    const wait = retryAfter(res);
    if (res.status === 429 || (res.status === 503 && wait != null)) {
      s.until = now() + (wait ?? PENALTY);
      throw limited(path, wait ?? PENALTY, res.status);
    }
    if (FAILED.includes(res.status)) throw unavailable(path, res.status);
    const limit = Number(res.headers.get('x-ratelimit-limit'));
    if (limit && Number(res.headers.get('x-ratelimit-rate')) >= BUSY * limit) s.next = Math.max(s.next, now() + BUSY_GAP);
    return res;
  };
  const write = async (site, path, body, type) => {
    const res = await api(site, `source/${path}`, { method: 'POST', body, headers: { 'Content-Type': type } });
    // the Source Bus answers 404 for a site whose config it doesn't have yet
    if (res.status === 404) throw Object.assign(new Error(`not_ready ${path}`), { upstreamStatus: 404, retryAfter: NOT_READY, notReady: true });
    if (!res.ok) throw await failed(`write_failed ${path}`, res);
  };

  return {
    ...base,
    name: 'hlx6',
    listsHiddenFolders: true,

    // a Helix 6 site keeps the editor's config in its site config (editor.da), copied with it
    contentConfig: async () => '',

    async listContent(site, path = '') {
      const res = await api(site, `source/${path ? `${path}/` : ''}`);
      // the Source Bus doesn't know the site: its content, if any, is in DA (a DA demo, or AEM Code Sync's default config)
      if (res.status === 404 && !path) return base.listContent(site, '');
      if (res.status === 404) return [];
      if (!res.ok) throw await failed(`list_failed ${path || '/'}`, res);
      const entries = await res.json();
      return (Array.isArray(entries) ? entries : []).flatMap((e) => {
        const name = String(e?.name || '').replace(/\/$/, '');
        const rel = path ? `${path}/${name}` : name;
        // deleted files are never part of a clone
        if (!name || (!path && name === '.trash')) return [];
        if (e.name.endsWith('/') || e['content-type'] === 'application/folder') return [{ name, path: `/${org}/${site}/${rel}` }];
        const dot = name.lastIndexOf('.');
        return [{
          name: dot > 0 ? name.slice(0, dot) : name, ext: dot > 0 ? name.slice(dot + 1) : '', lastModified: Date.parse(e['last-modified']) || 0, path: `/${org}/${site}/${rel}`,
        }];
      });
    },
    // the Source Bus can't copy across sites: the file is read from the template and written to the new site
    async copyContent(from, path, to) {
      const read = await api(from, `source/${path}`);
      if (!read.ok) throw await failed(`read_failed ${path}`, read);
      const type = (read.headers.get('content-type') || 'application/octet-stream').split(';')[0];
      const body = TEXT.test(path)
        ? rewriteForSite(await read.text(), {
          org, template: from, site: to, path,
        })
        : await read.arrayBuffer();
      await write(to, path, body, type);
      return true;
    },
    async readContent(site, path) {
      const res = await api(site, `source/${path}`);
      return res.ok ? res.text() : null;
    },
    async writeContent(site, path, text) {
      await write(site, path, text, path.endsWith('.json') ? 'application/json' : 'text/html');
    },

    async startBulk(site, topic, paths) {
      const route = topic === 'publish' ? 'live' : 'preview';
      // the API refuses paths below a dot folder (.da), which aren't served anyway
      const served = paths.filter((p) => !/(^|\/)\.[^/]+\//.test(p));
      const res = await api(site, `${route}/`, {
        method: 'POST',
        body: JSON.stringify({ paths: served, forceUpdate: true, forceAsync: true }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error(`${route}: ${res.status} ${res.headers.get('x-error') || ''}`.trim());
      const { job } = await res.json();
      if (!job?.name) throw new Error(`${route}: no job`);
      // its details are under the topic it reports (a publish is live-publish)
      return `${job.topic || route}/${job.name}`;
    },
    async bulkJob(site, topic, name) {
      const res = await api(site, `jobs/${name}/details`);
      if (!res.ok) throw new Error(`${topic} job: ${res.status} ${res.headers.get('x-error') || ''}`.trim());
      const d = await res.json();
      // a job that failed, was cancelled or expired reports no paths
      if (d.error || ['cancelled', 'expired'].includes(d.state)) throw new Error(`${topic} job: ${d.error || d.state}`);
      return {
        done: d.state === 'stopped',
        processed: d.progress?.processed ?? null,
        total: d.progress?.total ?? null,
        resources: (d.data?.resources || []).map((x) => ({ path: x.path, status: x.status })),
      };
    },
    async buildIndex(site) {
      const res = await api(site, 'index/', {
        method: 'POST',
        body: JSON.stringify({ paths: ['/*'], forceAsync: true }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error(`index: ${res.status} ${res.headers.get('x-error') || ''}`.trim());
    },

    // A bulk remove of /* removes everything in the preview or live partition except the redirects and metadata
    // sheets: those are removed one by one first, which on preview also removes the redirects the sheet made
    async removeAll(site, topic, sheets) {
      const route = topic === 'publish' ? 'live' : 'preview';
      let removed = 0;
      for (const sheet of sheets) {
        const res = await api(site, `${route}${sheet}`, { method: 'DELETE' });
        if (res.ok) removed += 1;
        else if (res.status !== 404) throw await failed(`${route}_delete_failed ${sheet}`, res);
      }
      const res = await api(site, `${route}/`, {
        method: 'POST',
        body: JSON.stringify({ paths: ['/*'], delete: true, forceAsync: true }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw await failed(`${route}_remove_failed`, res);
      const { job } = await res.json();
      if (!job?.name) throw new Error(`${route}: no job`);
      return { job: { topic: job.topic, name: job.name }, sheets: removed };
    },
    // Deleting a file or folder moves it to /.trash (with a version of each file); deleting /.trash/ empties it
    async removeContent(site) {
      const names = async () => {
        const res = await api(site, 'source/');
        if (res.status === 404) return [];
        if (!res.ok) throw await failed('list_failed /', res);
        const entries = await res.json();
        return (Array.isArray(entries) ? entries : []).map((e) => (e['content-type'] === 'application/folder'
          ? `${String(e.name).replace(/\/$/, '')}/`
          : String(e.name)));
      };
      for (const name of (await names()).filter((n) => n !== '.trash/')) {
        const res = await api(site, `source/${name}`, { method: 'DELETE' });
        if (!res.ok && res.status !== 404) throw await failed(`content_delete_failed ${name}`, res);
      }
      const trash = await api(site, 'source/.trash/', { method: 'DELETE' });
      if (!trash.ok && trash.status !== 404) throw await failed('content_delete_failed .trash/', trash);
      return (await names()).length ? { deleted: false, more: true } : { deleted: true };
    },

    contentSource: (site) => ({ type: 'sourcebus', url: `${API_ROOT}/${org}/sites/${site}/source` }),
    contentBase: (site) => `${API_ROOT}/${org}/sites/${site}/source/`,
  };
}

/** The platform of a clone: the one its job was started with (its template's), helix5 for jobs from before. */
export const platformFor = ({ org, adminFetch, platform }) => (platform === 'hlx6' ? hlx6({ org, adminFetch }) : helix5({ org, adminFetch }));
