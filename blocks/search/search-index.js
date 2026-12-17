/*
 * In-browser full-text index: BM25 ranking over weighted fields, with exact, prefix and
 * typo-tolerant (Damerau-Levenshtein) matches, locale-aware words and stop words, and
 * optional synonyms. Ported from https://github.com/klcodanr/fuzzy-site-search
 * (blocks/site-search/core.js and tokenizer.js, Apache-2.0); stop words: stop-words/LICENSE.txt.
 */

const STOP_WORDS = {
  da: () => import('./stop-words/da.js'),
  de: () => import('./stop-words/de.js'),
  en: () => import('./stop-words/en.js'),
  es: () => import('./stop-words/es.js'),
  fr: () => import('./stop-words/fr.js'),
  it: () => import('./stop-words/it.js'),
  nl: () => import('./stop-words/nl.js'),
  no: () => import('./stop-words/no.js'),
  'pt-br': () => import('./stop-words/pt-br.js'),
  pt: () => import('./stop-words/pt.js'),
  ru: () => import('./stop-words/ru.js'),
  sv: () => import('./stop-words/sv.js'),
};

// a synonym match counts a little less than the word the visitor typed
const SYNONYM_QUALITY = 0.9;
// limits on an authored synonyms sheet
const MAX_GROUPS = 500;
const MAX_GROUP_WORDS = 20;

/**
 * Words of a text, each with its original spelling and a lowercase form without accents.
 * @param {string} locale
 * @param {Set<string>} [stopWords] normalized words to leave out
 */
export function createTokenizer(locale, stopWords = new Set()) {
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
  const forEachToken = (value, visit) => {
    [...segmenter.segment(String(value ?? ''))].forEach(({ segment, isWordLike }) => {
      if (!isWordLike) return;
      const normalized = segment.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
      if (!stopWords.has(normalized)) visit(segment, normalized);
    });
  };
  const tokenize = (value) => {
    const tokens = [];
    forEachToken(value, (text, normalized) => tokens.push({ text, normalized }));
    return tokens;
  };
  return { tokenize, forEachToken };
}

const stopWordCache = new Map();

/** The stop words of a locale (only that language's list is loaded). */
function getStopWords(locale) {
  const [language, region] = String(locale).replace(/_/g, '-').toLowerCase().split('-');
  let key = language;
  if (language === 'pt' && region === 'br') key = 'pt-br';
  if (language === 'nb') key = 'no';
  if (!STOP_WORDS[key]) return Promise.resolve(new Set());
  if (!stopWordCache.has(key)) {
    const { tokenize } = createTokenizer(locale);
    stopWordCache.set(key, STOP_WORDS[key]()
      .then(({ default: words }) => new Set(tokenize(words).map((t) => t.normalized)))
      .catch(() => new Set()));
  }
  return stopWordCache.get(key);
}

/** Edit distance where swapping two neighbouring letters is one edit; capped at max + 1. */
function editDistance(first, second, max) {
  if (Math.abs(first.length - second.length) > max) return max + 1;
  const cap = max + 1;
  let beforePrevious = Array(second.length + 1).fill(cap);
  let previous = Array(second.length + 1).fill(cap);
  for (let j = 0; j <= second.length && j <= max; j += 1) previous[j] = j;
  for (let i = 1; i <= first.length; i += 1) {
    const current = Array(second.length + 1).fill(cap);
    if (i <= max) current[0] = i;
    let rowMin = current[0];
    const end = Math.min(second.length, i + max);
    for (let j = Math.max(1, i - max); j <= end; j += 1) {
      const cost = first[i - 1] === second[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && first[i - 1] === second[j - 2] && first[i - 2] === second[j - 1]) {
        current[j] = Math.min(current[j], beforePrevious[j - 2] + 1);
      }
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > max) return cap;
    beforePrevious = previous;
    previous = current;
  }
  return Math.min(previous[second.length], cap);
}

class FieldIndex {
  #terms = new Map();

  #byLength = new Map();

  #lengths = [];

  #totalLength = 0;

  constructor({ name, weight = 1, get }, tokenizer) {
    this.name = name;
    this.weight = weight;
    this.get = get || ((doc) => doc[name]);
    this.tokenizer = tokenizer;
  }

  add(doc, docIndex) {
    let position = 0;
    this.tokenizer.forEachToken(this.get(doc), (text, normalized) => {
      let term = this.#terms.get(normalized);
      if (!term) {
        term = { normalized, docFrequency: 0, postings: [] };
        this.#terms.set(normalized, term);
        if (!this.#byLength.has(normalized.length)) this.#byLength.set(normalized.length, []);
        this.#byLength.get(normalized.length).push(term);
      }
      // postings: flat [docIndex, frequency] pairs
      const last = term.postings.length - 2;
      if (last >= 0 && term.postings[last] === docIndex) {
        term.postings[last + 1] += 1;
      } else {
        term.docFrequency += 1;
        term.postings.push(docIndex, 1);
      }
      position += 1;
    });
    this.#lengths[docIndex] = position;
    this.#totalLength += position;
  }

  #score(term, docIndex, frequency, quality) {
    const docs = this.#lengths.length;
    const averageLength = this.#totalLength / docs || 1;
    const idf = Math.log1p((docs - term.docFrequency + 0.5) / (term.docFrequency + 0.5));
    const k1 = 1.2;
    const b = 0.75;
    const norm = 1 - b + b * ((this.#lengths[docIndex] || 0) / averageLength);
    return idf * ((frequency * (k1 + 1)) / (frequency + k1 * norm)) * quality * this.weight;
  }

  #collect(found, term, quality) {
    for (let i = 0; i < term.postings.length; i += 2) {
      const docIndex = term.postings[i];
      const score = this.#score(term, docIndex, term.postings[i + 1], quality);
      if (score > (found.get(docIndex)?.score || 0)) {
        found.set(docIndex, { score, field: this.name, term: term.normalized });
      }
    }
  }

  /** Best match per document for one query word: exact, else prefix, else a near spelling. */
  find(word, factor, found = new Map()) {
    const direct = new Set();
    this.#terms.forEach((term) => {
      let quality = 0;
      if (term.normalized === word) quality = 1;
      else if (word.length > 2 && term.normalized.startsWith(word)) quality = 0.85;
      if (!quality) return;
      direct.add(term);
      this.#collect(found, term, quality * factor);
    });
    if (word.length < 3) return found;
    const max = word.length >= 8 ? 2 : 1;
    const directDocs = new Set(found.keys());
    for (let length = Math.max(3, word.length - max); length <= word.length + max; length += 1) {
      (this.#byLength.get(length) || []).forEach((term) => {
        if (direct.has(term)) return;
        const distance = editDistance(word, term.normalized, max);
        if (distance > max) return;
        // near spellings only count for documents without a direct match
        const fuzzy = new Map();
        this.#collect(fuzzy, term, (0.5 - distance * 0.1) * factor);
        fuzzy.forEach((match, docIndex) => {
          if (!directDocs.has(docIndex) && match.score > (found.get(docIndex)?.score || 0)) {
            found.set(docIndex, match);
          }
        });
      });
    }
    return found;
  }
}

/**
 * @typedef {object} SearchResult
 * @property {object} document
 * @property {number} score
 * @property {number} matched how many query words the document matches
 * @property {Array<{field: string, text: string, term: string}>} matches
 */
export class SearchIndex {
  #docs = [];

  #fields;

  #synonyms = new Map();

  /**
   * @param {object} options
   * @param {Array<{name: string, weight?: number, get?: (doc: object) => string}>} options.fields
   * @param {object} options.tokenizer from createTokenizer
   */
  constructor({ fields, tokenizer }) {
    this.tokenizer = tokenizer;
    this.#fields = fields.map((field) => new FieldIndex(field, tokenizer));
  }

  /**
   * An index for a locale, with its stop words loaded.
   * @param {{fields: Array, locale?: string}} options
   */
  static async create({ fields, locale = 'en' }) {
    const stopWords = await getStopWords(locale);
    return new SearchIndex({ fields, tokenizer: createTokenizer(locale, stopWords) });
  }

  add(doc) {
    const docIndex = this.#docs.length;
    this.#docs.push(doc);
    this.#fields.forEach((field) => field.add(doc, docIndex));
  }

  /**
   * Groups of words that mean the same; a query word also matches the rest of its group.
   * Entries of more than one word are left out.
   * @param {string[][]} groups
   */
  setSynonyms(groups = []) {
    this.synonymGroups = groups;
    // word -> its groups (each group kept once, at most MAX_GROUP_WORDS words)
    this.#synonyms = new Map();
    groups.slice(0, MAX_GROUPS).forEach((group) => {
      const words = [...new Set(group.map((entry) => this.tokenizer.tokenize(entry))
        .filter((tokens) => tokens.length === 1)
        .map(([token]) => token.normalized))].slice(0, MAX_GROUP_WORDS);
      if (words.length < 2) return;
      words.forEach((word) => {
        if (!this.#synonyms.has(word)) this.#synonyms.set(word, []);
        this.#synonyms.get(word).push(words);
      });
    });
  }

  #alternatives(word) {
    const others = new Set((this.#synonyms.get(word) || []).flat());
    others.delete(word);
    return [...others];
  }

  /** The query words that count (stop words and single letters left out). */
  queryWords(query) {
    return this.tokenizer.tokenize(query).filter(({ normalized }) => normalized.length > 1);
  }

  /**
   * Documents matching at least one query word, best first.
   * @param {string} query
   * @returns {SearchResult[]}
   */
  search(query) {
    const results = new Map();
    this.queryWords(query).forEach((token) => {
      const best = new Map();
      const alternatives = [[token.normalized, 1],
        ...this.#alternatives(token.normalized).map((w) => [w, SYNONYM_QUALITY])];
      this.#fields.forEach((field) => {
        const found = new Map();
        alternatives.forEach(([word, factor]) => field.find(word, factor, found));
        found.forEach((match, docIndex) => {
          if (match.score > (best.get(docIndex)?.score || 0)) best.set(docIndex, match);
        });
      });
      best.forEach((match, docIndex) => {
        const result = results.get(docIndex) || {
          document: this.#docs[docIndex], docIndex, score: 0, matched: 0, matches: [],
        };
        result.score += match.score;
        result.matched += 1;
        result.matches.push({ field: match.field, text: token.text, term: match.term });
        results.set(docIndex, result);
      });
    });
    return [...results.values()]
      .sort((a, b) => b.score - a.score || b.matched - a.matched || a.docIndex - b.docIndex)
      .map(({
        document, score, matched, matches,
      }) => ({
        document, score, matched, matches,
      }));
  }
}
