/**
 * Where Studio reads and saves a site's structured content, by the kind of site:
 * - Helix 6 keeps it in the source bus as JSON: <path>.json, schemas in
 *   .da/forms/schemas/<name>.json, read and saved directly on the AEM API.
 * - A DA site keeps it as HTML in DA: <path>.html, a schema's JSON inside <code>.
 * https://www.aem.live/docs/ew/administering/structured-content
 */
const DA_ADMIN = 'https://admin.da.live';
const AEM_ADMIN = 'https://admin.hlx.page';
const AEM_API = 'https://api.aem.live';
const SCHEMAS = '/.da/forms/schemas';

/**
 * 'helix6' when the AEM admin's ping says the site is upgraded, 'legacy' when it doesn't,
 * or doesn't know the site (404). Any other answer throws: Studio then reads and saves
 * nothing rather than use the wrong store.
 */
export async function siteKind({ org, site, daFetch }) {
  const resp = await daFetch(`${AEM_ADMIN}/ping/${org}/${site}`);
  // daFetch's own 500: the request got no answer
  if (resp.type === 'default') throw Object.assign(new Error('No answer from the AEM admin.'), { status: 'network error' });
  if (resp.status === 404) return 'legacy';
  if (!resp.ok) throw Object.assign(new Error(`The AEM admin answered ${resp.status}.`), { status: resp.status });
  return resp.headers.has('x-api-upgrade-available') ? 'helix6' : 'legacy';
}

/**
 * daFetch, with a clear message when DA can't sign the author in again (an app frame
 * can't). A network error (TypeError) passes through.
 */
export function signInAware(daFetch, message) {
  return async (url, opts) => {
    try {
      return await daFetch(url, opts);
    } catch (error) {
      if (error instanceof TypeError) throw error;
      throw new Error(message, { cause: error });
    }
  };
}

/**
 * A value without its empty values (null, blank strings, empty arrays and objects), as
 * DA's form editor saves JSON documents; undefined when nothing is left.
 */
export function pruneEmpty(value) {
  if (Array.isArray(value)) {
    const items = value.map(pruneEmpty).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .map(([key, entry]) => [key, pruneEmpty(entry)])
      .filter(([, entry]) => entry !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  if (value === null || (typeof value === 'string' && !value.trim())) return undefined;
  return value;
}

function helix6({
  org, site, daFetch, limit,
}) {
  const base = `${AEM_API}/${org}/sites/${site}`;
  // daFetch answers a fetch that threw (a network error) with a 500 it made itself; throw a
  // TypeError again, so the limiter and callers see the network error, not a 500 from the API
  const call = (url, opts = {}) => limit(async () => {
    const resp = await daFetch(url, opts);
    if (resp.type === 'default') throw new TypeError(resp.statusText || 'Failed to fetch');
    return resp;
  });
  const readJson = async (path) => {
    const resp = await call(`${base}${path}`);
    if (!resp.ok) return { status: resp.status };
    try {
      return { json: await resp.json() };
    } catch {
      return { status: 'not valid JSON' };
    }
  };

  return {
    kind: 'helix6',
    readDocument: (path) => readJson(`/source${path}.json`),
    async readSchema(name) {
      const { json, status } = await readJson(`/source${SCHEMAS}/${name}.json`);
      return json ? { schema: json } : { status };
    },
    saveDocument: (path, { document: { metadata, data } }) => call(`${base}/source${path}.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata, data: pruneEmpty(data) ?? {} }),
    }),
    /** The JSON documents in a folder: { items: [{ path, lastModified }] }, or { status }. */
    async list(folder) {
      const { json, status } = await readJson(`/source${folder}/`);
      if (status === 404) return { items: [] }; // a folder without files doesn't exist
      if (!json) return { status };
      const items = json
        .filter(({ name }) => name.endsWith('.json') && !name.startsWith('.'))
        .map(({ name, 'last-modified': lastModified }) => ({ path: `${folder}/${name.replace(/\.json$/, '')}`, lastModified }));
      return { items };
    },
    /** The rows of the "channels" sheet of the site's DA config, or { status }. */
    async readChannels() {
      const { json, status } = await readJson('/config/editor/da.json');
      if (status === 404) return { rows: [] };
      if (!json) return { status };
      return { rows: Array.isArray(json.channels) ? json.channels : [] };
    },
    /** Preview, publish or status of a document. */
    aem: (route, path, method = 'POST') => call(`${base}/${route}${path}.json`, { method }),
    // as in DA's form editor, warnings don't block, but on Helix 6 it opens only document
    // schemas: a data schema (without the document metadata and data) has to be updated first
    schemaIssues: (issues) => (issues ?? [])
      .filter(({ reason, severity }) => severity !== 'warning' || reason === 'missing-document-schema'),
  };
}

function legacy({
  org, site, daFetch, sdk,
}) {
  // always fresh: DA's responses allow the browser to reuse them
  const read = (path) => daFetch(`${DA_ADMIN}${path}`, { cache: 'no-store' });

  return {
    kind: 'legacy',
    async readDocument(path) {
      const resp = await read(`/source/${org}/${site}${path}.html`);
      if (!resp.ok) return { status: resp.status };
      const { json, error } = sdk.convertHtmlToJson({ html: await resp.text() });
      return error ? { error } : { json };
    },
    async readSchema(name) {
      const resp = await read(`/source/${org}/${site}${SCHEMAS}/${name}.html`);
      if (!resp.ok) return { status: resp.status };
      // DA stores a schema as JSON inside <pre><code> (see DA's Schema Editor)
      const code = new DOMParser().parseFromString(await resp.text(), 'text/html').querySelector('code');
      return code ? { schema: JSON.parse(code.textContent) } : { status: resp.status };
    },
    saveDocument(path, { document, model }) {
      const { html } = sdk.convertJsonToHtml({ json: document, model });
      const body = new FormData();
      body.append('data', new Blob([html], { type: 'text/html' }));
      return daFetch(`${DA_ADMIN}/source/${org}/${site}${path}.html`, { method: 'POST', body });
    },
    async list(folder) {
      const resp = await read(`/list/${org}/${site}${folder}`);
      if (!resp.ok) return { status: resp.status };
      const prefix = `/${org}/${site}`;
      const items = (await resp.json())
        .filter((item) => item.ext === 'html')
        .map((item) => ({ path: item.path.slice(prefix.length).replace(/\.html$/, ''), lastModified: item.lastModified }));
      return { items };
    },
    async readChannels() {
      const resp = await read(`/config/${org}/${site}`);
      if (resp.status === 404) return { rows: [] };
      if (!resp.ok) return { status: resp.status };
      return { rows: (await resp.json()).channels?.data ?? [] };
    },
    aem: (route, path, method = 'POST') => daFetch(`${AEM_ADMIN}/${route}/${org}/${site}/main${path}`, { method }),
    // DA sites use data schemas, which the SDK warns about; as in DA's form editor,
    // warnings don't block
    schemaIssues: (issues) => (issues ?? []).filter(({ severity }) => severity !== 'warning'),
  };
}

const STORES = { helix6, legacy };

/** The store for a site of the given kind (see siteKind). */
export function createSource({ kind, ...options }) {
  if (!Object.hasOwn(STORES, kind)) throw new Error(`Unknown kind of site: ${kind}`);
  return STORES[kind](options);
}
