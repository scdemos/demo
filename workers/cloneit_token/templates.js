// The sites CloneIt can clone from: a DA sheet, one row per template site (site, title, description, status,
// skip, audience). Skip lists the template's paths a clone leaves out, comma-separated (e.g. "/de, /en/internal").
// Only Demo Admins can write it (demo-registry), since it decides what may be copied. Status "test" keeps a
// new template to demo admins until it's ready; blank or "live" is for everyone. The first live row is the
// default template; every row, test or live, is protected from being overwritten, cloned over or deleted.
// Audience "public" offers a template to people outside Adobe too (audience.js, when PUBLIC_ACCESS lets them
// in); blank or "internal" keeps it to Adobe people.

export const TEMPLATES = { site: 'demo-registry', path: 'templates.json' };
const SITE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CACHE_MS = 60 * 1000;
const SKIP_RE = /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/;

/** The paths of a skip cell ("/de, /en/internal/"), as paths relative to the template ("de", "en/internal"). */
export function parseSkip(cell) {
  return [...new Set(String(cell || '').split(/[,\n]/)
    .map((p) => p.trim().toLowerCase().replace(/^\/+|\/+$/g, '').replace(/\.html$/, ''))
    .filter((p) => SKIP_RE.test(p) && !p.split('/').some((part) => /^\.+$/.test(part))))];
}

let cache = null; // { at, templates }

/** The template rows of a sheet (single or the first sheet of a multi-sheet file), checked and deduplicated. */
export function parseTemplates(text) {
  let json = null;
  try { json = JSON.parse(text); } catch { return []; }
  const first = json?.[':names']?.[0];
  const rows = Array.isArray(json?.data) ? json.data : json?.[first]?.data;
  if (!Array.isArray(rows)) return [];
  const seen = new Set();
  return rows.flatMap((row) => {
    const get = (key) => String(Object.entries(row || {}).find(([k]) => k.toLowerCase() === key)?.[1] ?? '').trim();
    const site = get('site').toLowerCase();
    if (!SITE_RE.test(site) || site.length > 50 || seen.has(site)) return [];
    seen.add(site);
    return [{
      site, title: get('title') || site, description: get('description'), status: get('status').toLowerCase() === 'test' ? 'test' : 'live',
      skip: parseSkip(get('skip')),
      audience: get('audience').toLowerCase() === 'public' ? 'public' : 'internal',
    }];
  });
}

const fail = (message, status) => Object.assign(new Error(message), { status });

/** The templates, read from DA with the technical account and kept for a minute. Never empty. */
export async function loadTemplates(env, adminFetch, now = Date.now()) {
  if (cache && now - cache.at < CACHE_MS) return cache.templates;
  const org = env.ORG || 'scdemos';
  const res = await adminFetch('da', `/source/${org}/${TEMPLATES.site}/${TEMPLATES.path}`);
  if (res.status === 404) throw fail('templates_not_configured', 503);
  if (!res.ok) throw fail(`templates_read_failed_${res.status}`, 502);
  const templates = parseTemplates(await res.text());
  if (!templates.length) throw fail('templates_not_configured', 503);
  cache = { at: now, templates };
  return templates;
}

/** For tests. */
export function resetTemplatesCache() { cache = null; }

/**
 * The templates a caller may use: the live ones, and for demo admins the ones in test too. People outside
 * Adobe (`external`) get only live templates whose audience is public.
 */
export function visibleTemplates(templates, isAdmin, external = false) {
  if (external) return templates.filter((t) => t.status !== 'test' && t.audience === 'public');
  return isAdmin ? templates : templates.filter((t) => t.status !== 'test');
}

/** The template a caller asked for (by site name), or the first live one when they didn't ask. */
export function pickTemplate(templates, asked) {
  if (asked === undefined || asked === null || asked === '') {
    const found = templates.find((t) => t.status !== 'test') || templates[0];
    if (!found) throw fail('templates_not_configured', 503);
    return found;
  }
  const name = typeof asked === 'string' ? asked.trim().toLowerCase() : '';
  const found = templates.find((t) => t.site === name);
  if (!found) throw fail('unknown_template', 400);
  return found;
}
