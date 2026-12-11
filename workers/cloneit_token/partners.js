// The partners PUBLIC_ACCESS "partners" lets in: a DA sheet next to the templates, one row per partner, so demo
// admins add and remove them without a deploy. Column `partner`: an email (jane@gmail.com) or a whole domain
// (@partnerco.com); any other columns (who, why, until) are notes for people. Only demo admins can write
// demo-registry. The worker reads it with its technical account and keeps it for a minute.

export const PARTNERS = { site: 'demo-registry', path: 'partners.json' };
const CACHE_MS = 60 * 1000;
const EMAIL_RE = /^[^@\s,*/]+@[^@\s,*/]+\.[^@\s,*/]+$/;
const DOMAIN_RE = /^@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

let cache = null; // { at, partners }

/** The partner entries of a sheet (single or the first sheet of a multi-sheet file): lower case, valid ones only. */
export function parsePartners(text) {
  let json = null;
  try { json = JSON.parse(text); } catch { return []; }
  const first = json?.[':names']?.[0];
  const rows = Array.isArray(json?.data) ? json.data : json?.[first]?.data;
  if (!Array.isArray(rows)) return [];
  return [...new Set(rows.map((row) => String(Object.entries(row || {})
    .find(([k]) => k.toLowerCase() === 'partner')?.[1] ?? '').trim().toLowerCase())
    .filter((p) => EMAIL_RE.test(p) || DOMAIN_RE.test(p)))];
}

/** The partners, read from DA and kept for a minute. No sheet: none. A sheet DA can't read: 503. */
export async function loadPartners(env, adminFetch, now = Date.now()) {
  if (cache && now - cache.at < CACHE_MS) return cache.partners;
  const org = env.ORG || 'scdemos';
  const unavailable = (why) => Object.assign(new Error(`partners_read_failed_${why}`), { status: 503 });
  let res;
  try {
    res = await adminFetch('da', `/source/${org}/${PARTNERS.site}/${PARTNERS.path}`);
  } catch {
    throw unavailable('network');
  }
  if (res.status === 404) {
    cache = { at: now, partners: [] };
    return [];
  }
  if (!res.ok) throw unavailable(res.status);
  const partners = parsePartners(await res.text());
  cache = { at: now, partners };
  return partners;
}

/** For tests. */
export function resetPartnersCache() { cache = null; }
