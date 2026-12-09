// Everything a clone asks of AEM, in one place: site config, query index, content, code sync and bulk
// jobs. clone.js only calls these operations, never URLs, so a Helix 6 platform (api.aem.live, content in
// the Source Bus, https://www.aem.live/docs/api.html) can be added next to this one without touching the
// clone steps. Today every site uses helix5: the Admin API (admin.hlx.page) and DA (admin.da.live).
//
// Operations (all async unless noted):
//   siteConfig(site)                 → config object, or null when the site has none (throws otherwise)
//   saveSiteConfig(site, config)     → creates or replaces it
//   queryIndex(site)                 → query.yaml text, '' when none
//   saveQueryIndex(site, yaml)       → creates or replaces it
//   contentConfig(site)              → the editor's config (DA sheets) as text, '' when none
//   saveContentConfig(site, text)    → true when written
//   listContent(site, path)          → [{ name, ext, lastModified, path }] of one folder
//   copyContent(from, path, to)      → copies one file to the same path in another site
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

/** The platform clones use. Only helix5 today; Helix 6 sites get their own here when CloneIt supports them. */
export const platformFor = ({ org, adminFetch }) => helix5({ org, adminFetch });
