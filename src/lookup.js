// Lookup tables that let a search touch only the words and companies that could
// match, instead of walking the whole list on every keystroke.
//
// Nothing in here decides what matches. Each table only answers "which words, or
// which companies, are worth checking?", and always answers with at least the
// right ones. search.js then runs its usual rules on that shortlist, so a search
// gives the same result with these tables as without them (tests/scale.test.js
// checks exactly that). What changes is the cost: without them it grows with the
// size of the list, with them it grows with the number of results.
//
//   word tree        every known word, letter by letter, so the words within one
//                    or two typos of what was typed are found without comparing
//                    it against every word
//   sorted words     the words that start with what was typed, by binary search
//   sound tree       the same, for how a word sounds
//   word → companies for each word, the companies whose name or former name has it
//   number pieces    for every three characters in a row of a company number, the
//                    companies whose number contains them

/**
 * A tree of keys, one letter per step, stored in flat arrays. `keys` must be
 * sorted and distinct; `values[i]` is the number kept for `keys[i]`.
 */
function makeTree(keys, values) {
  const letter = [0];
  const firstChild = [-1];
  const nextSibling = [-1];
  const lastChild = [-1];
  const value = [-1];
  const path = [0];
  let previous = '';
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k];
    const limit = Math.min(key.length, previous.length);
    let shared = 0;
    while (shared < limit && key.charCodeAt(shared) === previous.charCodeAt(shared)) shared++;
    path.length = shared + 1;
    for (let i = shared; i < key.length; i++) {
      const node = letter.length;
      const parent = path[i];
      letter.push(key.charCodeAt(i));
      firstChild.push(-1);
      nextSibling.push(-1);
      lastChild.push(-1);
      value.push(-1);
      if (firstChild[parent] < 0) firstChild[parent] = node;
      else nextSibling[lastChild[parent]] = node;
      lastChild[parent] = node;
      path.push(node);
    }
    value[path[key.length]] = values[k];
    previous = key;
  }
  return { letter, firstChild, nextSibling, value };
}

/**
 * Walk the tree and report every key within `max` typos of `text`. A typo is a
 * missing, extra, wrong or swapped letter: the same count as editDistance() in
 * text.js. Each step down the tree fills in one row of that calculation, and a
 * branch is dropped as soon as its row shows it can no longer come within `max`,
 * which is what keeps the walk short.
 *
 *   onKey(value, typos)   a key within `max` typos
 *   onStart(node)         optional: a branch whose first text.length letters are
 *                         within one typo of `text` (a longer word, half typed)
 *   Return true from onKey to stop the walk early.
 */
function walkNear(tree, text, max, onKey, onStart) {
  const length = text.length;
  const typed = new Array(length);
  for (let j = 0; j < length; j++) typed[j] = text.charCodeAt(j);
  const top = new Array(length + 1);
  for (let j = 0; j <= length; j++) top[j] = j;

  const visit = (parent, depth, above, twoAbove, letterAbove) => {
    for (let node = tree.firstChild[parent]; node >= 0; node = tree.nextSibling[node]) {
      const code = tree.letter[node];
      const row = new Array(length + 1);
      row[0] = depth + 1;
      let lowest = row[0];
      for (let j = 1; j <= length; j++) {
        let cell = Math.min(above[j] + 1, row[j - 1] + 1, above[j - 1] + (typed[j - 1] === code ? 0 : 1));
        if (twoAbove && j > 1 && code === typed[j - 2] && letterAbove === typed[j - 1]) cell = Math.min(cell, twoAbove[j - 2] + 1);
        row[j] = cell;
        if (cell < lowest) lowest = cell;
      }
      if (tree.value[node] >= 0 && row[length] <= max && onKey(tree.value[node], row[length])) return true;
      if (onStart && depth + 1 === length && row[length] <= 1) onStart(node);
      if (lowest <= max && visit(node, depth + 1, row, above, code)) return true;
    }
    return false;
  };
  visit(0, 0, top, null, -1);
}

/** Every key below a node (not the node's own). */
function keysBelow(tree, node, onKey) {
  for (let child = tree.firstChild[node]; child >= 0; child = tree.nextSibling[child]) {
    if (tree.value[child] >= 0) onKey(tree.value[child]);
    keysBelow(tree, child, onKey);
  }
}

const ascending = (a, b) => a - b;

/** Several ascending lists of company ids as one ascending list, each id once. */
function merge(lists, size) {
  if (lists.length === 0) return [];
  if (lists.length === 1) return lists[0];
  let total = 0;
  for (const list of lists) total += list.length;
  if (total * 8 < size) {
    const all = [];
    for (const list of lists) for (const id of list) all.push(id);
    all.sort(ascending);
    return all.filter((id, at) => at === 0 || id !== all[at - 1]);
  }
  const marked = new Uint8Array(size);
  for (const list of lists) for (const id of list) marked[id] = 1;
  const out = [];
  for (let id = 0; id < size; id++) if (marked[id]) out.push(id);
  return out;
}

export function buildLookup(companies, words) {
  const size = companies.length;
  const known = [...words.keys()]; // a word's id is its place here, the order the engine has always walked them in
  const infos = [...words.values()];
  const idOf = new Map(known.map((word, id) => [word, id]));
  const entries = (ids) => [...ids].sort(ascending).map((id) => [known[id], infos[id]]);

  // Words in dictionary order (by character code, which keeps a prefix's words together).
  const sorted = [...known].sort();
  const firstFrom = (prefix) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle] < prefix) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const wordTree = makeTree(sorted, sorted.map((word) => idOf.get(word)));

  // How each word sounds: the words sharing a sound, and a tree of the sounds.
  const bySound = new Map();
  infos.forEach((info, id) => {
    if (!info.sound) return;
    if (!bySound.has(info.sound)) bySound.set(info.sound, []);
    bySound.get(info.sound).push(id);
  });
  const sounds = [...bySound.keys()].sort();
  const soundTree = makeTree(sounds, sounds.map((_, at) => at));

  // For each word, the companies that have it in their name or former name.
  const holders = known.map(() => []);
  for (const company of companies) {
    for (const tokens of [company.nameTokens, company.formerTokens]) {
      for (const token of tokens) {
        const list = holders[idOf.get(token.norm)];
        if (list[list.length - 1] !== company.id) list.push(company.id);
      }
    }
  }

  // For every three characters in a row of a company number, the companies that have them.
  const pieces = new Map();
  for (const company of companies) {
    const number = company.cin;
    for (let i = 0; i + 3 <= number.length; i++) {
      const piece = number.slice(i, i + 3);
      let list = pieces.get(piece);
      if (!list) pieces.set(piece, (list = []));
      if (list[list.length - 1] !== company.id) list.push(company.id);
    }
  }
  /** The shortest list that any company number containing `text` must be on. Null: too short to say. */
  const shortlist = (text) => {
    if (text.length < 3) return null;
    let best = null;
    for (let i = 0; i + 3 <= text.length; i++) {
      const list = pieces.get(text.slice(i, i + 3));
      if (!list) return [];
      if (!best || list.length < best.length) best = list;
    }
    return best;
  };
  const all = () => companies.map((company) => company.id);

  return {
    /** Known words that start with `prefix` (the word itself included), in id order. */
    startingWith(prefix) {
      const ids = [];
      for (let at = firstFrom(prefix); at < sorted.length && sorted[at].startsWith(prefix); at++) ids.push(idOf.get(sorted[at]));
      return ids.sort(ascending).map((id) => known[id]);
    },
    startsAny(prefix) {
      const at = firstFrom(prefix);
      return at < sorted.length && sorted[at].startsWith(prefix);
    },
    /**
     * The words worth checking as a misspelling of `word`: within `typos` typos,
     * sounding the same or nearly, a known word that `word` starts with, or a
     * longer word that `word` is the half-typed start of. As [word, info], in id order.
     */
    near(word, typos, sound) {
      const ids = new Set();
      if (typos > 0) {
        const onStart = word.length >= 5 ? (node) => keysBelow(wordTree, node, (id) => ids.add(id)) : null;
        walkNear(wordTree, word, typos, (id) => void ids.add(id), onStart);
      }
      if (sound.length >= 4) for (const id of bySound.get(sound) ?? []) ids.add(id);
      if (sound.length >= 5) {
        walkNear(soundTree, sound, 1, (at) => {
          for (const id of bySound.get(sounds[at])) ids.add(id);
        });
      }
      for (let end = 4; end < word.length; end++) {
        const id = idOf.get(word.slice(0, end));
        if (id !== undefined) ids.add(id);
      }
      return entries(ids);
    },
    /** Known words within `typos` typos of `word`, as [word, info], in id order. */
    within(word, typos) {
      const ids = new Set();
      walkNear(wordTree, word, typos, (id) => void ids.add(id));
      return entries(ids);
    },
    /** How far the nearest known word is, if one is within `typos`. Infinity if none. */
    fewestTypos(word, typos) {
      let fewest = Infinity;
      walkNear(wordTree, word, typos, (_, distance) => {
        if (distance < fewest) fewest = distance;
        return fewest === 0;
      });
      return fewest;
    },
    /** Ids of the companies whose name or former name has one of these known words. */
    companiesWith(wordList) {
      return merge(wordList.map((word) => holders[idOf.get(word)] ?? []), size);
    },
    /** At most this many companies have one of these known words. */
    countWith(wordList) {
      let count = 0;
      for (const word of wordList) count += holders[idOf.get(word)]?.length ?? 0;
      return count;
    },
    /** Ids of the companies whose number contains `text`, in id order. */
    numbersContaining(text) {
      const list = shortlist(text) ?? all();
      return list.filter((id) => companies[id].cin.includes(text));
    },
    anyNumberContains(text) {
      const list = shortlist(text) ?? all();
      return list.some((id) => companies[id].cin.includes(text));
    },
    /** At most this many company numbers contain `text`. */
    countNumbersContaining(text) {
      return (shortlist(text) ?? companies).length;
    },
    /**
     * Ids of the companies whose number could be within `typos` wrong characters
     * of `text`. Cut `text` into typos + 1 parts: that many mistakes cannot touch
     * every part, so a number that close must contain at least one part untouched.
     */
    numbersNear(text, typos) {
      const part = Math.floor(text.length / (typos + 1));
      const lists = [];
      for (let i = 0; i <= typos; i++) {
        lists.push(this.numbersContaining(text.slice(i * part, i === typos ? text.length : (i + 1) * part)));
      }
      return merge(lists, size);
    },
    merge: (lists) => merge(lists, size),
  };
}
