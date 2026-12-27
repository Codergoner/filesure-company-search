// The search engine. No DOM in here: it takes rows in, and gives ranked
// matches out, so it can be tested with plain Node (see tests/).
//
//   rows ──buildIndex──▶ index ──search(query, filters)──▶ matches + counts + hints

import { tokenize, fold, soundKey, editDistance, findApprox, FILLER_WORDS } from './text.js';

export const MAX_QUERY_LENGTH = 120;
const MAX_WORDS = 10;

// How much a word counts when it matches nothing we know (so it cannot be weighed
// by how rare it is), and how much a number counts.
const UNKNOWN_WORD_WEIGHT = 4.5;
const NUMBER_WORD_WEIGHT = 4;
// Fewer characters than this is not enough of a company number to search on.
const MIN_NUMBER_LENGTH = 3;

// When a word could come from either name, the current name is preferred.
const FORMER_NAME_FACTOR = 0.95;
// Words spread over the current and the former name rank below both.
const ACROSS_NAMES_FACTOR = 0.9;

// Words people put around a company name that are not part of it. They are dropped
// from a search unless a company name really uses them.
const NOISE_WORDS = new Set(['the', 'and', 'of', 'co', 'company', 'corp', 'corporation', 'inc', 'llp', 'messrs']);

// U 63241 UP 2023 PTC 100000: listing, industry, state, year, company type, registration number.
export const CIN_SHAPE = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;

const hasDigit = (text) => /\d/.test(text);
// A name as typed, minus case, dots and Pvt/Ltd, but keeping brackets: enough to
// tell "Girnar Infra (India) Limited" from "Girnar Infra India Limited".
const plainText = (text) =>
  fold(text)
    .replace(/\bpvt\b/g, 'private')
    .replace(/\bltd\b/g, 'limited')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/* ------------------------------------------------------------------ index */

/** Prepare the rows once, so every keystroke only does cheap lookups. */
export function buildIndex(rows) {
  const companies = [];
  for (const row of rows) {
    const cin = clean(row.company_number).replace(/\s/g, '').toUpperCase();
    const name = clean(row.name);
    if (!cin && !name) continue;
    const formerName = clean(row.old_name);
    const capitalText = clean(row.paid_up_capital_inr);
    const capital = Number(capitalText);
    companies.push({
      id: companies.length,
      cin,
      name,
      formerName,
      state: clean(row.state),
      status: clean(row.status),
      incorporated: clean(row.incorporated),
      capital: capitalText !== '' && Number.isFinite(capital) ? capital : null,
      nameTokens: tokenize(name),
      formerTokens: tokenize(formerName),
    });
  }

  // Every distinct word used in a name, how many companies use it, and how it sounds.
  const words = new Map();
  for (const company of companies) {
    const seen = new Set();
    for (const [text, tokens] of [[company.name, company.nameTokens], [company.formerName, company.formerTokens]]) {
      for (const token of tokens) {
        let entry = words.get(token.norm);
        if (!entry) {
          entry = { count: 0, weight: 0, sound: soundKey(token.norm), display: '' };
          words.set(token.norm, entry);
        }
        const original = text.slice(token.start, token.end);
        if (!entry.display && fold(original) === token.norm) entry.display = original;
        if (!seen.has(token.norm)) {
          seen.add(token.norm);
          entry.count++;
        }
      }
    }
  }
  for (const [norm, entry] of words) {
    // Rare words tell companies apart; "Limited" is in every name and tells us nothing.
    entry.weight = Math.log(1 + companies.length / entry.count);
    if (!entry.display) entry.display = norm[0].toUpperCase() + norm.slice(1);
  }

  const nameCounts = new Map();
  const stateCounts = new Map();
  const statusCounts = new Map();
  const stateCodes = new Map(); // "MH" → "Maharashtra", read off the company numbers
  for (const company of companies) {
    if (CIN_SHAPE.test(company.cin) && company.state) stateCodes.set(company.cin.slice(6, 8).toLowerCase(), company.state);
    nameCounts.set(company.name, (nameCounts.get(company.name) ?? 0) + 1);
    if (company.state) stateCounts.set(company.state, (stateCounts.get(company.state) ?? 0) + 1);
    if (company.status) statusCounts.set(company.status, (statusCounts.get(company.status) ?? 0) + 1);
  }

  return {
    companies,
    words,
    nameCounts,
    stateCodes,
    states: [...stateCounts.keys()].sort((a, b) => a.localeCompare(b)),
    statuses: [...statusCounts.keys()].sort((a, b) => statusCounts.get(b) - statusCounts.get(a) || a.localeCompare(b)),
    size: companies.length,
  };
}

/* ------------------------------------------------------------ query words */

/** How many typos we forgive in a word of this length. */
function maxTypos(length) {
  if (length <= 3) return 0;
  if (length <= 6) return 1;
  return 2;
}

/**
 * Which known words could this typed word mean, and how sure are we (0 to 1)?
 *
 * Read strictly, typo tolerance only starts when the word is not found as
 * typed, so a correct spelling never drags in look-alikes. Read loosely (used
 * only when the strict reading finds no company), a word that is merely the
 * start of a known word may also be a misspelling of another: "indra" is the
 * start of "Indrayani" but may be a slip for "Infra".
 */
function findCandidates(word, words, loose = false) {
  const direct = new Map();
  let exact = false;
  for (const known of words.keys()) {
    if (known === word) {
      direct.set(known, { quality: 1, kind: 'exact' });
      exact = true;
    } else if (known.startsWith(word)) {
      direct.set(known, { quality: 0.85 + 0.1 * (word.length / known.length), kind: 'prefix' });
    }
  }
  if (exact || (direct.size && !loose)) return direct;

  const close = new Map();
  const unfinished = new Map();
  const allowed = maxTypos(word.length);
  const sound = soundKey(word);
  for (const [known, info] of words) {
    if (direct.has(known)) continue;
    let quality = 0;
    if (allowed) {
      const distance = editDistance(word, known, allowed);
      if (distance <= allowed) quality = 0.9 - 0.12 * distance;
    }
    if (sound.length >= 4) {
      if (sound === info.sound) quality = Math.max(quality, 0.8);
      else if (sound.length >= 5 && editDistance(sound, info.sound, 1) <= 1) quality = Math.max(quality, 0.62);
    }
    if (!quality && known.length >= 4 && word.startsWith(known)) quality = 0.6; // "infrastructure" for "Infra"
    if (quality) {
      close.set(known, { quality, kind: 'typo' });
    } else if (
      word.length >= 5 &&
      known.length > word.length &&
      editDistance(word, known.slice(0, word.length), 1) <= 1
    ) {
      unfinished.set(known, { quality: 0.6, kind: 'typo' }); // still typing, with a slip: "blupe"
    }
  }
  const guesses = close.size ? close : unfinished;
  return direct.size ? new Map([...direct, ...guesses]) : guesses;
}

const startsAnyWord = (prefix, words) => {
  for (const known of words.keys()) if (known.startsWith(prefix)) return true;
  return false;
};

/** "blue peak" → "bluepeak": glue two typed words when together they make a known one. */
function joinSplitWords(tokens, words) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (b && !hasDigit(a.norm) && !hasDigit(b.norm)) {
      const joined = a.norm + b.norm;
      const knownA = words.has(a.norm);
      const knownB = words.has(b.norm);
      let glue = !(knownA && knownB) && words.has(joined);
      if (!glue && !knownA && !knownB && joined.length >= 6) {
        for (const known of words.keys()) {
          if (known.startsWith(joined) || editDistance(joined, known, 1) <= 1) {
            glue = true;
            break;
          }
        }
      }
      if (glue) {
        out.push({ norm: joined, typed: `${a.typed} ${b.typed}`, respelt: true });
        i++;
        continue;
      }
    }
    out.push(a);
  }
  return out;
}

/** "bluepeaktrading" → "bluepeak" + "trading": cut a typed word that is two known ones. */
function splitJoinedWords(tokens, words) {
  const out = [];
  for (const token of tokens) {
    const word = token.norm;
    let parts = null;
    if (!hasDigit(word) && word.length >= 6 && !startsAnyWord(word, words)) {
      for (let cut = 2; cut <= word.length - 2 && !parts; cut++) {
        const left = tokenize(word.slice(0, cut))[0]?.norm;
        const right = tokenize(word.slice(cut))[0]?.norm;
        if (left && right && words.has(left) && (words.has(right) || startsAnyWord(right, words))) {
          parts = [left, right];
        }
      }
    }
    if (parts) out.push(...parts.map((norm) => ({ norm, typed: norm })));
    else out.push(token);
  }
  return out;
}

function parseQuery(index, text, loose = false) {
  const withoutPrefix = text.replace(/^\s*m\/s\.?\s+/i, ''); // "M/s Bluepeak Trading"
  const rawTokens = tokenize(withoutPrefix)
    .slice(0, MAX_WORDS)
    .map((token) => ({ norm: token.norm, typed: withoutPrefix.slice(token.start, token.end) }));

  let tokens = joinSplitWords(rawTokens, index.words);
  tokens = splitJoinedWords(tokens, index.words);

  // "The Bluepeak Trading Co." is a search for Bluepeak Trading.
  const meaningful = tokens.filter((token) => !NOISE_WORDS.has(token.norm) || startsAnyWord(token.norm, index.words));
  if (meaningful.length) tokens = meaningful;

  const seen = new Set();
  const words = [];
  for (const token of tokens) {
    if (seen.has(token.norm)) continue;
    seen.add(token.norm);
    if (hasDigit(token.norm)) {
      words.push({ ...token, number: true, upper: token.norm.toUpperCase(), weight: NUMBER_WORD_WEIGHT });
      continue;
    }
    const candidates = findCandidates(token.norm, index.words, loose);
    let weight = UNKNOWN_WORD_WEIGHT;
    let best = 0;
    for (const [known, candidate] of candidates) {
      const knownWeight = index.words.get(known).weight;
      if (candidate.quality > best || (candidate.quality === best && knownWeight > weight)) {
        best = candidate.quality;
        weight = knownWeight;
      }
    }
    // "Private", "Limited" and "India" are easy to get wrong or leave out, so a
    // word that can only be one of those is welcome but never required.
    const optional = candidates.size > 0 && [...candidates.keys()].every((known) => FILLER_WORDS.has(known));
    words.push({ ...token, number: false, candidates, weight, optional });
  }
  // A search made only of legal words ("private limited") has to mean something.
  if (words.every((word) => word.optional)) for (const word of words) word.optional = false;

  // The query with everything but letters and digits removed, for company numbers
  // typed with spaces, dashes or in lower case.
  const squashed = fold(withoutPrefix).replace(/[^a-z0-9]/g, '').toUpperCase();
  return { rawTokens, words, squashed };
}

/* ---------------------------------------------------------------- scoring */

/** How well do the typed words fit one name (plus the company number)? */
function fit(words, tokens, cin) {
  const hits = new Map(); // word index → { quality, tokenIndex, kind }
  const used = new Set();
  let weight = 0;
  let cinRange = null;

  words.forEach((word, wordIndex) => {
    if (word.number) {
      // A name can contain digits too ("3M India"), so look there first.
      const tokenIndex = tokens.findIndex((token) => token.norm === word.norm);
      if (tokenIndex >= 0) {
        hits.set(wordIndex, { quality: 1, tokenIndex, kind: 'exact' });
        used.add(tokenIndex);
        weight += word.weight;
        return;
      }
      // One or two digits appear in almost every company number: too little to go on.
      const at = word.upper.length >= MIN_NUMBER_LENGTH ? cin.indexOf(word.upper) : -1;
      if (at >= 0) {
        hits.set(wordIndex, { quality: 0.9, tokenIndex: -1, kind: 'number' });
        cinRange = [at, at + word.upper.length];
        weight += word.weight * 0.9;
      }
      return;
    }
    let best = null;
    tokens.forEach((token, tokenIndex) => {
      const candidate = word.candidates.get(token.norm);
      if (candidate && (!best || candidate.quality > best.quality)) {
        best = { quality: candidate.quality, kind: candidate.kind, tokenIndex };
      }
    });
    if (best) {
      hits.set(wordIndex, best);
      used.add(best.tokenIndex);
      weight += word.weight * best.quality;
    }
  });

  // Two tie-breakers: was the whole name typed, and how many telling words of the
  // name were not typed at all ("Bluepeak Trading" leaves none, "Bluepeak" leaves one).
  const unused = tokens.filter((_, tokenIndex) => !used.has(tokenIndex));
  const whole = tokens.length > 0 && unused.length === 0;
  const extra = unused.filter((token) => !FILLER_WORDS.has(token.norm)).length;
  // Once every telling word is typed, only legal words are left to differ on:
  // "Bluepeak Trading" should list the plain name before its India variant.
  const legalLeft = extra === 0 ? unused.length : 0;

  return { hits, weight, cinRange, whole, extra, legalLeft };
}

/** Character ranges to highlight in a name, from the words that hit it. */
function rangesFor(side, tokens, words, onlyWordIndexes) {
  const ranges = [];
  for (const [wordIndex, hit] of side.hits) {
    if (hit.tokenIndex < 0) continue;
    if (onlyWordIndexes && !onlyWordIndexes.has(wordIndex)) continue;
    const token = tokens[hit.tokenIndex];
    const length = token.end - token.start;
    const end = hit.kind === 'prefix' ? token.start + Math.min(words[wordIndex].norm.length, length) : token.end;
    ranges.push([token.start, end]);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** Companies whose number contains what was typed, or is one or two characters off. */
function matchNumber(index, squashed) {
  const exact = new Map();
  const near = new Map();
  if (squashed.length < MIN_NUMBER_LENGTH || !hasDigit(squashed)) return { exact, near };

  for (const company of index.companies) {
    const at = company.cin.indexOf(squashed);
    if (at < 0) continue;
    const share = squashed.length / company.cin.length;
    const score = share === 1 ? 1 : (at === 0 ? 0.9 : 0.8) + 0.09 * share;
    exact.set(company.id, { score, range: [at, at + squashed.length] });
  }
  if (!exact.size && squashed.length >= 6) {
    const allowed = squashed.length >= 15 ? 2 : 1;
    for (const company of index.companies) {
      const found = findApprox(squashed, company.cin, allowed);
      if (found) near.set(company.id, { score: 0.6 - 0.1 * found.distance, range: [found.start, found.end] });
    }
  }
  return { exact, near };
}

function rank(index, parsed) {
  const { words, squashed } = parsed;
  const total = words.reduce((sum, word) => sum + word.weight, 0) || 1;
  const onlyNumbers = words.length > 0 && words.every((word) => word.number);
  const sideScore = (side) => side.weight / total; // share of what was typed that fits, 0 to 1
  const required = words.map((word, i) => (word.optional ? -1 : i)).filter((i) => i >= 0);
  const hasAll = (hits) => required.every((i) => hits.has(i));

  const within = new Map(); // every word fits one name
  const across = []; // every word fits, but only over current + former name together
  const partial = []; // some words fit

  if (words.length) {
    for (const company of index.companies) {
      const current = fit(words, company.nameTokens, company.cin);
      const former = company.formerTokens.length ? fit(words, company.formerTokens, company.cin) : null;

      const currentScore = hasAll(current.hits) ? sideScore(current) : -1;
      const formerScore = former && hasAll(former.hits) ? sideScore(former) : -1;
      if (currentScore >= 0 || formerScore >= 0) {
        // The current name wins a tie, unless only the former name was typed in full.
        const useFormer = formerScore > currentScore || (formerScore === currentScore && former.whole && !current.whole);
        const side = useFormer ? former : current;
        within.set(company.id, {
          company,
          score: Math.max(currentScore, formerScore),
          via: onlyNumbers ? 'number' : useFormer ? 'former' : 'name',
          whole: side.whole,
          extra: side.extra,
          legalLeft: side.legalLeft,
          nameRanges: useFormer ? [] : rangesFor(current, company.nameTokens, words),
          formerRanges: useFormer ? rangesFor(former, company.formerTokens, words) : [],
          cinRange: side.cinRange,
          hits: side.hits,
          tokens: useFormer ? company.formerTokens : company.nameTokens,
        });
        continue;
      }

      // Take each word from whichever name fits it better.
      const fromCurrent = new Set();
      const fromFormer = new Set();
      let weight = 0;
      let distinctive = false;
      words.forEach((word, wordIndex) => {
        const a = current.hits.get(wordIndex);
        const b = former?.hits.get(wordIndex);
        const useFormer = b && (!a || b.quality * FORMER_NAME_FACTOR > a.quality);
        const hit = useFormer ? b : a;
        if (!hit) return;
        (useFormer ? fromFormer : fromCurrent).add(wordIndex);
        weight += word.weight * hit.quality * (useFormer ? FORMER_NAME_FACTOR : 1);
        const matched = hit.tokenIndex < 0 ? null : (useFormer ? company.formerTokens : company.nameTokens)[hit.tokenIndex].norm;
        if (!matched || !FILLER_WORDS.has(matched)) distinctive = true;
      });
      if (!weight) continue;

      const match = {
        company,
        score: weight / total,
        via: fromFormer.size ? (fromCurrent.size ? 'both' : 'former') : 'name',
        nameRanges: rangesFor(current, company.nameTokens, words, fromCurrent),
        formerRanges: former ? rangesFor(former, company.formerTokens, words, fromFormer) : [],
        cinRange: current.cinRange,
        matchedWords: new Set([...fromCurrent, ...fromFormer]),
      };
      if (hasAll(match.matchedWords)) {
        match.score *= ACROSS_NAMES_FACTOR;
        across.push(match);
      } else if (distinctive) {
        partial.push(match);
      }
    }
  }

  const numbers = matchNumber(index, squashed);
  for (const [id, hit] of numbers.exact) {
    const existing = within.get(id);
    if (existing && existing.score >= hit.score) continue;
    within.set(id, {
      company: index.companies[id],
      score: hit.score,
      via: 'number',
      nameRanges: [],
      formerRanges: [],
      cinRange: hit.range,
    });
  }

  if (within.size) return { mode: 'match', matches: [...within.values()] };
  if (across.length) return { mode: 'across', matches: across };
  if (numbers.near.size) {
    const matches = [...numbers.near].map(([id, hit]) => ({
      company: index.companies[id],
      score: hit.score,
      via: 'number',
      nameRanges: [],
      formerRanges: [],
      cinRange: hit.range,
    }));
    return { mode: 'near-number', matches };
  }
  if (partial.length) {
    // Keep only the companies that fit about as many of the words as the best one does.
    const best = Math.max(...partial.map((match) => match.score));
    const matches = partial.filter((match) => match.score >= best * 0.8);
    for (const match of matches) match.score *= 0.5;
    return { mode: 'partial', matches };
  }
  return { mode: 'none', matches: [] };
}

const statusRank = (status) => (status === 'Active' ? 0 : 1);

/**
 * Best fit first. Among equal fits:
 *   1. the name typed in full, exactly as registered
 *   2. the name typed in full (ignoring case, punctuation and Pvt/Ltd)
 *   3. a current name before a former name
 *   4. fewest telling words left untyped, then fewest legal words left untyped
 *   5. A to Z, so a one-word search reads like an alphabetical list
 */
function byRelevance(a, b) {
  return (
    Math.round(b.score * 1000) - Math.round(a.score * 1000) ||
    Number(b.sameText ?? false) - Number(a.sameText ?? false) ||
    Number(b.whole ?? false) - Number(a.whole ?? false) ||
    Number(a.via === 'former') - Number(b.via === 'former') ||
    (a.extra ?? 0) - (b.extra ?? 0) ||
    (a.legalLeft ?? 0) - (b.legalLeft ?? 0) ||
    byName(a, b)
  );
}

/** A to Z. Companies sharing a name: active ones first, then by state and age. */
function byName(a, b) {
  return (
    a.company.name.localeCompare(b.company.name) ||
    statusRank(a.company.status) - statusRank(b.company.status) ||
    a.company.state.localeCompare(b.company.state) ||
    a.company.incorporated.localeCompare(b.company.incorporated) ||
    a.company.cin.localeCompare(b.company.cin)
  );
}

/* ------------------------------------------------------------------ hints */

/** Words that were read as something other than what was typed. */
function findRespellings(index, parsed, top) {
  if (!top?.hits) return [];
  const respellings = [];
  for (const [wordIndex, hit] of top.hits) {
    const word = parsed.words[wordIndex];
    if (hit.tokenIndex < 0 || (hit.kind !== 'typo' && !word.respelt)) continue;
    const known = top.tokens[hit.tokenIndex].norm;
    respellings.push({ typed: word.typed, readAs: index.words.get(known)?.display ?? known });
  }
  return respellings;
}

/**
 * A typed word that is really a state or a status: "bluepeak kerala",
 * "manthan logistics MH", "kaveriya bengal", "struck off". Only words that
 * matched no company name are considered.
 */
function findFilterHints(index, parsed, unmatched) {
  const loose = new Set(unmatched.flatMap((typed) => tokenize(typed).map((token) => token.norm)));
  const norms = parsed.rawTokens.map((token) => token.norm);
  const hints = [];
  const tryPhrase = (kind, value, phrase) => {
    if (!phrase.length || !phrase.every((word) => loose.has(word))) return false;
    for (let i = 0; i + phrase.length <= norms.length; i++) {
      if (!phrase.every((word, k) => norms[i + k] === word)) continue;
      const rest = parsed.rawTokens
        .filter((token, at) => (at < i || at >= i + phrase.length) && !NOISE_WORDS.has(token.norm))
        .map((token) => token.typed)
        .join(' ');
      hints.push({ kind, value, query: rest });
      return true;
    }
    return false;
  };

  for (const state of index.states) {
    const phrase = tokenize(state).map((token) => token.norm);
    const codes = [...index.stateCodes].filter(([, name]) => name === state).map(([code]) => [code]);
    // "Bengal" alone means West Bengal; "west" alone is too little to go on.
    const parts = phrase.length > 1 ? phrase.filter((word) => word.length >= 5).map((word) => [word]) : [];
    [phrase, ...parts, ...codes].some((variant) => tryPhrase('state', state, variant));
  }
  for (const status of index.statuses) {
    const phrase = tokenize(status).map((token) => token.norm);
    const longest = [...phrase].sort((a, b) => b.length - a.length)[0];
    const variants = [phrase, ...(longest === 'strike' ? [['struck', 'off'], ['struck']] : []), [longest]];
    variants.some((variant) => tryPhrase('status', status, variant));
  }
  return hints;
}

/** Known words that look a little like the ones that matched nothing. */
function findSuggestions(index, typedWords) {
  const found = [];
  for (const typed of typedWords) {
    const word = fold(typed).replace(/[^a-z0-9]/g, '');
    if (word.length < 3 || hasDigit(word)) continue;
    const allowed = Math.max(2, Math.floor(word.length / 2));
    for (const [known, info] of index.words) {
      if (FILLER_WORDS.has(known)) continue;
      const distance = editDistance(word, known, allowed);
      if (distance <= allowed) found.push({ word: info.display, distance });
    }
  }
  found.sort((a, b) => a.distance - b.distance || a.word.localeCompare(b.word));
  return [...new Set(found.map((item) => item.word))].slice(0, 3);
}

/* ----------------------------------------------------------------- search */

/**
 * Search the index.
 *   query    what the person typed
 *   filters  { state: 'Kerala' | '', statuses: ['Active', ...] }
 *
 * `mode` says how the matches were found:
 *   browse       nothing typed (or too little to search on): every company, A to Z
 *   match        every word fits one name, or the number fits
 *   across       every word fits, but split over the current and former name
 *   near-number  no number fits exactly; these are one or two characters off
 *   partial      only some of the words fit
 *   none         nothing fits
 */
export function search(index, query = '', filters = {}) {
  const text = clean(query).slice(0, MAX_QUERY_LENGTH);
  const state = filters.state ?? '';
  const statuses = new Set(filters.statuses ?? []);
  let parsed = parseQuery(index, text);

  // "U2" or "19": the start of a number, too short to search on yet. Keep showing
  // the full list rather than flashing "no company matches" mid-typing.
  const tooShort = parsed.words.length > 0 && parsed.words.every((word) => word.number && word.upper.length < MIN_NUMBER_LENGTH);

  let mode = 'browse';
  let ranked;
  if (tooShort || (!parsed.words.length && !parsed.squashed)) {
    ranked = index.companies
      .map((company) => ({ company, score: 0, via: 'name', nameRanges: [], formerRanges: [], cinRange: null }))
      .sort(byName);
  } else {
    ({ mode, matches: ranked } = rank(index, parsed));
    if (mode !== 'match') {
      // Nothing fits the words as typed. Read them more loosely before giving up.
      const looser = parseQuery(index, text, true);
      const second = rank(index, looser);
      if (second.mode === 'match') {
        parsed = looser;
        ({ mode, matches: ranked } = second);
      }
    }
    const typed = plainText(text);
    for (const match of ranked) {
      const name = match.via === 'former' ? match.company.formerName : match.company.name;
      match.sameText = plainText(name) === typed;
    }
    ranked.sort(byRelevance);
  }

  const top = ranked[0];
  const unmatched =
    mode === 'none'
      ? parsed.words.map((word) => word.typed)
      : mode === 'partial'
        ? parsed.words.filter((word, i) => !word.optional && !top.matchedWords.has(i)).map((word) => word.typed)
        : [];

  const inState = (match) => !state || match.company.state === state;
  const inStatus = (match) => !statuses.size || statuses.has(match.company.status);
  const count = (matches, key) => {
    const counts = new Map();
    for (const match of matches) counts.set(match.company[key], (counts.get(match.company[key]) ?? 0) + 1);
    return counts;
  };
  // Each filter's counts ignore that filter itself, so they answer
  // "how many would I get if I picked this one instead?"
  const perState = count(ranked.filter(inStatus), 'state');
  const perStatus = count(ranked.filter(inState), 'status');

  return {
    query: text,
    mode,
    tooShort,
    total: ranked.length,
    matches: ranked.filter((match) => inState(match) && inStatus(match)),
    facets: {
      states: index.states.map((value) => ({ value, count: perState.get(value) ?? 0 })),
      statuses: index.statuses.map((value) => ({ value, count: perStatus.get(value) ?? 0 })),
    },
    withoutState: ranked.filter(inStatus).length,
    withoutStatus: ranked.filter(inState).length,
    respellings: mode === 'match' || mode === 'across' ? findRespellings(index, parsed, top) : [],
    unmatched,
    filterHints: mode === 'none' || mode === 'partial' ? findFilterHints(index, parsed, unmatched) : [],
    suggestions: mode === 'none' ? findSuggestions(index, unmatched) : [],
  };
}

/**
 * Put matches that share an exact name under one heading, keeping rank order.
 * More than half the companies in the list share their name with another one,
 * so the page shows the name once and lists what differs underneath.
 */
export function groupByName(matches, index) {
  const groups = new Map();
  for (const match of matches) {
    const name = match.company.name;
    let group = groups.get(name);
    if (!group) {
      group = { name, items: [], nameRanges: [], sharedBy: index.nameCounts.get(name) ?? 1 };
      groups.set(name, group);
    }
    group.items.push(match);
    if (match.nameRanges.length > group.nameRanges.length) group.nameRanges = match.nameRanges;
  }
  return [...groups.values()];
}
