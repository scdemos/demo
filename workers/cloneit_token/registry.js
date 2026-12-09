// The demo registry: DA <org>/demo-registry/demos.json, one row per created demo (date, site, template,
// customer, requester, repo). It's an audit log, so a delete doesn't remove the rows: it dates them `deleted`.
// A row without `deleted` is a demo that may still have something left, also once its repo is gone.

export const REGISTRY = { site: 'demo-registry', path: 'demos.json' };

const EMPTY = () => ({
  total: 0, limit: 0, offset: 0, data: [], ':type': 'sheet',
});
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * The registry from its text: `{ doc, sheet }`, `sheet` being the rows' sheet inside `doc` (the file itself,
 * or the first sheet of a multi-sheet file). Null when the text isn't a sheet; no text is an empty registry.
 */
export function parseRegistryDoc(text) {
  if (text === null || text === undefined || text === '') {
    const doc = EMPTY();
    return { doc, sheet: doc };
  }
  let j = null;
  try { j = JSON.parse(text); } catch { return null; }
  if (Array.isArray(j?.data)) return { doc: j, sheet: j };
  const first = j?.[':names']?.[0];
  if (Array.isArray(j?.[first]?.data)) return { doc: j, sheet: j[first] };
  if (Array.isArray(j?.data?.data)) return { doc: j, sheet: j.data };
  return null;
}

/** The registry's rows sheet (empty when it can't be read as one). */
export function parseRegistry(text) {
  return parseRegistryDoc(text)?.sheet || EMPTY();
}

/** The demos the registry still has, by site: the latest row of each site that isn't dated `deleted`. */
export function openDemos(sheet) {
  const open = new Map();
  sheet.data.forEach((row) => {
    const site = String(row?.site || '').trim().toLowerCase();
    if (!site) return;
    if (row.deleted) open.delete(site);
    else open.set(site, row);
  });
  return open;
}

/** Dates every open row of `site` deleted; false when there was none. */
export function markDeleted(sheet, site, at) {
  let changed = false;
  sheet.data.forEach((row) => {
    if (String(row?.site || '').trim().toLowerCase() === site && !row.deleted) {
      Object.assign(row, { deleted: at });
      changed = true;
    }
  });
  return changed;
}

/** The registry's rows sheet; a failed read or a file that isn't a sheet throws (empty would hide demos). */
export async function readRegistry(platform) {
  const parsed = parseRegistryDoc((await platform.readContentVersion(REGISTRY.site, REGISTRY.path)).text);
  if (!parsed) throw Object.assign(new Error('registry_not_a_sheet'), { status: 502 });
  return parsed.sheet;
}

/**
 * Changes the registry with `change(sheet)` (true when it changed something), written only if nobody wrote it
 * since it was read, and tried again if somebody did. Returns whether it changed.
 */
export async function updateRegistry(platform, change, { tries = 5, wait = sleep } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const { text, version } = await platform.readContentVersion(REGISTRY.site, REGISTRY.path);
    // without a version the write couldn't check that nobody wrote it meanwhile: don't risk losing a row
    if (text !== null && !version) throw Object.assign(new Error('registry_unversioned'), { status: 502 });
    const parsed = parseRegistryDoc(text);
    // never write over a file that isn't a sheet: it would lose the log
    if (!parsed) throw Object.assign(new Error('registry_not_a_sheet'), { status: 502 });
    const { doc, sheet } = parsed;
    if (!change(sheet)) return false;
    Object.assign(sheet, { total: sheet.data.length, limit: sheet.data.length });
    if (await platform.writeContentIf(REGISTRY.site, REGISTRY.path, JSON.stringify(doc), version)) return true;
    await wait(300 * (i + 1));
  }
  throw Object.assign(new Error('registry_write_conflict'), { status: 409 });
}
