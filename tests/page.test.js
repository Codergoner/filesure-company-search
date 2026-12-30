// A page shows ten matches, so the page asks search() for ten (`page.limit`) and
// the engine works out only those in full. That must never change the answer:
// every search here is run both ways, and the page's matches have to be the
// first matches of the full list, in every detail, with the same counts.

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
function plain(value) {
  return JSON.parse(
    JSON.stringify(value, (key, item) => {
      if (key === 'company') return item.cin;
      if (key === 'tokens') return item.map((token) => token.norm);
      if (item instanceof Map) return [...item];
      if (item instanceof Set) return [...item];
      return item;
    }),
  );
}

// The orders the page offers, written the plain way: sort the full list, ties keep the engine's order.
const ORDERS = {
  relevance: null,
  name: (a, b) => a.name.localeCompare(b.name, 'en-IN'),
  newest: (a, b) => b.incorporated.localeCompare(a.incorporated),
  oldest: (a, b) => a.incorporated.localeCompare(b.incorporated),
  capital: (a, b) => b.capital - a.capital,
};

function assertSamePage(index, query, filters, order, limit) {
  const full = search(index, query, filters);
  const page = search(index, query, filters, { limit, order });
  const compare = ORDERS[order];
  const ordered = compare ? [...full.matches].sort((a, b) => compare(a.company, b.company)) : full.matches;
  const about = `${JSON.stringify(query)} ${JSON.stringify(filters)} ${order} ${limit}`;
  assert.deepEqual(plain(page.matches), plain(ordered.slice(0, limit)), `matches for ${about}`);
  assert.deepEqual(plain({ ...page, matches: null }), plain({ ...full, matches: null }), `everything else for ${about}`);
  assert.equal(page.count, full.matches.length);
}

const BROAD = ['', 'p', 'pr', 'limited', 'private limited', 'india', 'tra', 'kerala', 'active', 'u2', 'struck off', 'infra kerala', 'zzqx', '100', 'bluepeak', 'bluepeak trading co', 'aarohan infra', 'U26441', 'ptc', '2019'];

function check(rows, queries) {
  const index = buildIndex(rows);
  const random = randomFrom(11);
  const filterSets = [{}, { state: index.states[1] }, { statuses: [index.statuses[1]] }, { state: index.states[0], statuses: index.statuses.slice(0, 2) }, { state: 'Nowhere' }];
  for (const query of queries) {
    for (const filters of filterSets) {
      const order = Object.keys(ORDERS)[random.pick(5)];
      assertSamePage(index, query, filters, order, [1, 10, 30, 1000000][random.pick(4)]);
      assertSamePage(index, query, filters, 'relevance', 10);
    }
  }
}

test('a page of the real list is the start of the full list', () => {
  const random = randomFrom(3);
  const queries = [...BROAD];
  for (let n = 0; n < 60; n++) queries.push(...Object.values(searchesFor(realRows[random.pick(realRows.length)], random)).filter(Boolean));
  for (const row of realRows.slice(0, 80)) queries.push(row.name, row.name.split(' ')[0], row.old_name, `${row.name.split(' ')[0]} ${row.state}`, row.company_number.slice(0, 8));
  check(realRows, queries.filter(Boolean));
});

test('a page of a 5,000-company list is the start of the full list', () => {
  const rows = makeCompanies(5000);
  const random = randomFrom(5);
  const queries = [...BROAD];
  for (let n = 0; n < 25; n++) queries.push(...Object.values(searchesFor(rows[random.pick(rows.length)], random)).filter(Boolean));
  check(rows, queries);
});

test('a page limit of zero still counts every match', () => {
  const index = buildIndex(realRows);
  const page = search(index, 'limited', {}, { limit: 0 });
  assert.equal(page.matches.length, 0);
  assert.equal(page.count, search(index, 'limited').matches.length);
});
