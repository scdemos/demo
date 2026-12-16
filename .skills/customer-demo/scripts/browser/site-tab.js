/*
 * customer-demo: DA + AEM Admin API from a signed-in da.live tab (integrated browser, no tokens).
 *
 * The SC signs in to https://da.live once in the harness's browser. da.live keeps the Adobe IMS token
 * in window.adobeIMS and sends it as a Bearer token to both admin.da.live and admin.hlx.page, so this
 * helper does everything the skill needs without anyone copying a token. The token never leaves the
 * tab and is never returned.
 *
 * Usage: open a tab on https://da.live/#/scdemos/<slug>, then evaluate this file's function with one
 * operation. VS Code: runPlaywrightCode → `return page.evaluate(<this file's function>, { op, … })`;
 * Playwright MCP: browser_evaluate. Raise the tool timeout for bulk/backup: they poll AEM jobs.
 *
 *   { op: 'whoami' }                                   → { email, hours } (token lifetime left)
 *   { op: 'list', site, path: '/', deep: false }       → [{ path, folder }]
 *   { op: 'move', site, from: '/a.html', to: '/drafts/x/a.html' }
 *   { op: 'bulk', site, action: 'preview'|'publish'|'unpublish', paths: ['/', '/about'] }
 *                                                      → { ok, failed } (publish = preview + live)
 *   { op: 'status', site, path: '/' }                  → { preview, live }
 *   { op: 'code', site }                               → full code sync (HTTP status)
 *   { op: 'backup', site, keep?: [...], dryRun: true } → base demo pages → /drafts/demo-backup, unpublished
 *        → { ok, unpublished, failed: [...] }. Nothing moves unless every unpublish succeeded; re-running
 *          is safe (already-moved items are gone from the plan).
 *   { op: 'purgeBackup', site, confirm: 'parity-complete', dryRun? }
 *        → deletes /drafts/demo-backup (only that subtree) once the migration passed parity; the base
 *          demo pages stay available in scdemos/demo itself. → { ok, deleted, failed }
 *   { op: 'mergeMetadata', site, set: { 'nav-layout': 'overlay', 'site-name': 'Acme' }, dryRun? }
 *        → MERGES site-wide values into the `**` + `/**` row of metadata.json (adds missing columns, keeps
 *          every other row: noindex rules, nav/footer paths, martech). Never replace the sheet: the base
 *          one carries state the customer site needs. Backs the sheet up once to /drafts/demo-backup.
 *          → { ok, row, added, leftovers } (leftovers: values that still point at the base)
 *   { op: 'writeSheet', site, path: '/forms/contact-us.json', rows: [{ field, type, … }], dryRun? }
 *        → writes a one-sheet JSON (forms, redirects…), which content sync tools that upload .html only
 *          can't do. Backs up an existing sheet once first, reads it back. → { ok, rows, backup }
 *   { op: 'putIcon', site, name: 'logo', svg: '<svg …>', dryRun? }
 *        → writes /icons/<name>.svg in the DA site (icons are content, like the base: authors swap them
 *          there; never commit icons/*.svg to git, it would override this). Backs up the base icon once,
 *          rejects SVG with scripts or event handlers, then previews and publishes it. → { ok, backup, preview, live }
 *   { op: 'auditImages', site, paths: ['/en/', '/en/contact-us'], maxBytes: 2000000 }
 *        → every <img> in those DA documents: hosts other than content.da.live/<org>/<site>/ (hotlinks),
 *          images that don't load, and images over maxBytes. → { ok, pages, unique, external, broken, large }
 */
async ({
  op, org = 'scdemos', site, ref = 'main', ...a
}) => {
  const DA = 'https://admin.da.live';
  const AEM = 'https://admin.hlx.page';
  const tok = window.adobeIMS?.getAccessToken?.();
  if (!tok?.token) return { error: 'not signed in: sign in to https://da.live in this tab first' };
  const auth = { Authorization: `Bearer ${tok.token}` };
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const call = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, headers: { ...auth, ...(opts.headers || {}) } });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, error: r.headers.get('x-error') || (r.ok ? null : text.slice(0, 160)) };
  };
  const aem = (method, route, body) => call(`${AEM}${route}`, {
    method, body: body && JSON.stringify(body), headers: body ? { 'content-type': 'application/json' } : {},
  });
  // DA source path (/a/index.html, /m.json) → web path (/a/, /m.json)
  const web = (p) => p.replace(/\.html$/, '').replace(/(^|\/)index$/, '$1');

  const list = async (path = '/', deep = false) => {
    const r = await call(`${DA}/list/${org}/${site}${path === '/' ? '' : path}`);
    if (r.status !== 200) throw new Error(`list ${path}: ${r.status}`);
    const items = (r.json || []).map((x) => ({ path: x.path.replace(`/${org}/${site}`, ''), folder: !x.ext }));
    if (!deep) return items;
    const out = [];
    for (const x of items) {
      out.push(x);
      if (x.folder) out.push(...await list(x.path, true));
    }
    return out;
  };

  const job = async (route, body) => {
    const r = await aem('POST', `/${route}/${org}/${site}/${ref}/*`, body);
    if (!r.json?.job) throw new Error(`${route}: ${r.status} ${r.error || ''}`);
    const want = new Set(body.paths);
    const self = r.json.links?.self || `${AEM}/job/${org}/${site}/${ref}/${r.json.job.topic}/${r.json.job.name}`;
    for (let i = 0; i < 300; i += 1) {
      await wait(2000);
      const d = await call(`${self}/details`);
      if (d.json?.state === 'stopped') {
        const res = d.json.data?.resources || [];
        // a path the job never reported is a failure, not a success
        const seen = new Set(res.map((x) => x.path));
        return [...res, ...[...want].filter((x) => !seen.has(x)).map((x) => ({ path: x, status: 'missing' }))];
      }
    }
    throw new Error(`${route} job did not finish in 10 minutes`);
  };
  const bulk = async (action, paths) => {
    if (!paths.length) return { ok: true, failed: [] };
    const del = action === 'unpublish';
    const steps = del ? [['live', { paths, delete: true }], ['preview', { paths, delete: true }]]
      : [['preview', { paths, forceUpdate: true }], ...(action === 'publish' ? [['live', { paths, forceUpdate: true }]] : [])];
    const failed = [];
    for (const [route, body] of steps) {
      const res = await job(route, body);
      // unpublishing something that was never published (404) is fine
      res.filter((x) => !(typeof x.status === 'number' && (x.status < 300 || (del && x.status === 404)))).forEach((x) => failed.push(`${route} ${x.path} ${x.status}`));
    }
    return { ok: !failed.length, failed };
  };
  // destructive: only absolute, normalized paths; never the root
  // no encoded or backslash segments either: URL parsing would turn %2e%2e into .. and leave the site
  const safe = (p) => typeof p === 'string' && /^\/[^/]/.test(p) && !/\/\/|\/\.\.?(\/|$)|%|\\/.test(p)
    && new URL(`${DA}/source/${org}/${site}${p}`).pathname === `/source/${org}/${site}${p}`;
  const move = async (from, to) => {
    if (!safe(from) || !safe(to) || from === to) throw new Error(`refusing move ${from} → ${to}`);
    const body = new FormData();
    body.append('destination', `/${org}/${site}${to}`);
    const r = await call(`${DA}/move/${org}/${site}${from}`, { method: 'POST', body });
    if (r.status >= 300) throw new Error(`move ${from}: ${r.status} ${r.error || ''}`);
    return r.status;
  };

  if (op === 'whoami') {
    const p = await window.adobeIMS.getProfile?.();
    return { email: p?.email || null, hours: tok.expire ? Math.round((new Date(tok.expire) - Date.now()) / 36e5) : null };
  }
  if (!site) return { error: 'site is required' };
  if (op === 'list') return list(a.path, a.deep);
  if (op === 'move') return { status: await move(a.from, a.to) };
  if (op === 'bulk') return bulk(a.action, a.paths || []);
  if (op === 'status') {
    const r = await aem('GET', `/status/${org}/${site}/${ref}${a.path || '/'}`);
    return { preview: r.json?.preview?.status, live: r.json?.live?.status, error: r.error };
  }
  if (op === 'code') return (await aem('POST', `/code/${org}/${site}/${ref}/*`)).status;
  if (op === 'backup') {
    // The authoring kit stays; every base demo page, folder and fragment moves to /drafts/demo-backup,
    // unpublished first, so the site, search and the query index only show the customer's pages.
    const keep = a.keep || ['/docs', '/drafts', '/forms', '/fragments/404.html', '/icons', '/media',
      '/nav.html', '/footer.html', '/search.html', '/metadata.json', '/placeholders.json', '/redirects.json'];
    const kept = (p) => keep.some((k) => p === k || p.startsWith(`${k}/`));
    const holdsKept = (p) => keep.some((k) => k.startsWith(`${p}/`));
    const toMove = [];
    const plan = async (path) => {
      for (const x of await list(path)) {
        const hidden = x.path.split('/').pop().startsWith('.');
        if (!hidden && !kept(x.path)) { if (x.folder && holdsKept(x.path)) await plan(x.path); else toMove.push(x); }
      }
    };
    await plan('/');
    const files = [];
    for (const x of toMove) {
      if (x.folder) files.push(...(await list(x.path, true)).filter((f) => !f.folder).map((f) => f.path));
      else files.push(x.path);
    }
    const paths = [...new Set(files.filter((f) => /\.(html|json)$/.test(f)).map(web))];
    // nav and footer are rewritten for the customer: keep a copy of the base ones
    const copies = ['/nav.html', '/footer.html'];
    if (a.dryRun) return { move: toMove.map((x) => x.path), copy: copies, unpublish: paths.length };
    const unpublished = await bulk('unpublish', paths);
    // never move content whose URL may still be live: fix the failures (or pass force: true) and re-run
    if (!unpublished.ok && !a.force) return { ok: false, unpublished: paths.length, failed: unpublished.failed, moved: [] };
    const failed = [];
    const moved = [];
    for (const x of toMove) {
      await move(x.path, `/drafts/demo-backup${x.path}`).then(() => moved.push(x.path), (e) => failed.push(e.message));
    }
    for (const c of copies) {
      const src = await call(`${DA}/source/${org}/${site}${c}`);
      // CloneIt sites keep nav and footer in /fragments/, which moved with the backup: nothing to copy
      if (src.status === 404) continue;
      if (src.status !== 200) { failed.push(`copy ${c}: read ${src.status}`); continue; }
      const body = new FormData();
      body.append('data', new Blob([src.text], { type: 'text/html' }));
      const put = await call(`${DA}/source/${org}/${site}/drafts/demo-backup${c}`, { method: 'PUT', body });
      if (put.status >= 300) failed.push(`copy ${c}: write ${put.status}`);
    }
    return { ok: !failed.length, unpublished: paths.length, failed: [...unpublished.failed, ...failed], moved };
  }
  // DA sheets: single sheet { data: [...], ':type': 'sheet' } or multi-sheet { data: { data: [...] }, ':names' }
  const sheetData = (j) => (Array.isArray(j?.data) ? j.data : j?.data?.data || []);
  const putSheet = async (path, json) => {
    const body = new FormData();
    body.append('data', new Blob([JSON.stringify(json)], { type: 'application/json' }));
    return call(`${DA}/source/${org}/${site}${path}`, { method: 'PUT', body });
  };
  // keep the first version of a sheet we overwrite (never overwrite that backup)
  const backupOnce = async (path, text) => {
    const dest = `/drafts/demo-backup${path}`;
    if ((await call(`${DA}/source/${org}/${site}${dest}`)).status === 200) return dest;
    const body = new FormData();
    body.append('data', new Blob([text], { type: 'application/json' }));
    const r = await call(`${DA}/source/${org}/${site}${dest}`, { method: 'PUT', body });
    if (r.status >= 300) throw new Error(`backup ${path}: ${r.status}`);
    return dest;
  };
  const BASE_LEFTOVER = /scdemos\/demo\/|main--demo--scdemos|demo\.bbird\.live|frescopa/i;
  if (op === 'mergeMetadata') {
    const set = a.set || {};
    if (!Object.keys(set).length) return { error: 'pass set: { key: value } (site-wide values to merge)' };
    const src = await call(`${DA}/source/${org}/${site}/metadata.json`);
    if (src.status !== 200 && src.status !== 404) return { error: `read metadata.json: ${src.status}` };
    const json = src.status === 200 ? src.json : { total: 0, limit: 0, offset: 0, data: [], ':type': 'sheet' };
    const rows = sheetData(json);
    let row = rows.find((r) => ['**/**', '/**', '**'].includes(String(r.url ?? r.URL ?? '').trim()));
    const urlKey = rows[0] && 'URL' in rows[0] && !('url' in rows[0]) ? 'URL' : 'url';
    if (!row) { row = { [urlKey]: '**/**' }; rows.unshift(row); }
    const cols = new Set(rows.flatMap((r) => Object.keys(r)));
    const added = Object.keys(set).filter((k) => !cols.has(k));
    Object.assign(row, set);
    // every row needs every column, or the sheet renders ragged in DA
    const all = [...new Set([...cols, ...Object.keys(set)])];
    rows.forEach((r) => all.forEach((k) => { if (!(k in r)) r[k] = ''; }));
    const leftovers = Object.entries(row).filter(([, v]) => BASE_LEFTOVER.test(String(v))).map(([k, v]) => `${k}=${v}`);
    if (a.dryRun) return { row, added, leftovers };
    if (src.status === 200) await backupOnce('/metadata.json', src.text);
    if (Array.isArray(json.data)) Object.assign(json, { data: rows, total: rows.length, limit: rows.length });
    else Object.assign(json.data, { data: rows, total: rows.length, limit: rows.length });
    const put = await putSheet('/metadata.json', json);
    return { ok: put.status < 300, status: put.status, row, added, leftovers };
  }
  if (op === 'writeSheet') {
    if (!safe(a.path) || !a.path.endsWith('.json')) return { error: 'path must be an absolute /….json path' };
    if (!Array.isArray(a.rows) || !a.rows.length) return { error: 'rows must be a non-empty array of objects' };
    const cols = [...new Set(a.rows.flatMap((r) => Object.keys(r)))];
    const rows = a.rows.map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? ''])));
    const json = { total: rows.length, limit: rows.length, offset: 0, data: rows, ':type': 'sheet' };
    if (a.dryRun) return { path: a.path, columns: cols, rows: rows.length };
    const src = await call(`${DA}/source/${org}/${site}${a.path}`);
    const backup = src.status === 200 ? await backupOnce(a.path, src.text) : null;
    const put = await putSheet(a.path, json);
    if (put.status >= 300) return { ok: false, status: put.status, error: put.error };
    const back = await call(`${DA}/source/${org}/${site}${a.path}`);
    return { ok: sheetData(back.json).length === rows.length, rows: sheetData(back.json).length, backup };
  }
  if (op === 'putIcon') {
    if (!/^[a-z0-9-]+$/.test(a.name || '')) return { error: 'name must be lowercase letters, digits and dashes (e.g. logo)' };
    const svg = String(a.svg || '').trim();
    // parse it as XML and allow only static SVG: no scripts (in any namespace prefix), no handlers,
    // no foreignObject or style elements, links only to fragments or data images
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || root.namespaceURI !== SVG_NS || root.localName !== 'svg') return { error: 'svg must be well-formed SVG markup' };
    const ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'title', 'desc', 'use', 'image', 'symbol', 'pattern', 'filter', 'fegaussianblur', 'feoffset', 'feblend', 'fecolormatrix', 'feflood', 'fecomposite', 'femerge', 'femergenode']);
    const bad = [];
    [root, ...root.querySelectorAll('*')].forEach((el) => {
      if (el.namespaceURI !== SVG_NS || !ELEMENTS.has(el.localName.toLowerCase())) bad.push(`<${el.nodeName}>`);
      [...el.attributes].forEach((at) => {
        const v = at.value.trim();
        if (/^on/i.test(at.localName)) bad.push(`${at.name}=`);
        if (/^(href)$/i.test(at.localName) && !/^#|^data:image\/(png|jpe?g|gif|webp|avif);/i.test(v)) bad.push(`${at.name}="${v.slice(0, 30)}"`);
        // every url(...) target, quotes stripped, must be a local #fragment
        const external = [...v.matchAll(/url\(([^)]*)\)/gi)].some(([, u]) => !/^#/.test(u.trim().replace(/^(['"])(.*)\1$/, '$2').trim()));
        if (external || /javascript:|expression\(/i.test(v.replace(/\s+/g, ''))) bad.push(`${at.name}="${v.slice(0, 30)}"`);
      });
    });
    if (bad.length) return { error: `refusing: the SVG has active or external content: ${[...new Set(bad)].slice(0, 5).join(' ')}` };
    const path = `/icons/${a.name}.svg`;
    if (a.dryRun) return { path, bytes: svg.length };
    const src = await call(`${DA}/source/${org}/${site}${path}`);
    let backup = null;
    if (src.status === 200) {
      backup = `/drafts/demo-backup${path}`;
      if ((await call(`${DA}/source/${org}/${site}${backup}`)).status !== 200) {
        const b = new FormData();
        b.append('data', new Blob([src.text], { type: 'image/svg+xml' }));
        const r = await call(`${DA}/source/${org}/${site}${backup}`, { method: 'PUT', body: b });
        if (r.status >= 300) return { ok: false, error: `backup ${path}: ${r.status}` };
      }
    }
    const body = new FormData();
    body.append('data', new Blob([svg], { type: 'image/svg+xml' }));
    const put = await call(`${DA}/source/${org}/${site}${path}`, { method: 'PUT', body });
    if (put.status >= 300) return { ok: false, status: put.status, error: put.error };
    const preview = (await aem('POST', `/preview/${org}/${site}/${ref}${path}`)).status;
    const live = preview < 300 ? (await aem('POST', `/live/${org}/${site}/${ref}${path}`)).status : null;
    return { ok: preview < 300 && live < 300, path, backup, preview, live };
  }
  if (op === 'auditImages') {
    const paths = a.paths || [];
    if (!paths.length) return { error: 'pass paths: ["/en/", …] (web paths of the pages to audit)' };
    const own = `https://content.da.live/${org}/${site}/`;
    const max = a.maxBytes || 2000000;
    const images = new Map();
    const missing = [];
    for (const p of paths) {
      const doc = `${p.endsWith('/') ? `${p}index` : p}.html`;
      if (!safe(doc)) { missing.push(`${p} (invalid path)`); continue; }
      const r = await call(`${DA}/source/${org}/${site}${doc}`);
      if (r.status !== 200) { missing.push(`${p} ${r.status}`); continue; }
      new DOMParser().parseFromString(r.text, 'text/html').querySelectorAll('img[src]').forEach((img) => {
        const src = img.getAttribute('src');
        if (!images.has(src)) images.set(src, new Set());
        images.get(src).add(p);
      });
    }
    const external = [];
    const broken = [];
    const large = [];
    const list2 = [...images.keys()];
    for (let i = 0; i < list2.length; i += 8) {
      await Promise.all(list2.slice(i, i + 8).map(async (src) => {
        const where = [...images.get(src)].join(', ');
        if (!src.startsWith(own)) external.push({ src, pages: where });
        try {
          const r = await fetch(src, src.startsWith(own) ? { headers: auth } : {});
          const len = Number(r.headers.get('content-length')) || (await r.blob()).size;
          if (!r.ok) broken.push({ src, status: r.status, pages: where });
          else if (len > max) large.push({ src, bytes: len, pages: where });
        } catch (e) { broken.push({ src, status: e.message, pages: where }); }
      }));
    }
    return {
      ok: !missing.length && !external.length && !broken.length, pages: paths.length - missing.length, missing, unique: images.size, external, broken, large,
    };
  }
  if (op === 'purgeBackup') {
    // final cleanup, only after a successful migration (parity.mjs exit 0), only inside the backup folder
    if (a.confirm !== 'parity-complete') return { error: "refusing: pass confirm: 'parity-complete' after parity.mjs exits 0" };
    const root = '/drafts/demo-backup';
    let items;
    try { items = await list(root, true); } catch (e) { return /404/.test(e.message) ? { ok: true, deleted: 0, failed: [], note: 'no backup folder' } : { error: e.message }; }
    // files first, then folders deepest-first, so every DELETE targets an empty folder
    const order = [...items.filter((x) => !x.folder), ...items.filter((x) => x.folder).sort((x, y) => y.path.length - x.path.length), { path: root, folder: true }];
    if (order.some((x) => !(x.path === root || x.path.startsWith(`${root}/`)) || !safe(x.path))) return { error: 'refusing: path outside the backup folder' };
    if (a.dryRun) return { delete: order.length, sample: order.slice(0, 5).map((x) => x.path) };
    const failed = [];
    for (const x of order) {
      const r = await call(`${DA}/source/${org}/${site}${x.path}`, { method: 'DELETE' });
      if (r.status >= 300 && r.status !== 404) failed.push(`${x.path} ${r.status}`);
    }
    return { ok: !failed.length, deleted: order.length - failed.length, failed };
  }
  return { error: `unknown op ${op}` };
};
