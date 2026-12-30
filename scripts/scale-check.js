// Scale check: how does the search behave when the list is far bigger than 600?
//
//   node scripts/scale-check.js                  10,000 and 100,000 companies
//   node scripts/scale-check.js 1000000          any sizes you name
//   node scripts/scale-check.js 100000 --scan    also time it with the indexes switched off
//
// The real list has 600 companies, so bigger lists are made up here: same shape
// of name, same states and statuses, same kind of company number, but with one
// new brand name for every ten companies, so the vocabulary grows the way a real
// register's does. Then the searches a person would type are timed: the name, the
// name misspelt, the name without spaces, the old name, the company number whole,
// in part and with a wrong character, and a search that matches nothing.
//
// Each search is timed the way the page runs it: asking for one page of ten
// matches. Last come the searches that fit most of the list ("limited", a single
// letter), timed that way and also asking for every match in full.

import { performance } from 'node:perf_hooks';
import { buildIndex, search } from '../src/search.js';

const INDUSTRIES = ['Chemicals', 'Steels', 'Textiles', 'Agro', 'Healthcare', 'Trading', 'Packaging', 'Electricals', 'Infra', 'Foods', 'Software', 'Logistics'];
const STATES = [['Delhi', 'DL'], ['Gujarat', 'GJ'], ['Karnataka', 'KA'], ['Kerala', 'KL'], ['Maharashtra', 'MH'], ['Rajasthan', 'RJ'], ['Tamil Nadu', 'TN'], ['Telangana', 'TG'], ['Uttar Pradesh', 'UP'], ['West Bengal', 'WB']];
const STATUSES = ['Active', 'Active', 'Active', 'Active', 'Active', 'Active', 'Strike Off', 'Strike Off', 'Amalgamated', 'Under Liquidation'];
const STARTS = ['b', 'ch', 'd', 'g', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'r', 's', 'sh', 't', 'v', 'y', 'z', 'br', 'kr', 'pr', 'tr', ''];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'aa', 'ee', 'ai', 'au'];
const ENDS = ['', 'n', 'r', 'l', 'm', 'sh', 'ya', 'ni', 'ka', 'ra', 'dra', 'line', 'peak', 'dale'];

/** A seeded random generator, so every run makes the same list. */
function randomFrom(seed) {
  let state = seed >>> 0;
  const next = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = (n) => Math.floor(next() * n);
  return { next, pick, of: (list) => list[pick(list.length)] };
}

function makeBrands(count, random) {
  const brands = new Set();
  while (brands.size < count) {
    let word = '';
    const syllables = 2 + random.pick(3);
    for (let i = 0; i < syllables; i++) word += random.of(STARTS) + random.of(VOWELS);
    word += random.of(ENDS);
    if (word.length >= 5) brands.add(word[0].toUpperCase() + word.slice(1));
  }
  return [...brands];
}

/** Rows shaped like data/companies.csv. */
export function makeCompanies(size, seed = 2026) {
  const random = randomFrom(seed);
  const brands = makeBrands(Math.max(25, Math.round(size / 10)), random);
  const numbers = new Set();
  const rows = [];
  const nameOf = () => {
    const base = `${random.of(brands)} ${random.of(INDUSTRIES)}`;
    const form = random.pick(20);
    if (form < 12) return `${base} Private Limited`;
    if (form < 15) return `${base} India Private Limited`;
    if (form < 18) return `${base} Limited`;
    return `${base} (India) Limited`;
  };
  while (rows.length < size) {
    const name = nameOf();
    const [state, code] = random.of(STATES);
    const year = 1985 + random.pick(40);
    const kind = name.includes('Private') ? 'PTC' : 'PLC';
    const number = `U${10000 + random.pick(90000)}${code}${year}${kind}${100000 + random.pick(900000)}`;
    if (numbers.has(number)) continue;
    numbers.add(number);
    rows.push({
      company_number: number,
      name,
      old_name: random.pick(100) < 15 ? nameOf().replace('Private Limited', 'Pvt Ltd') : '',
      state,
      incorporated: `${year}-${String(1 + random.pick(12)).padStart(2, '0')}-${String(1 + random.pick(28)).padStart(2, '0')}`,
      status: random.of(STATUSES),
      paid_up_capital_inr: String(100000 * (1 + random.pick(500))),
    });
  }
  return rows;
}

/** The searches a person might type for one company, by kind. */
export function searchesFor(row, random) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const [brand, industry] = row.name.split(' ');
  const at = 1 + random.pick(brand.length - 1);
  const misspelt = brand.slice(0, at) + letters[random.pick(26)] + brand.slice(at + 1);
  const number = row.company_number;
  const digit = 15 + random.pick(6);
  const wrongDigit = number.slice(0, digit) + ((Number(number[digit]) + 1) % 10) + number.slice(digit + 1);
  return {
    'full name': row.name,
    'brand and industry': `${brand} ${industry}`,
    'one word misspelt': `${misspelt} ${industry}`,
    'no spaces': `${brand}${industry}`.toLowerCase(),
    'old name': row.old_name,
    'company number': number,
    'part of a number': number.slice(15),
    'one wrong digit': wrongDigit,
    'nothing matches': `${brand.split('').reverse().join('')}qx zzvw`,
    'while typing (3 letters)': brand.slice(0, 3),
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const PAGE = { limit: 10 }; // what the page asks for
const BROAD = ['limited', 'private limited', 'p'];

function time(index, rows, samples) {
  const random = randomFrom(99);
  const timings = new Map();
  for (let n = 0; n < samples; n++) {
    const searches = searchesFor(rows[random.pick(rows.length)], random);
    for (const [kind, query] of Object.entries(searches)) {
      if (!query) continue;
      const start = performance.now();
      search(index, query, {}, PAGE);
      const took = performance.now() - start;
      if (!timings.has(kind)) timings.set(kind, []);
      timings.get(kind).push(took);
    }
  }
  return timings;
}

const ms = (value) => (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)).padStart(8);

function report(size, withScan) {
  const rows = makeCompanies(size);
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed;
  let start = performance.now();
  const index = buildIndex(rows);
  const built = performance.now() - start;
  globalThis.gc?.();
  const heap = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  console.log(`\n${size.toLocaleString('en-IN')} companies, ${index.words.size.toLocaleString('en-IN')} different words`);
  console.log(`  index built in ${built.toFixed(0)} ms, about ${heap.toFixed(0)} MB of memory`);

  const samples = size > 200000 ? 20 : 40;
  const fast = time(index, rows, samples);
  let slow = null;
  if (withScan) {
    const plain = buildIndex(rows, { indexed: false });
    slow = time(plain, rows, size > 50000 ? 5 : samples);
  }
  console.log(`  ${'search (milliseconds)'.padEnd(28)}${'typical'.padStart(8)}${'slowest'.padStart(8)}${slow ? 'no index'.padStart(10) : ''}`);
  for (const [kind, values] of fast) {
    const line = `  ${kind.padEnd(28)}${ms(median(values))}${ms(Math.max(...values))}`;
    const without = slow?.get(kind); // the few searches timed without the tables may not include every kind
    console.log(slow ? `${line}${(without ? ms(median(without)) : '-').padStart(10)}` : line);
  }

  const timed = (query, page) =>
    median(
      [1, 2, 3, 4, 5].map(() => {
        const begin = performance.now();
        search(index, query, {}, page);
        return performance.now() - begin;
      }),
    );
  console.log(`  ${'fits most of the list'.padEnd(28)}${'one page'.padStart(8)}${'in full'.padStart(8)}`);
  for (const query of BROAD) console.log(`  ${JSON.stringify(query).padEnd(28)}${ms(timed(query, PAGE))}${ms(timed(query, null))}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sizes = process.argv.slice(2).filter((arg) => /^\d+$/.test(arg)).map(Number);
  for (const size of sizes.length ? sizes : [10000, 100000]) report(size, process.argv.includes('--scan'));
}
