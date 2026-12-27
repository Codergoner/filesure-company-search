// Run with:  node --test tests/
// These tests use the real company list, so they check the behaviour a person
// would see on the page, not just the helpers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parseCsv } from '../src/csv.js';
import { buildIndex, search, groupByName, MAX_QUERY_LENGTH } from '../src/search.js';

const csvPath = fileURLToPath(new URL('../data/companies.csv', import.meta.url));
const index = buildIndex(parseCsv(readFileSync(csvPath, 'utf8')));

const names = (result, limit = 10) => result.matches.slice(0, limit).map((match) => match.company.name);
const topName = (query, filters) => search(index, query, filters).matches[0]?.company.name;

test('loads all 600 companies', () => {
  assert.equal(index.size, 600);
  assert.equal(index.states.length, 10);
  assert.deepEqual(index.statuses, ['Active', 'Amalgamated', 'Strike Off', 'Under Liquidation']);
});

test('nothing typed lists every company from A to Z', () => {
  const result = search(index, '   ');
  assert.equal(result.mode, 'browse');
  assert.equal(result.matches.length, 600);
  const listed = result.matches.map((match) => match.company.name);
  assert.deepEqual(listed, [...listed].sort((a, b) => a.localeCompare(b)));
});

test('an exact name comes first, ahead of its near-twins', () => {
  const result = search(index, 'Vasundhra Agro Private Limited');
  assert.equal(result.mode, 'match');
  assert.equal(result.matches[0].company.name, 'Vasundhra Agro Private Limited');
  // The near-twin has "India" and no "Private". Legal words are easy to get wrong,
  // so it is still listed, just lower down.
  assert.ok(names(result, 50).includes('Vasundhra Agro India Limited'), 'the near-twin is still listed');
  for (const match of result.matches) {
    const text = `${match.company.name} | ${match.company.formerName}`;
    assert.ok(text.includes('Vasundhra Agro'), `nothing unrelated is listed: ${text}`);
  }
});

test('case, punctuation and short legal forms do not matter', () => {
  assert.equal(topName('BLUEPEAK TRADING PVT. LTD.'), 'Bluepeak Trading Private Limited');
  assert.equal(topName('girnar infra (i) ltd'), 'Girnar Infra (India) Limited');
  assert.equal(topName('M/s Bluepeak Trading (P) Ltd'), 'Bluepeak Trading Private Limited');
});

test('spelling mistakes still find the company', () => {
  const cases = [
    ['Blupeak Tradng Private Limited', 'Bluepeak Trading Private Limited'],
    ['Vasundhara Agro Private Limited', 'Vasundhra Agro Private Limited'],
    ['Sahyadri Helthcare Pvt Ltd', 'Sahyadriya Healthcare Private Limited'],
    ['Kaveria Foods Private Limited', 'Kaveriya Foods Private Limited'],
    ['Yashodip Chemcals Private Limited', 'Yashodeep Chemicals Private Limited'],
    ['Zephyrus Logistcis Private Limited', 'Zephyrus Logistics Private Limited'],
    ['Harborly Sofware India Private Limited', 'Harbourly Software India Private Limited'],
    ['Westbrook Steel Limited', 'Westbrooke Steels Limited'],
  ];
  for (const [typed, expected] of cases) {
    assert.equal(topName(typed), expected, `"${typed}"`);
  }
});

test('a misspelling is reported so the page can say how it read the word', () => {
  const result = search(index, 'blupeak tradng');
  assert.deepEqual(result.respellings, [
    { typed: 'blupeak', readAs: 'Bluepeak' },
    { typed: 'tradng', readAs: 'Trading' },
  ]);
});

test('a correct spelling does not pull in look-alike words', () => {
  const result = search(index, 'infra');
  assert.ok(result.matches.length > 0);
  for (const match of result.matches) {
    const text = `${match.company.name} ${match.company.formerName}`.toLowerCase();
    assert.ok(text.includes('infra'), text);
  }
});

test('words run together or split apart are understood', () => {
  assert.equal(topName('blue peak trading private limited'), 'Bluepeak Trading Private Limited');
  assert.equal(topName('lotus field textiles india pvt ltd'), 'Lotusfield Textiles India Private Limited');
  assert.equal(topName('bluepeaktrading private limited'), 'Bluepeak Trading Private Limited');
});

test('results appear while the name is still being typed', () => {
  for (const typed of ['b', 'blu', 'bluep', 'bluepeak tr', 'blupe']) {
    const result = search(index, typed);
    assert.ok(result.matches.length > 0, `"${typed}" finds something`);
    assert.ok(result.matches[0].company.name.startsWith('B'), `"${typed}" → ${result.matches[0].company.name}`);
  }
});

test('a former name finds the company under its current name', () => {
  const result = search(index, 'Everline Foods Private Limited');
  const renamed = result.matches.find((match) => match.company.cin === 'U91543WB1991PTC100411');
  assert.ok(renamed, 'Quillon Agro (formerly Everline Foods Pvt Ltd) is listed');
  assert.equal(renamed.via, 'former');
  assert.equal(renamed.company.name, 'Quillon Agro India Private Limited');
  assert.ok(renamed.formerRanges.length > 0, 'the former name is highlighted');
});

test('a former name with a typo still works', () => {
  const result = search(index, 'Harbourley Electrcals');
  assert.ok(result.matches.some((match) => match.company.cin === 'U16488TG1997PTC100685'));
});

test('a name that is current for one company and former for another lists both, current first', () => {
  const result = search(index, 'Udayan Healthcare Limited');
  assert.equal(result.matches[0].company.name, 'Udayan Healthcare Limited');
  assert.equal(result.matches[0].via, 'name');
  const renamed = result.matches.find((match) => match.company.cin === 'U86586MH2014PLC102740');
  assert.ok(renamed, 'Vasundhra Packaging (formerly Udayan Healthcare Limited) is listed');
  assert.equal(renamed.via, 'former');
});

test('current name plus former name together finds the renamed company', () => {
  const result = search(index, 'quillon everline');
  assert.equal(result.mode, 'across');
  assert.equal(result.matches[0].company.cin, 'U91543WB1991PTC100411');
});

test('a full company number finds exactly one company', () => {
  const result = search(index, 'U26441RJ1988PLC100137');
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].company.name, 'Bluepeak Infra India Limited');
  assert.equal(result.matches[0].via, 'number');
  assert.deepEqual(result.matches[0].cinRange, [0, 21]);
});

test('a company number in lower case, with spaces or dashes, still works', () => {
  for (const typed of ['u26441rj1988plc100137', 'U26441 RJ 1988 PLC 100137', 'U26441-RJ-1988-PLC-100137']) {
    const result = search(index, typed);
    assert.equal(result.matches.length, 1, typed);
    assert.equal(result.matches[0].company.cin, 'U26441RJ1988PLC100137');
  }
});

test('part of a company number narrows the list', () => {
  assert.equal(search(index, 'U26441').matches[0].company.cin, 'U26441RJ1988PLC100137');
  assert.equal(search(index, '100137').matches[0].company.cin, 'U26441RJ1988PLC100137');
});

test('a company number with a wrong character offers the closest one', () => {
  const result = search(index, 'U26441RJ1988PLC100187');
  assert.equal(result.mode, 'near-number');
  assert.equal(result.matches[0].company.cin, 'U26441RJ1988PLC100137');
});

test('a name and a year together pick out one twin', () => {
  const result = search(index, 'bluepeak trading 1993');
  assert.equal(result.matches[0].company.cin, 'U15116WB1993PTC101096');
});

test('companies that share a name are grouped and counted', () => {
  const result = search(index, 'Manthan Logistics Private Limited');
  const groups = groupByName(result.matches, index);
  assert.equal(groups[0].name, 'Manthan Logistics Private Limited');
  assert.equal(groups[0].items.length, 5);
  assert.equal(groups[0].sharedBy, 5);
  assert.equal(new Set(groups[0].items.map((item) => item.company.cin)).size, 5);
});

test('filters narrow the matches and the counts show what the other choices would give', () => {
  const all = search(index, 'Manthan Logistics Private Limited');
  const filtered = search(index, 'Manthan Logistics Private Limited', { state: 'Telangana', statuses: ['Active'] });
  assert.ok(filtered.matches.length > 0 && filtered.matches.length < all.matches.length);
  for (const match of filtered.matches) {
    assert.equal(match.company.state, 'Telangana');
    assert.equal(match.company.status, 'Active');
  }
  assert.equal(filtered.total, all.total);
  const karnataka = filtered.facets.states.find((facet) => facet.value === 'Karnataka');
  assert.ok(karnataka.count > 0, 'other states still show how many Active matches they hold');
});

test('filters work with nothing typed', () => {
  const result = search(index, '', { state: 'Kerala', statuses: ['Active', 'Strike Off'] });
  assert.ok(result.matches.length > 0);
  for (const match of result.matches) {
    assert.equal(match.company.state, 'Kerala');
    assert.ok(['Active', 'Strike Off'].includes(match.company.status));
  }
});

test('when filters hide every match, the result says how many each filter is hiding', () => {
  const result = search(index, 'U26441RJ1988PLC100137', { state: 'Kerala', statuses: ['Strike Off'] });
  assert.equal(result.matches.length, 0);
  assert.equal(result.total, 1);
  assert.equal(result.withoutState, 0);
  assert.equal(result.withoutStatus, 0);
  const onlyState = search(index, 'U26441RJ1988PLC100137', { state: 'Kerala' });
  assert.equal(onlyState.withoutState, 1);
});

test('nothing matches: says so, and suggests close words', () => {
  const nothing = search(index, 'qwertyuiop');
  assert.equal(nothing.mode, 'none');
  assert.equal(nothing.matches.length, 0);
  const close = search(index, 'orchdl');
  assert.equal(close.mode, 'none');
  assert.deepEqual(close.suggestions, ['Orchidale']);
});

test('legal words alone never make a company a match for an unknown name', () => {
  const result = search(index, 'Tata Sons Private Limited');
  assert.equal(result.mode, 'none');
  assert.equal(result.matches.length, 0);
});

test('an extra word that fits nothing is dropped, and named', () => {
  const result = search(index, 'bluepeak zzzz');
  assert.equal(result.mode, 'partial');
  assert.deepEqual(result.unmatched, ['zzzz']);
  assert.ok(result.matches.every((match) => /bluepeak/i.test(`${match.company.name} ${match.company.formerName}`)));
});

test('a state or status typed into the box is offered as a filter', () => {
  const state = search(index, 'bluepeak tamil nadu');
  assert.deepEqual(state.filterHints, [{ kind: 'state', value: 'Tamil Nadu', query: 'bluepeak' }]);
  const status = search(index, 'struck off');
  assert.deepEqual(status.filterHints, [{ kind: 'status', value: 'Strike Off', query: '' }]);
});

test('a state can be named by its code or by part of its name', () => {
  assert.deepEqual(search(index, 'manthan logistics MH').filterHints, [{ kind: 'state', value: 'Maharashtra', query: 'manthan logistics' }]);
  assert.deepEqual(search(index, 'kaveriya bengal').filterHints, [{ kind: 'state', value: 'West Bengal', query: 'kaveriya' }]);
  assert.deepEqual(search(index, 'kaveriya west').filterHints, [], '"west" alone is too little to go on');
  assert.deepEqual(search(index, 'kaveriya foods').filterHints, [], 'no hint when every word matched');
});

test('words around a name that are not part of it are ignored', () => {
  for (const typed of ['The Bluepeak Trading Co.', 'M/s. Bluepeak Trading and Company', 'Bluepeak Trading Private Limited Company']) {
    const result = search(index, typed);
    assert.equal(result.mode, 'match', typed);
    assert.equal(result.matches[0].company.name, 'Bluepeak Trading Private Limited', typed);
  }
  assert.equal(search(index, 'the').mode, 'none', 'a search of only such words still means something');
});

test('odd input does not break anything', () => {
  for (const typed of ['', '   ', '!!!', '()', '<script>alert(1)</script>', '%%% &&&', '🙂🙂', 'a'.repeat(5000), '1', '00']) {
    const result = search(index, typed);
    assert.ok(Array.isArray(result.matches), JSON.stringify(typed.slice(0, 20)));
    assert.ok(result.query.length <= MAX_QUERY_LENGTH);
  }
  assert.equal(search(index, '!!!').mode, 'browse', 'punctuation alone counts as nothing typed');
});

test('a stray digit or two does not match every company number', () => {
  // Found by typing junk into the page: "1" sits inside almost every number.
  assert.equal(search(index, '<img src=x onerror=alert(1)>').mode, 'none');
  assert.equal(search(index, 'bluepeak 1').mode, 'partial');
  const startOfNumber = search(index, '19');
  assert.equal(startOfNumber.mode, 'browse', 'too short to search on: the full list stays up');
  assert.equal(startOfNumber.tooShort, true);
  assert.ok(search(index, '1993').matches.length > 0, 'a full year is enough to search on');
});

test('highlight ranges sit inside the text they point at', () => {
  for (const typed of ['blupeak tradng', 'everline foods', 'U26441', 'girnar infra (i) ltd', 'blue peak']) {
    for (const match of search(index, typed).matches) {
      for (const [start, end] of match.nameRanges) {
        assert.ok(start >= 0 && end <= match.company.name.length && start < end);
      }
      for (const [start, end] of match.formerRanges) {
        assert.ok(start >= 0 && end <= match.company.formerName.length && start < end);
      }
      if (match.cinRange) assert.ok(match.cinRange[0] >= 0 && match.cinRange[1] <= match.company.cin.length);
    }
  }
});
