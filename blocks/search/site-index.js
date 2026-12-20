/*
 * The site's pages as a search index, shared by the keyword results and the answer of the
 * search block. Rows come from the query index, or the index the block's `source` row links
 * to; a `content` column, when the index has one, is searched too. `paths` and
 * `exclude-paths` rows (comma-separated path prefixes) limit the pages. The `synonyms` row
 * links to a sheet whose rows each list words that mean the same, separated by commas.
 * Row names follow the site-search block (github.com/klcodanr/fuzzy-site-search).
 */
import { createTag, getMarket, inCurrentMarket, parseKeywords } from '../../scripts/shared.js';
import { SearchIndex } from './search-index.js';

const PAGE_SIZE = 500;
const MAX_ROWS = 20000;

const FIELDS = [
  { name: 'title', weight: 3 },
  { name: 'description', weight: 1 },
  { name: 'keywords', weight: 1, get: (row) => parseKeywords(String(row.keywords || '')).join(' ') },
  { name: 'path', weight: 0.5, get: (row) => String(row.path || '').split('/').join(' ') },
  { name: 'content', weight: 0.5 },
];

const rowsCache = new Map();
const indexCache = new Map();

/** All rows of a JSON index, page by page. */
function fetchRows(url) {
  if (!rowsCache.has(url)) {
    const load = async (offset, acc) => {
      const page = new URL(url, window.location.href);
      page.searchParams.set('offset', offset);
      page.searchParams.set('limit', PAGE_SIZE);
      const resp = await fetch(page);
      if (!resp.ok) throw new Error(`${url}: ${resp.status}`);
      const json = await resp.json();
      const rows = json?.data || [];
      // a source that ignores offset says so in its offset, or returns the first page again
      const reported = Number(json?.offset);
      const ignored = Number.isFinite(reported) ? reported !== offset
        : offset > 0 && JSON.stringify(rows) === JSON.stringify(acc.slice(0, rows.length));
      if (ignored) return acc;
      const next = [...acc, ...rows];
      // stop at the reported total, or when a source ignores offset and returns all it has
      const total = Number(json?.total);
      const more = Number.isFinite(total) ? next.length < total : rows.length === PAGE_SIZE;
      if (more && next.length >= MAX_ROWS) {
        console.warn(`Search covers the first ${MAX_ROWS} rows of ${url}.`);
        return next;
      }
      return more && rows.length ? load(offset + rows.length, next) : next;
    };
    rowsCache.set(url, load(0, []).catch((error) => {
      rowsCache.delete(url);
      throw error;
    }));
  }
  return rowsCache.get(url);
}

async function fetchSynonyms(url) {
  if (!url) return [];
  try {
    const rows = await fetchRows(url);
    return rows.map((row) => Object.values(row).flatMap((cell) => String(cell || '').split(',')))
      .map((words) => words.map((w) => w.trim()).filter(Boolean))
      .filter((words) => words.length > 1);
  } catch {
    return []; // search works without synonyms
  }
}

/**
 * A plain path of this site: no query, fragment, control character or backslash, and one the
 * browser keeps as it is (no dot segments, no other host).
 */
export function isPagePath(path) {
  // eslint-disable-next-line no-control-regex
  if (typeof path !== 'string' || !path.startsWith('/') || /[\u0000-\u001f\u007f\\?#]/.test(path)) return false;
  try {
    const url = new URL(path, window.location.origin);
    return url.origin === window.location.origin && url.pathname === path;
  } catch {
    return false;
  }
}

const containsAny = (row, words) => {
  const rowKeywords = parseKeywords(String(row.keywords || ''));
  return words.some((k) => rowKeywords.some((rk) => rk === k || rk.includes(k)));
};

/**
 * The pages a search block covers: listed in the index with a title, in this market, with one
 * of the block's keywords (when it has any) and none of its excluded keywords.
 * @param {object} config block config
 * @returns {Promise<{rows: object[], index: SearchIndex}>}
 */
export function loadSiteIndex(config) {
  // a cell of several paragraphs reads as a list
  const value = (key) => [config[key] || ''].flat().join(',');
  const first = (key) => String([config[key] || ''].flat()[0]);
  // a source row that isn't a JSON index (older pages) leaves the default
  const source = /\.json(\?|#|$)/.test(first('source')) ? first('source') : '';
  const url = source || `${getMarket().base}/query-index.json`;
  const keywords = parseKeywords(value('keywords'));
  const excluded = parseKeywords(value('excluded-keywords'));
  const prefixes = (k) => value(k).split(',').map((p) => p.trim()).filter(Boolean);
  const paths = prefixes('paths');
  const excludedPaths = prefixes('exclude-paths');
  const key = JSON.stringify([url, first('synonyms'), keywords, excluded, paths, excludedPaths]);
  if (!indexCache.has(key)) {
    indexCache.set(key, (async () => {
      const [all, synonyms, index] = await Promise.all([
        fetchRows(url),
        fetchSynonyms(first('synonyms')),
        SearchIndex.create({ fields: FIELDS, locale: document.documentElement.lang || 'en' }),
      ]);
      const seen = new Set();
      const rows = all.filter((row) => {
        if (!isPagePath(row?.path) || !String(row.title || '').trim() || seen.has(row.path)) return false;
        seen.add(row.path);
        return inCurrentMarket(row.path)
          && (!paths.length || paths.some((p) => row.path.startsWith(p)))
          && !excludedPaths.some((p) => row.path.startsWith(p))
          && (!keywords.length || containsAny(row, keywords))
          && !containsAny(row, excluded);
      });
      rows.forEach((row) => index.add(row));
      index.setSynonyms(synonyms);
      return { rows, index };
    })().catch((error) => {
      indexCache.delete(key);
      throw error;
    }));
  }
  return indexCache.get(key);
}

/**
 * Search results for a query: every query word has to match. When loose, for natural-language
 * questions, results match as many words as the best match does, less one for every four words
 * of a long question, and never fewer than half of them: a common word ("content") alone doesn't
 * bring in pages when other pages match the whole query.
 * @param {SearchIndex} index
 * @param {string} query
 * @param {boolean} loose
 */
export function searchIndex(index, query, loose = false) {
  const words = index.queryWords(query).length;
  if (!words) return [];
  const results = index.search(query);
  const best = Math.max(0, ...results.map((result) => result.matched));
  const needed = loose ? Math.max(Math.ceil(words / 2), best - Math.floor(words / 4)) : words;
  return results.filter((result) => result.matched >= needed);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Wraps the given words in <mark> inside the element's text (text only, never as HTML).
 * @param {Element} element
 * @param {string[]} words
 */
export function highlight(element, words) {
  const unique = [...new Set(words.filter((w) => w && w.length > 1))].sort((a, b) => b.length - a.length);
  if (!unique.length || !element.textContent) return;
  const pattern = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'giu');
  const parts = element.textContent.split(pattern);
  if (parts.length < 2) return;
  element.textContent = '';
  parts.forEach((part, i) => {
    if (!part) return;
    element.append(i % 2 ? createTag('mark', {}, part) : document.createTextNode(part));
  });
}

/** The words a result matched, for highlighting. */
export const matchedWords = (result) => (result?.matches || []).flatMap((m) => [m.text, m.term]);
