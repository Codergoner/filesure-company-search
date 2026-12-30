// The search engine. No DOM in here: it takes rows in, and gives ranked
// matches out, so it can be tested with plain Node (see tests/).
//
//   rows ──buildIndex──▶ index ──search(query, filters)──▶ matches + counts + hints
//
// The rules for what matches are all in this file. lookup.js only shortens the
// list of words and companies those rules are run on, so that a search costs
// about as much as its results, not as much as the whole list.

import { tokenize, fold, soundKey, editDistance, findApprox, FILLER_WORDS } from './text.js';
import { buildLookup } from './lookup.js';

export const MAX_QUERY_LENGTH = 120;
const MAX_WORDS = 10;

// How much a word counts when it matches nothing we know (so it cannot be weighed
// by how rare it is), and how much a number counts.
const UNKNOWN_WORD_WEIGHT = 4.5;
const NUMBER_WORD_WEIGHT = 4;
// How many typos to forgive in a name typed without any spaces.
const MAX_JOINED_TYPOS = 2;
// Fewer characters than this is not enough of a company number to search on.
const MIN_NUMBER_LENGTH = 3;
// The most wrong characters forgiven in a company number, however long it is.
const MAX_NUMBER_TYPOS = 4;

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

/**
 * Prepare the rows once, so every keystroke only does cheap lookups.
 * `indexed: false` leaves the lookup tables out, and every search then walks the
 * whole list. That is slower and gives the same results: it is there for the
 * tests, which compare the two.
 */
export function buildIndex(rows, { indexed = true } = {}) {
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
  let longestWord = -Infinity;
  for (const [norm, entry] of words) {
    // Rare words tell companies apart; "Limited" is in every name and tells us nothing.
    entry.weight = Math.log(1 + companies.length / entry.count);
    if (!entry.display) entry.display = norm[0].toUpperCase() + norm.slice(1);
    if (norm.length > longestWord) longestWord = norm.length;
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
    longestWord,
    lookup: indexed ? buildLookup(companies, words) : null,
    alphabetical: null, // every company A to Z, worked out the first time it is asked for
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
function findCandidates(word, index, loose = false) {
  const { words, lookup } = index;
  const direct = new Map();
  let exact = false;
  for (const known of lookup ? lookup.startingWith(word) : words.keys()) {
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
  for (const [known, info] of lookup ? lookup.near(word, allowed, sound) : words) {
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

const startsAnyWord = (prefix, index) => {
  if (index.lookup) return index.lookup.startsAny(prefix);
  for (const known of index.words.keys()) if (known.startsWith(prefix)) return true;
  return false;
};

/** Is this the start of a known word, or within one typo of one? */
function nearlyAnyWord(text, index) {
  if (index.lookup) return index.lookup.startsAny(text) || index.lookup.fewestTypos(text, 1) <= 1;
  for (const known of index.words.keys()) {
    if (known.startsWith(text) || editDistance(text, known, 1) <= 1) return true;
  }
  return false;
}

/** "blue peak" → "bluepeak": glue two typed words when together they make a known one. */
function joinSplitWords(tokens, index) {
  const { words } = index;
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (b && !hasDigit(a.norm) && !hasDigit(b.norm)) {
      const joined = a.norm + b.norm;
      const knownA = words.has(a.norm);
      const knownB = words.has(b.norm);
      let glue = !(knownA && knownB) && words.has(joined);
      if (!glue && !knownA && !knownB && joined.length >= 6) glue = nearlyAnyWord(joined, index);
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

/** Cut words typed without spaces: "bluepeaktrading", "BluepakInfraPvtLtd". */
function splitJoinedWords(tokens, index) {
  return tokens.flatMap((token) => {
    const word = token.norm;
    if (isNumberWord(index, word) || word.length < 6 || startsAnyWord(word, index)) return token;
    const cut = cutIntoKnownWords(word, index);
    if (!cut) return token;
    const typed = token.typed.length === word.length ? token.typed : word;
    return cut.map(([start, end]) => ({ norm: tokenize(word.slice(start, end))[0].norm, typed: typed.slice(start, end) }));
  });
}

/**
 * Read a run of letters as known words, back to back, with as few typos as
 * possible. Works left to right: best[i] is the best reading of the first i
 * letters, and each known word that fits next extends it. With equal typos the
 * reading with fewer words wins, so a misspelt word is not torn in two.
 * Returns [[start, end], ...], or null if it is one word or takes too many typos.
 */
function cutIntoKnownWords(word, index) {
  const longest = index.longestWord;
  const best = new Array(word.length + 1).fill(null);
  best[0] = { typos: 0, pieces: [] };
  for (let start = 0; start < word.length; start++) {
    if (!best[start]) continue;
    for (let end = start + 2; end <= Math.min(word.length, start + longest + 2); end++) {
      const piece = word.slice(start, end);
      // The last word may be unfinished: "bluepeaktr". Next to a typo, a letter or two is too little to go on.
      const unfinished = end === word.length && startsAnyWord(piece, index) && (best[start].typos === 0 || piece.length >= 4);
      const typos = best[start].typos + (unfinished ? 0 : typosInPiece(piece, index));
      const pieces = best[start].pieces.length + 1;
      const other = best[end];
      if (typos > MAX_JOINED_TYPOS) continue;
      if (other && (other.typos < typos || (other.typos === typos && other.pieces.length <= pieces))) continue;
      best[end] = { typos, pieces: [...best[start].pieces, [start, end]] };
    }
  }
  const whole = best[word.length];
  return whole && whole.pieces.length > 1 ? whole.pieces : null;
}

/** How far is this piece from the nearest known word? Infinity if nothing is near. */
function typosInPiece(piece, index) {
  const { words, lookup } = index;
  if (words.has(tokenize(piece)[0].norm)) return 0; // also "pvt" and "ltd"
  const allowed = maxTypos(piece.length);
  if (allowed && lookup) return lookup.fewestTypos(piece, allowed);
  let fewest = Infinity;
  if (allowed) {
    for (const known of words.keys()) {
      const distance = editDistance(piece, known, allowed);
      if (distance <= allowed && distance < fewest) fewest = distance;
    }
  }
  return fewest;
}

// A label in front of a company number: "CIN: U26441…", "CIN No. U26441…", "Company number U26441…".
const NUMBER_LABEL = /^\s*(?:cin|company\s+(?:number|no))\b\.?(?:\s*(?:number|no)\b\.?)?\s*[:#-]?\s*(?=.*\d)/i;

/**
 * Is this typed word a piece of a company number, or a name with a digit hit by
 * mistake? "U26441", "100137" and "WB1993" are numbers. "Aar0han" is mostly
 * letters and is in no company number, so it is read as a misspelt word.
 */
function isNumberWord(index, word) {
  if (!hasDigit(word)) return false;
  const digits = word.replace(/\D/g, '').length;
  if (digits * 2 >= word.length) return true;
  const upper = word.toUpperCase();
  if (index.lookup) return index.lookup.anyNumberContains(upper);
  return index.companies.some((company) => company.cin.includes(upper));
}

function parseQuery(index, text, loose = false) {
  const withoutPrefix = text
    .replace(/^\s*m\/s\.?\s+/i, '') // "M/s Bluepeak Trading"
    .replace(NUMBER_LABEL, '');
  const rawTokens = tokenize(withoutPrefix)
    .slice(0, MAX_WORDS)
    .map((token) => ({ norm: token.norm, typed: withoutPrefix.slice(token.start, token.end) }));

  let tokens = joinSplitWords(rawTokens, index);
  tokens = splitJoinedWords(tokens, index);

  // "The Bluepeak Trading Co." is a search for Bluepeak Trading.
  const meaningful = tokens.filter((token) => !NOISE_WORDS.has(token.norm) || startsAnyWord(token.norm, index));
  if (meaningful.length) tokens = meaningful;

  const seen = new Set();
  const words = [];
  for (const token of tokens) {
    if (seen.has(token.norm)) continue;
    seen.add(token.norm);
    if (isNumberWord(index, token.norm)) {
      words.push({ ...token, number: true, upper: token.norm.toUpperCase(), weight: NUMBER_WORD_WEIGHT });
      continue;
    }
    const candidates = findCandidates(token.norm, index, loose);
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
  const { lookup, companies } = index;
  const only = (ids) => ids.map((id) => companies[id]);

  for (const company of lookup ? only(lookup.numbersContaining(squashed)) : companies) {
    const at = company.cin.indexOf(squashed);
    if (at < 0) continue;
    const share = squashed.length / company.cin.length;
    const score = share === 1 ? 1 : (at === 0 ? 0.9 : 0.8) + 0.09 * share;
    exact.set(company.id, { score, range: [at, at + squashed.length] });
  }
  if (!exact.size && squashed.length >= 6) {
    // Start strict, and forgive one more wrong character at a time only while
    // nothing is found: about one in every five typed (two from 9 characters,
    // three from 14, four from 19). So a full 21-character number is still found
    // with four characters wrong, and only the closest numbers are listed.
    const first = squashed.length >= 15 ? 2 : 1;
    const most = Math.max(first, Math.min(MAX_NUMBER_TYPOS, Math.floor((squashed.length + 1) / 5)));
    for (let allowed = first; allowed <= most && !near.size; allowed++) {
      for (const company of lookup ? only(lookup.numbersNear(squashed, allowed)) : companies) {
        const found = findApprox(squashed, company.cin, allowed);
        if (found) near.set(company.id, { score: 0.6 - 0.1 * found.distance, range: [found.start, found.end] });
      }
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

  let within = new Map(); // every word fits one name
  let across = []; // every word fits, but only over current + former name together
  let partial = []; // some words fit

  /** Sort these companies into the three kinds of fit above. */
  const weigh = (companies) => {
    within = new Map();
    across = [];
    partial = [];
    for (const company of companies) {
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
  };

  // With the lookup tables, only the companies that have the rarest required
  // word are weighed: no other company can fit every word.
  if (words.length) weigh(index.lookup ? holdersOfRarest(index, words, required) : index.companies);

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
  // No company fits every word. Which ones fit some of them is a wider question,
  // so with the lookup tables it is only asked now that it is needed.
  if (words.length && index.lookup) weigh(holdersOfAny(index, words));
  if (partial.length) {
    // Keep only the companies that fit about as many of the words as the best one does.
    const best = Math.max(...partial.map((match) => match.score));
    const matches = partial.filter((match) => match.score >= best * 0.8);
    for (const match of matches) match.score *= 0.5;
    return { mode: 'partial', matches };
  }
  return { mode: 'none', matches: [] };
}

/** The companies a typed word could hit at all: ids, or how many at most. */
function holdersOf(index, word, countOnly) {
  const { lookup } = index;
  if (!word.number) {
    const known = [...word.candidates.keys()];
    return countOnly ? lookup.countWith(known) : lookup.companiesWith(known);
  }
  // A number can be a word of the name ("3M India") or a piece of the company number.
  const inNumber = word.upper.length >= MIN_NUMBER_LENGTH;
  if (countOnly) return lookup.countWith([word.norm]) + (inNumber ? lookup.countNumbersContaining(word.upper) : 0);
  return lookup.merge([lookup.companiesWith([word.norm]), inNumber ? lookup.numbersContaining(word.upper) : []]);
}

/** Every company that fits all the required words has the rarest of them. */
function holdersOfRarest(index, words, required) {
  if (!required.length) return index.companies;
  let rarest = null;
  let fewest = Infinity;
  for (const i of required) {
    const count = holdersOf(index, words[i], true);
    if (count < fewest) {
      fewest = count;
      rarest = words[i];
    }
  }
  return holdersOf(index, rarest, false).map((id) => index.companies[id]);
}

/** Every company that fits some of the words in a way that tells it apart. */
function holdersOfAny(index, words) {
  const lists = words.map((word) => {
    if (word.number) return holdersOf(index, word, false);
    return index.lookup.companiesWith([...word.candidates.keys()].filter((known) => !FILLER_WORDS.has(known)));
  });
  return index.lookup.merge(lists).map((id) => index.companies[id]);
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
 * Pick out a state or a status typed next to a name: "bluepeak kerala",
 * "manthan logistics MH", "kaveriya bengal", "chandika struck off".
 * Returns what was found and the rest of the search without it.
 *
 * A full state name counts anywhere. A code, a part of a name or a misspelling
 * ("telengana") counts only if it matched no company word and is not the first
 * word, because names start with the brand: "Delphi Software" is not about Delhi.
 */
function takeTypedFilters(index, parsed, unmatched) {
  const tokens = parsed.rawTokens;
  const norms = tokens.map((token) => token.norm);
  const found = [];
  if (norms.some((word) => /\d{5}/.test(word))) return { found, rest: '' }; // a company number holds a state code too

  const unknown = new Set(unmatched.flatMap((typed) => tokenize(typed).map((token) => token.norm)));
  const taken = new Set();
  const take = (kind, value, at, length, exact) => {
    const positions = Array.from({ length }, (_, k) => at + k);
    if (positions.some((position) => taken.has(position))) return false;
    positions.forEach((position) => taken.add(position));
    found.push({ kind, value, typed: positions.map((position) => tokens[position].typed).join(' '), exact });
    return true;
  };
  const takePhrase = (kind, value, phrase) => {
    if (phrase.some((word) => index.words.has(word))) return false;
    const at = norms.findIndex((_, i) => phrase.every((word, k) => norms[i + k] === word));
    return at >= 0 && take(kind, value, at, phrase.length, true);
  };

  const phrases = index.states.map((state) => [state, tokenize(state).map((token) => token.norm)]);
  for (const [state, phrase] of phrases) takePhrase('state', state, phrase);
  for (const status of index.statuses) {
    const phrase = tokenize(status).map((token) => token.norm);
    const longest = [...phrase].sort((x, y) => y.length - x.length)[0];
    const variants = [phrase, ...(longest === 'strike' ? [['struck', 'off'], ['struck']] : []), [longest]];
    variants.some((variant) => takePhrase('status', status, variant));
  }
  if (!found.some((item) => item.kind === 'state')) {
    for (let at = 0; at < norms.length; at++) {
      if (!unknown.has(norms[at]) || taken.has(at)) continue;
      const spans = phrases.map(([state, phrase]) => [state, findStateSpan(norms, at, phrase, index.stateCodes.get(norms[at]) === state)]);
      const possible = spans.filter(([, span]) => span);
      if (possible.length !== 1) continue; // no state, or it could be several
      const [state, [from, to]] = possible[0];
      if (from > 0 && take('state', state, from, to - from, false)) break; // never the first word
    }
  }

  const rest = tokens
    .filter((token, at) => !taken.has(at) && !NOISE_WORDS.has(token.norm))
    .map((token) => token.typed)
    .join(' ');
  return { found, rest };
}

/**
 * If the word at `at` stands for a state, which words belong to it? "bengal" is
 * West Bengal, and so is all of "west bengl". Returns [from, to) or null.
 */
function findStateSpan(norms, at, phrase, isCode) {
  if (isCode) return [at, at + 1];
  const k = phrase.findIndex((part, i) => meansStateWord(norms[at], part, i === 0));
  if (k < 0) return null;
  let from = at;
  let to = at + 1;
  const belongs = (word, part) => part && (part.startsWith(word) || editDistance(word, part, 2) <= maxTypos(word.length));
  while (from > 0 && belongs(norms[from - 1], phrase[k - (at - from) - 1])) from--;
  while (to < norms.length && belongs(norms[to], phrase[k + (to - at)])) to++;
  return [from, to];
}

/** The start of the word ("ker"), or the word with a spelling mistake ("telengana"). */
function meansStateWord(word, part, isFirst) {
  if (word.length < 3 || (part.length < 5 && !isFirst)) return false; // "nadu" alone is too little
  const typos = maxTypos(word.length);
  return part.startsWith(word) || editDistance(word, part, typos) <= typos;
}

/** Is the company in that state, or does it have that status? */
export const hasTrait = (company, filter) => company[filter.kind] === filter.value;

/**
 * "Did you mean": known words that look a little like the ones that matched
 * nothing. Each comes with the search to run instead, and is offered only if
 * that search finds a company.
 */
function findSuggestions(index, text, unmatched) {
  const found = [];
  for (const typed of unmatched) {
    const word = fold(typed).replace(/[^a-z0-9]/g, '');
    if (word.length < 3 || hasDigit(word)) continue;
    const allowed = word.length <= 5 ? 2 : 3;
    for (const [known, info] of index.lookup ? index.lookup.within(word, allowed) : index.words) {
      if (FILLER_WORDS.has(known)) continue;
      const distance = editDistance(word, known, allowed);
      if (distance <= allowed) found.push({ word: info.display, typed, distance });
    }
  }
  found.sort((a, b) => a.distance - b.distance || a.word.localeCompare(b.word));
  const queries = new Set();
  for (const { word, typed } of found) {
    const query = text.replace(typed, word);
    if (read(index, query).mode === 'match') queries.add(query);
    else if (unmatched.length > 1) queries.add(word); // the other words fit nothing either
    if (queries.size === 3) break;
  }
  return [...queries];
}

/* ----------------------------------------------------------------- search */

/** Read the text as a name or a number, and rank the companies that fit. */
function read(index, text) {
  let parsed = parseQuery(index, text);
  // "U2" or "19": the start of a number, too short to search on yet. Keep showing
  // the full list rather than flashing "no company matches" mid-typing.
  const tooShort = parsed.words.length > 0 && parsed.words.every((word) => word.number && word.upper.length < MIN_NUMBER_LENGTH);
  if (tooShort || (!parsed.words.length && !parsed.squashed)) {
    const asMatch = (company) => ({ company, score: 0, via: 'name', nameRanges: [], formerRanges: [], cinRange: null });
    index.alphabetical ??= index.companies.map(asMatch).sort(byName).map((match) => match.company);
    return { mode: 'browse', parsed, ranked: index.alphabetical.map(asMatch), tooShort, unmatched: [] };
  }

  let { mode, matches: ranked } = rank(index, parsed);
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

  const missed = (word, i) => mode === 'none' || (mode === 'partial' && !word.optional && !ranked[0].matchedWords.has(i));
  return { mode, parsed, ranked, tooShort, unmatched: parsed.words.filter(missed).map((word) => word.typed) };
}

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
 *   partial      no company fits; these fit some of the words
 *   none         nothing fits
 *
 * A state or status typed into the box comes back in `typedFilters`, and the
 * companies that have it are listed first.
 */
export function search(index, query = '', filters = {}) {
  const text = clean(query).slice(0, MAX_QUERY_LENGTH);
  const state = filters.state ?? '';
  const statuses = new Set(filters.statuses ?? []);
  let result = read(index, text);
  let typedFilters = [];
  let nameText = text;

  if (result.mode === 'partial' || result.mode === 'none') {
    const { found, rest } = takeTypedFilters(index, result.parsed, result.unmatched);
    if (found.length) {
      typedFilters = found;
      nameText = rest;
      result = read(index, rest);
    }
  }

  let { mode, ranked } = result;
  if (typedFilters.length) {
    const traits = (match) => typedFilters.filter((filter) => hasTrait(match.company, filter)).length;
    ranked.sort((a, b) => traits(b) - traits(a)); // a stable sort: the order within each part is kept
    if (mode === 'browse') {
      // Only a state or status was typed: that is what to list.
      const most = ranked.length ? traits(ranked[0]) : 0;
      ranked = ranked.filter((match) => traits(match) === most);
      mode = 'match';
    }
  }
  const { parsed, unmatched, tooShort } = result;
  const top = ranked[0];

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
    nameText, // the search without a typed state or status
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
    respellings: [
      ...(mode === 'match' || mode === 'across' ? findRespellings(index, parsed, top) : []),
      ...typedFilters.filter((filter) => !filter.exact).map((filter) => ({ typed: filter.typed, readAs: filter.value })),
    ],
    unmatched,
    matchedWords: mode === 'partial' ? parsed.words.filter((word) => !word.optional && !unmatched.includes(word.typed)).map((word) => word.typed) : [],
    typedFilters,
    suggestions: mode === 'none' || mode === 'partial' ? findSuggestions(index, nameText, unmatched) : [],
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
