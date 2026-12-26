// The partners PUBLIC_ACCESS "partners" lets in: a DA sheet next to the templates, one row per partner, so demo
// admins add and remove them without a deploy. Column `partner`: an email (jane@gmail.com) or a whole domain
// (@partnerco.com); any other columns (who, why, until) are notes for people. Only demo admins can write
// demo-registry. The worker reads it with its technical account and keeps it for a minute.

export const PARTNERS = { site: 'demo-registry', path: 'partners.json' };
const CACHE_MS = 60 * 1000;
const EMAIL_RE = /^[^@\s,*/]+@[^@\s,*/]+\.[^@\s,*/]+$/;
const DOMAIN_RE = /^@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

let cache = null; // { at, partners }

/** The rows sheet of a file (single or the first sheet of a multi-sheet file); null when it isn't one. */
function rowsSheet(text) {
  let json = null;
  try { json = JSON.parse(text); } catch { return null; }
  const sheet = Array.isArray(json?.data) ? json : json?.[json?.[':names']?.[0]];
  return Array.isArray(sheet?.data) ? sheet : null;
}

const partnerOf = (row) => String(Object.entries(row || {})
  .find(([k]) => k.toLowerCase() === 'partner')?.[1] ?? '').trim().toLowerCase();
const isValid = (p) => EMAIL_RE.test(p) || DOMAIN_RE.test(p);

/** The partner entries of a sheet: lower case, valid ones only. */
export function parsePartners(text) {
  return [...new Set((rowsSheet(text)?.data || []).map(partnerOf).filter(isValid))];
}

const fail = (message) => Object.assign(new Error(message), { status: 503 });

/** DA's answer for the sheet: 200 or 404; anything else throws 503. */
async function readSheet(env, adminFetch) {
  let res;
  try {
    res = await adminFetch('da', `/source/${env.ORG || 'scdemos'}/${PARTNERS.site}/${PARTNERS.path}`);
  } catch {
    throw fail('partners_read_failed_network');
  }
  if (!res.ok && res.status !== 404) throw fail(`partners_read_failed_${res.status}`);
  return res;
}

/**
 * The partners, read from DA and kept for a minute (`fresh`: read again now). No sheet: none. A sheet DA can't
 * read: 503.
 */
export async function loadPartners(env, adminFetch, { now = Date.now(), fresh = false } = {}) {
  if (!fresh && cache && now - cache.at < CACHE_MS) return cache.partners;
  const res = await readSheet(env, adminFetch);
  if (res.status === 404) {
    cache = { at: now, partners: [] };
    return [];
  }
  const partners = parsePartners(await res.text());
  cache = { at: now, partners };
  return partners;
}

// EMAIL_RE takes "jane@gmail.com;" for an address nobody has, so Jane would look gone
const PLAIN_EMAIL_RE = /^[a-z\d][a-z\d._%+'&-]*@[a-z\d-]+(\.[a-z\d-]+)+$/;

/**
 * The partners as the sheet lists them now, for deciding who left: throws unless every row that has something in it
 * is a partner. A sheet that's missing, empty, cut short or has a typo would make partners look gone.
 */
export async function currentPartners(env, adminFetch) {
  const res = await readSheet(env, adminFetch);
  if (res.status === 404) throw fail('partners_sheet_missing');
  const sheet = rowsSheet(await res.text());
  if (!sheet) throw fail('partners_sheet_unreadable');
  if (Number(sheet.total) > sheet.data.length) throw fail('partners_sheet_incomplete');
  const filled = sheet.data.filter((row) => !row || typeof row !== 'object' || Object.values(row).some((v) => String(v ?? '').trim()));
  if (!filled.length) throw fail('partners_sheet_empty');
  const partners = filled.map(partnerOf);
  if (!partners.every((p) => !p.endsWith('-') && (PLAIN_EMAIL_RE.test(p) || DOMAIN_RE.test(p)))) throw fail('partners_sheet_invalid_row');
  return [...new Set(partners)];
}

/** For tests. */
export function resetPartnersCache() { cache = null; }
