import test from 'node:test';
import assert from 'node:assert/strict';

import { formatDate, formatCapital, formatRupees, shorten, listWithOr } from '../src/format.js';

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
