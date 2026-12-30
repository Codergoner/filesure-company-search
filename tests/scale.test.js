// The lookup tables must never change what a search finds: they only shorten the
// list of words and companies the rules are run on. So every search here is run
// twice, once with the tables and once walking the whole list, and the two
// results have to be the same in every detail.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/csv.js';
import { buildIndex, search } from '../src/search.js';
import { makeCompanies, searchesFor } from '../scripts/scale-check.js';

const realRows = parseCsv(readFileSync(fileURLToPath(new URL('../data/companies.csv', import.meta.url)), 'utf8'));

function randomFrom(seed) {
  let state = seed >>> 0;
  const next = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return { next, pick: (n) => Math.floor(next() * n) };
}

/** A result as plain data, so two of them can be compared. A company is named by its number. */
function plain(result) {
  return JSON.parse(
    JSON.stringify(result, (key, value) => {
      if (key === 'company') return value.cin;
      if (key === 'tokens') return value.map((token) => token.norm);
      if (value instanceof Map) return [...value];
      if (value instanceof Set) return [...value];
      return value;
    }),
  );
}

function assertSame(rows, queries, filters) {
  const withTables = buildIndex(rows);
  const without = buildIndex(rows, { indexed: false });
  assert.ok(withTables.lookup && !without.lookup);
  for (const query of queries) {
    assert.deepEqual(plain(search(withTables, query, filters)), plain(search(without, query, filters)), `search for ${JSON.stringify(query)}`);
  }
}

/** One typo: a letter dropped, replaced or added. */
function damage(text, random) {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  if (text.length < 2) return text;
  const at = 1 + random.pick(text.length - 1);
  const kind = random.pick(4);
  if (kind === 0) return text.slice(0, at) + text.slice(at + 1);
  if (kind === 1) return text.slice(0, at) + letters[random.pick(36)] + text.slice(at + 1);
  if (kind === 2 && at < text.length - 1) return text.slice(0, at) + text[at + 1] + text[at] + text.slice(at + 2);
  return text.slice(0, at) + letters[random.pick(36)] + text.slice(at);
}

/** Everything a person might type for one company, right and wrong. */
function searchesAbout(row, random) {
  const bare = row.name.replace(/\s*\(?\b(India|Private|Limited)\b\)?/g, '').trim();
  const number = row.company_number;
  return [
    row.name,
    bare,
    damage(row.name, random),
    damage(bare, random),
    damage(damage(bare, random), random),
    row.name.replace(/\s/g, ''),
    damage(bare.replace(/\s/g, ''), random),
    row.old_name,
    row.old_name && damage(row.old_name, random),
    number,
    number.toLowerCase().replace(/(.{6})(..)(....)(...)/, '$1 $2 $3 $4 '),
    `CIN: ${number}`,
    number.slice(0, 3 + random.pick(15)),
    number.slice(random.pick(15)),
    damage(number, random),
    damage(damage(number, random), random),
    number.slice(6, 12),
    `${bare} ${row.state}`,
    `${bare} ${row.status}`,
    `${bare} ${row.incorporated.slice(0, 4)}`,
    bare.slice(0, 1 + random.pick(bare.length)),
    `The ${bare} Co.`,
    `${bare.split(' ')[0]} qzxv`,
  ].filter(Boolean);
}

const ODD_INPUT = ['', ' ', 'a', 'x', 'u2', '19', '100', 'pvt ltd', 'private limited', 'india', 'the', '@@@@', 'zzzzz', 'tata sons', 'Reliance Foods', 'kerala', 'active', 'struck off', 'x'.repeat(130), '<img src=x onerror=alert(1)>', 'Aar0han Logistics', 'blue peak', 'agronomy5', 'aaghrro', 'Vasundhra Aaghrro'];

function junk(random, count) {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789 ';
  return Array.from({ length: count }, () => Array.from({ length: 1 + random.pick(12) }, () => letters[random.pick(37)]).join(''));
}

test('the real list: every other company, searched 23 ways, gives the same result with and without the lookup tables', () => {
  const random = randomFrom(11);
  const queries = new Set([...ODD_INPUT, ...junk(random, 300)]);
  for (const row of realRows.filter((_, at) => at % 2 === 0)) for (const query of searchesAbout(row, random)) queries.add(query);
  assertSame(realRows, queries);
});

test('the real list: the same holds with a state and a status filter on', () => {
  const random = randomFrom(12);
  const queries = new Set(ODD_INPUT);
  for (const row of realRows.filter((_, at) => at % 6 === 1)) for (const query of searchesAbout(row, random)) queries.add(query);
  assertSame(realRows, queries, { state: 'Kerala', statuses: ['Active', 'Strike Off'] });
});

test('a made-up list of 3,000 companies and 300 brands: the same result with and without the lookup tables', () => {
  const rows = makeCompanies(3000, 7);
  const random = randomFrom(13);
  const queries = new Set([...ODD_INPUT, ...junk(random, 100)]);
  for (let n = 0; n < 45; n++) {
    const row = rows[random.pick(rows.length)];
    for (const query of searchesAbout(row, random)) queries.add(query);
    for (const query of Object.values(searchesFor(row, random))) if (query) queries.add(query);
  }
  assertSame(rows, queries);
});

test('with the lookup tables, a search costs about the same on a list ten times the size', () => {
  const timeOf = (size) => {
    const rows = makeCompanies(size, 3);
    const index = buildIndex(rows);
    const random = randomFrom(5);
    const queries = [];
    for (let n = 0; n < 30; n++) {
      const kinds = searchesFor(rows[random.pick(rows.length)], random);
      queries.push(kinds['full name'], kinds['one word misspelt'], kinds['company number'], kinds['one wrong digit']);
    }
    for (const query of queries) search(index, query); // warm up
    const start = performance.now();
    for (const query of queries) search(index, query);
    return (performance.now() - start) / queries.length;
  };
  const small = timeOf(2000);
  const large = timeOf(20000);
  // Walking the whole list would take ten times as long. Allow a wide margin for a busy machine.
  assert.ok(large < small * 5 + 1, `a search took ${small.toFixed(3)} ms on 2,000 companies and ${large.toFixed(3)} ms on 20,000`);
});
