// Text helpers shared by the index and the query parser.
// Nothing in this file knows about companies: it only knows about words.

/** Short forms people type for the legal part of a company name. */
const ALIASES = new Map([
  ['pvt', 'private'],
  ['ltd', 'limited'],
]);

/** Words that say what kind of company it is, not which company it is. */
export const FILLER_WORDS = new Set(['private', 'limited', 'india', 'llp', 'company']);

/** Lower-case and strip accents, so "Société" and "societe" compare equal. */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

/**
 * Split a name or a query into words.
 * Each word keeps its position in the original text (for highlighting) and a
 * normalised form (for matching): "Pvt." and "Private" both become "private".
 */
export function tokenize(text) {
  const source = String(text ?? '');
  const tokens = [];
  for (const match of source.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const folded = fold(match[0]);
    if (!folded) continue;
    tokens.push({
      norm: ALIASES.get(folded) ?? folded,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  // "(P) Ltd" means Private Limited and "(I) Pvt Ltd" means India Private Limited,
  // but a lone "p" or "i" only means that when the legal words follow it.
  for (let i = 0; i < tokens.length - 1; i++) {
    const next = tokens[i + 1].norm;
    if (tokens[i].norm === 'i' && (next === 'p' || next === 'private' || next === 'limited')) {
      tokens[i].norm = 'india';
    } else if (tokens[i].norm === 'p' && next === 'limited') {
      tokens[i].norm = 'private';
    }
  }
  return tokens;
}

/**
 * Number of single-character edits (insert, delete, replace, or swap two
 * neighbours) needed to turn `a` into `b`. Stops early and returns `max + 1`
 * once the answer is known to be larger than `max`.
 */
export function editDistance(a, b, max = Infinity) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (!la) return lb;
  if (!lb) return la;

  let twoBack = null;
  let previous = Array.from({ length: lb + 1 }, (_, j) => j);
  let current = new Array(lb + 1);

  for (let i = 1; i <= la; i++) {
    current[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (twoBack && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, twoBack[j - 2] + 1); // swapped neighbours, e.g. "indai"
      }
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    const spare = twoBack ?? new Array(lb + 1);
    twoBack = previous;
    previous = current;
    current = spare;
  }
  return previous[lb];
}

/**
 * Find the part of `text` that is closest to `pattern`, allowing up to `max`
 * edits. Used for company numbers, where someone may mistype one character of
 * a long code or only know a piece of it.
 * Returns { distance, start, end } or null.
 */
export function findApprox(pattern, text, max) {
  const m = pattern.length;
  const n = text.length;
  if (!m) return null;

  let cost = new Array(n + 1).fill(0);
  let origin = Array.from({ length: n + 1 }, (_, j) => j);

  for (let i = 1; i <= m; i++) {
    const nextCost = new Array(n + 1);
    const nextOrigin = new Array(n + 1);
    nextCost[0] = i;
    nextOrigin[0] = 0;
    for (let j = 1; j <= n; j++) {
      let value = cost[j - 1] + (pattern[i - 1] === text[j - 1] ? 0 : 1);
      let from = origin[j - 1];
      if (cost[j] + 1 < value) {
        value = cost[j] + 1;
        from = origin[j];
      }
      if (nextCost[j - 1] + 1 < value) {
        value = nextCost[j - 1] + 1;
        from = nextOrigin[j - 1];
      }
      nextCost[j] = value;
      nextOrigin[j] = from;
    }
    cost = nextCost;
    origin = nextOrigin;
  }

  let best = max + 1;
  let end = -1;
  for (let j = 0; j <= n; j++) {
    if (cost[j] < best) {
      best = cost[j];
      end = j;
    }
  }
  return best <= max ? { distance: best, start: origin[end], end } : null;
}

/**
 * A rough "how it sounds" key. Indian names reach English through
 * transliteration, so the same name is spelt many ways: Vasundhra/Vasundhara,
 * Yashodeep/Yashodip, Kaveriya/Cauveria. Two spellings with the same key are
 * treated as the same word even when they are several letters apart.
 */
export function soundKey(word) {
  return fold(word)
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/w/g, 'v')
    .replace(/z/g, 's')
    .replace(/c(?!h)/g, 'k')
    .replace(/([bdgjkpt])h/g, '$1')
    .replace(/sh/g, 's')
    .replace(/ee|ea|ie/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
}
