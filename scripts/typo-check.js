// Stress check: damage every company's name on purpose and see whether the
// search still finds it.   Run with:  node scripts/typo-check.js
//
// For each company we make misspelt versions of its name (drop a letter, swap
// two neighbours, replace a letter, double a letter), search for them, and note
// where the right name lands in the results. Results are grouped by name on the
// page, so "position" means the position of the name's group.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/csv.js';
import { buildIndex, search, groupByName } from '../src/search.js';

const csvPath = fileURLToPath(new URL('../data/companies.csv', import.meta.url));
const index = buildIndex(parseCsv(readFileSync(csvPath, 'utf8')));

// A small seeded random generator, so every run gives the same numbers.
let seed = 20261228;
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = (n) => Math.floor(random() * n);
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

function damage(word) {
  if (word.length < 4) return word;
  const at = 1 + pick(word.length - 1); // keep the first letter, as people usually do
  const kind = pick(4);
  if (kind === 0) return word.slice(0, at) + word.slice(at + 1); // dropped letter
  if (kind === 1 && at < word.length - 1) return word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2); // swapped
  if (kind === 2) return word.slice(0, at) + LETTERS[pick(26)] + word.slice(at + 1); // wrong letter
  return word.slice(0, at) + word[at] + word.slice(at); // doubled letter
}

/** Misspell `count` different words of the name, never the legal words. */
function misspell(name, count) {
  const words = name.split(' ');
  const telling = words.map((_, i) => i).filter((i) => !/^\(?(india|private|limited|pvt|ltd)\)?$/i.test(words[i]));
  for (let n = 0; n < count && telling.length; n++) {
    const i = telling.splice(pick(telling.length), 1)[0];
    words[i] = damage(words[i]);
  }
  return words.join(' ');
}

function position(query, wantedName) {
  const groups = groupByName(search(index, query).matches, index);
  const at = groups.findIndex((group) => group.name === wantedName);
  return at < 0 ? Infinity : at + 1;
}

function run(label, makeQuery, wanted = (company) => company.name, rounds = 5) {
  let first = 0;
  let topThree = 0;
  let found = 0;
  let total = 0;
  const misses = [];
  for (let round = 0; round < rounds; round++) {
    for (const company of index.companies) {
      const query = makeQuery(company);
      if (query == null) continue;
      const at = position(query, wanted(company));
      total++;
      if (at === 1) first++;
      if (at <= 3) topThree++;
      if (at !== Infinity) found++;
      else if (misses.length < 3) misses.push(query);
    }
  }
  const pct = (n) => `${((100 * n) / total).toFixed(1)}%`.padStart(6);
  console.log(`${label.padEnd(46)} ${String(total).padStart(5)} searches   first ${pct(first)}   top 3 ${pct(topThree)}   found ${pct(found)}`);
  if (misses.length) console.log(`    not found, for example: ${misses.map((miss) => `"${miss}"`).join(', ')}`);
}

const withoutLegalWords = (name) => name.replace(/\s*\(?\b(India|Private|Limited)\b\)?/g, '').trim();

console.log(`${index.size} companies\n`);
run('Full name, typed correctly', (c) => c.name, undefined, 1);
run('Full name, one word misspelt', (c) => misspell(c.name, 1));
run('Full name, two words misspelt', (c) => misspell(c.name, 2));
run('Name without legal words, one word misspelt', (c) => misspell(withoutLegalWords(c.name), 1));
run('Full name in capitals with Pvt. Ltd.', (c) => c.name.toUpperCase().replace('PRIVATE', 'PVT.').replace('LIMITED', 'LTD.'), undefined, 1);
run('No spaces, typed correctly', (c) => c.name.replace(/[\s()]/g, ''), undefined, 1);
run('No spaces, one word misspelt', (c) => misspell(c.name, 1).replace(/[\s()]/g, ''));
run('No spaces or legal words, one word misspelt', (c) => misspell(withoutLegalWords(c.name), 1).replace(/\s/g, ''));
run('Former name, typed correctly', (c) => c.formerName || null, undefined, 1);
run('Former name, one word misspelt', (c) => (c.formerName ? misspell(c.formerName, 1) : null));

// Company numbers: exact, lower case with spaces, and one character wrong.
let exact = 0;
let spaced = 0;
let oneOff = 0;
for (const company of index.companies) {
  const only = (query) => {
    const matches = search(index, query).matches;
    return matches.length >= 1 && matches[0].company.cin === company.cin;
  };
  const cin = company.cin;
  if (only(cin)) exact++;
  if (only(`${cin.slice(0, 6)} ${cin.slice(6, 8)} ${cin.slice(8, 12)} ${cin.slice(12, 15)} ${cin.slice(15)}`.toLowerCase())) spaced++;
  const at = 1 + pick(cin.length - 1);
  const wrong = cin.slice(0, at) + (/\d/.test(cin[at]) ? String((Number(cin[at]) + 1 + pick(8)) % 10) : 'X') + cin.slice(at + 1);
  if (only(wrong)) oneOff++;
}
console.log(`\nCompany number, exact:               ${exact} of ${index.size} first`);
console.log(`Company number, lower case + spaces: ${spaced} of ${index.size} first`);
console.log(`Company number, one character wrong: ${oneOff} of ${index.size} first`);

// Speed: the page searches on every keystroke.
const samples = ['bluepeak', 'blupeak tradng pvt ltd', 'U26441RJ1988PLC100187', 'vasundhara agro india private limited', 'a'];
const started = performance.now();
for (let i = 0; i < 200; i++) for (const sample of samples) search(index, sample);
console.log(`\nAverage time per search: ${((performance.now() - started) / (200 * samples.length)).toFixed(2)} ms`);
