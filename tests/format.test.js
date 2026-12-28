import test from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';
import { formatDate, formatCapital, formatRupees, shorten, listWithOr, explainCin, STATUS_MEANINGS } from '../src/format.js';
import { parseCsv } from '../src/csv.js';
import { buildIndex } from '../src/search.js';

const index = buildIndex(parseCsv(readFileSync(new URL('../data/companies.csv', import.meta.url), 'utf8')));

test('dates read the way they are written in India', () => {
  assert.equal(formatDate('2023-07-22'), '22 Jul 2023');
  assert.equal(formatDate('1985-01-05'), '5 Jan 1985');
  assert.equal(formatDate(''), 'Not recorded');
  assert.equal(formatDate('22/07/2023'), '22/07/2023', 'an unexpected format is shown as it came');
});

test('capital is shown in lakh and crore, with the exact figure available', () => {
  assert.equal(formatCapital(14200000), '₹1.42 crore');
  assert.equal(formatCapital(10000000), '₹1 crore');
  assert.equal(formatCapital(600000), '₹6 lakh');
  assert.equal(formatCapital(50000), '₹50,000');
  assert.equal(formatCapital(null), 'Not recorded');
  assert.equal(formatRupees(14200000), '₹1,42,00,000');
});

test('long text is cut and lists are joined for sentences', () => {
  assert.equal(shorten('short'), 'short');
  assert.equal(shorten('x'.repeat(100), 10), `${'x'.repeat(9)}…`);
  assert.equal(listWithOr(['Active']), 'Active');
  assert.equal(listWithOr(['Active', 'Strike Off']), 'Active or Strike Off');
  assert.equal(listWithOr(['a', 'b', 'c']), 'a, b or c');
});

test('a company number is explained part by part', () => {
  const parts = explainCin('U26441RJ1988PLC100137', index.stateCodes);
  assert.equal(parts.map(({ part }) => part).join(''), 'U26441RJ1988PLC100137', 'the parts add up to the number');
  assert.deepEqual(parts.map(({ meaning }) => meaning), [
    'Not listed on a stock exchange', 'Industry code', 'Rajasthan', 'Year it was incorporated', 'Public company', 'Registration number',
  ]);
  assert.deepEqual(explainCin('not a number'), []);
});

test('the explanation agrees with the record, for every company in the list', () => {
  for (const company of index.companies) {
    const [, , state, year, type] = explainCin(company.cin, index.stateCodes);
    assert.equal(state.meaning, company.state, company.cin);
    assert.equal(year.part, company.incorporated.slice(0, 4), company.cin);
    assert.equal(type.meaning, /Private/.test(company.name) ? 'Private company' : 'Public company', company.cin);
  }
});

test('every status in the list has a plain meaning', () => {
  for (const status of index.statuses) assert.ok(STATUS_MEANINGS[status], status);
});
