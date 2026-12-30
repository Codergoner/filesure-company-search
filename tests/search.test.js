// Run with:  node --test tests/
// These tests use the real company list, so they check the behaviour a person
// would see on the page, not just the helpers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parseCsv } from '../src/csv.js';
import { buildIndex, search, groupByName, hasTrait, MAX_QUERY_LENGTH } from '../src/search.js';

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

test('a name typed without spaces works, even with a typo', () => {
  const cases = [
    ['bluepakinfra', 'Bluepeak Infra Private Limited'],
    ['KaveriyaTradign', 'Kaveriya Trading Private Limited'], // the slip is in the second word
    ['chandikatexttiles', 'Chandika Textiles Private Limited'],
    ['parvatiyTarading', 'Parvatiya Trading Private Limited'], // letters swapped across the join
    ['BluepeakInfraIndiaLimited', 'Bluepeak Infra India Limited'], // the whole name, four words
    ['ManthanLogisticcsPvtLtd', 'Manthan Logistics Private Limited'],
    ['QuillnoAgro India Private Limited', 'Quillon Agro India Private Limited'],
  ];
  for (const [typed, expected] of cases) {
    const result = search(index, typed);
    assert.equal(result.mode, 'match', typed);
    assert.ok(names(result, 5).includes(expected), `"${typed}" → ${names(result, 3).join(', ')}`);
  }
  assert.deepEqual(search(index, 'BluepakInfra').respellings, [{ typed: 'Bluepak', readAs: 'Bluepeak' }], 'and the page says how it was read');
  assert.deepEqual(search(index, 'BluepeakInfra').respellings, [], 'with nothing to say when it was spelt right');
});

test('every company is found by its name without spaces', () => {
  for (const company of index.companies) {
    const joined = company.name.replace(/[\s()]/g, '');
    const result = search(index, joined);
    assert.ok(result.matches.slice(0, 12).some((match) => match.company.id === company.id), joined);
  }
});

test('a joined word that is not a company name is not forced into one', () => {
  // The last two are three slips away from Manthan Agro and Quillon Agro: too many to guess.
  for (const typed of ['indrajal', 'foodpanda', 'steelcase', 'westlifefoodz', 'x'.repeat(120), 'menthoneagro', 'suillineagro']) {
    assert.notEqual(search(index, typed).mode, 'match', typed);
  }
});

test('results appear while the name is still being typed', () => {
  for (const typed of ['b', 'blu', 'bluep', 'bluepeak tr', 'blupe', 'bluepeaktr', 'bluepaktrad']) {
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

test('a company number pasted with its label still finds the company', () => {
  // Found by checking against the brief: "CIN: U26441…" was announced as "no company matches".
  const labelled = ['CIN: U26441RJ1988PLC100137', 'cin U26441RJ1988PLC100137', 'CIN No. u26441 rj 1988 plc 100137', 'Company number U26441RJ1988PLC100137', 'CIN-100137'];
  for (const typed of labelled) {
    const result = search(index, typed);
    assert.equal(result.mode, 'match', typed);
    assert.equal(result.matches.length, 1, typed);
    assert.equal(result.matches[0].company.cin, 'U26441RJ1988PLC100137', typed);
  }
  assert.equal(search(index, 'CIN: U26441RJ1988PLC100187').mode, 'near-number', 'a wrong digit after the label is still a close match');
  assert.equal(search(index, 'cin').mode, 'none', 'the label on its own is not a search');
});

test('a digit typed for a letter is a spelling mistake, not a company number', () => {
  const result = search(index, 'Aar0han Logistics');
  assert.equal(result.mode, 'match');
  assert.deepEqual(names(result), ['Aarohan Logistics Private Limited', 'Aarohan Logistics India Private Limited']);
  assert.deepEqual(result.respellings, [{ typed: 'Aar0han', readAs: 'Aarohan' }]);
  assert.equal(topName('Blupeak Trad1ng'), 'Bluepeak Trading Private Limited');
  // Pieces of a real number keep working, even the ones that are mostly letters.
  assert.equal(search(index, 'RJ1988PLC').matches.some((match) => match.company.cin === 'U26441RJ1988PLC100137'), true);
  assert.equal(search(index, 'PLC1').mode, 'match');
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
  assert.deepEqual(search(index, 'orchdl pharma').suggestions, ['Orchidale'], 'even when another word fits nothing');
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

/* ---- a state or status typed with the name */

const typedFilter = (result) => result.typedFilters.map(({ kind, value }) => `${kind}: ${value}`);

test('a state typed with a name lists that state first, for every company that shares its name', () => {
  // Found in review: "bluepeak trading west bengal" listed the Kerala company on top.
  for (const company of index.companies) {
    if (index.nameCounts.get(company.name) < 2) continue;
    const result = search(index, `${company.name} ${company.state}`);
    assert.equal(result.mode, 'match', result.query);
    assert.equal(result.matches[0].company.state, company.state, result.query);
    assert.equal(result.matches[0].company.name, company.name, result.query);
  }
  const all = search(index, 'bluepeak trading west bengal').matches.map((match) => match.company.state);
  assert.deepEqual(all, ['West Bengal', 'West Bengal', 'Kerala'], 'the other states stay listed, lower down');
});

test('a state can be typed by code, in part, or misspelt', () => {
  const cases = [
    ['manthan logistics MH', 'Maharashtra'],
    ['kaveriya bengal', 'West Bengal'],
    ['bluepeak trading west ben', 'West Bengal'],
    ['bluepeak trading west bengl', 'West Bengal'],
    ['manthan logistics telengana', 'Telangana'],
    ['chandika textiles maharastra', 'Maharashtra'],
    ['bluepeak trading ker', 'Kerala'],
  ];
  for (const [typed, state] of cases) {
    const result = search(index, typed);
    assert.deepEqual(typedFilter(result), [`state: ${state}`], typed);
    assert.equal(result.mode, 'match', typed);
    assert.equal(result.matches[0].company.state, state, typed);
    assert.equal(result.respellings.at(-1).readAs, state, `"${typed}" says how it was read`);
  }
  // Both words belong to the state: this is not a search for Westbrooke Trading.
  assert.equal(search(index, 'trading west bengl').nameText, 'trading');
});

test('a word is not taken for a state when it could be part of a name', () => {
  assert.deepEqual(typedFilter(search(index, 'kaveriya foods')), []);
  assert.deepEqual(typedFilter(search(index, 'Delphi Software')), [], 'names start with the brand, so a first word is not a misspelt state');
  assert.equal(search(index, 'u26441 rj 1988 plc 100187').mode, 'near-number', 'the RJ in a company number is not a search for Rajasthan');
  assert.deepEqual(typedFilter(search(index, 'u26441 rj 1988 plc 555555')), []);
});

test('a status typed with a name lists those companies first', () => {
  const result = search(index, 'bluepeak active');
  assert.deepEqual(typedFilter(result), ['status: Active']);
  const active = result.matches.map((match) => match.company.status === 'Active');
  assert.ok(active.includes(true) && active.includes(false));
  assert.ok(active.lastIndexOf(true) < active.indexOf(false), 'no active company comes after another one');
  const both = search(index, 'kaveriya trading struck off karnataka');
  assert.ok(both.typedFilters.every((filter) => hasTrait(both.matches[0].company, filter)), 'a company with both comes first');
});

test('a state or status on its own lists the companies that have it', () => {
  const kerala = search(index, 'kerala');
  assert.equal(kerala.matches.length, 52);
  assert.ok(kerala.matches.every((match) => match.company.state === 'Kerala'));
  assert.equal(search(index, 'struck off').matches.length, 85);
});

/* ---- no company fits */

test('an unknown brand is not a match just because its trade is common', () => {
  // Found in review: "Reliance Foods" was announced as 49 matches.
  for (const typed of ['Reliance Foods', 'Tata Steel Limited', 'Apollo Healthcare', 'Mahindra Logistics']) {
    const result = search(index, typed);
    assert.equal(result.mode, 'partial', typed);
    assert.deepEqual(result.suggestions, [], typed);
  }
  const result = search(index, 'Reliance Foods');
  assert.deepEqual(result.unmatched, ['Reliance']);
  assert.deepEqual(result.matchedWords, ['Foods']);
});

test('a badly misspelt brand is offered as "did you mean", and the offer works', () => {
  const result = search(index, 'lupeak trading');
  assert.deepEqual(result.suggestions, ['Bluepeak trading']);
  assert.equal(topName(result.suggestions[0]), 'Bluepeak Trading Private Limited');
});

/* ---- one test per ranking rule, on lists small enough to check by eye */

const make = (...rows) =>
  buildIndex(rows.map(([name, more = {}], i) => ({ company_number: `U${10000 + i}DL2001PTC${200000 + i}`, name, state: 'Delhi', status: 'Active', incorporated: '2001-01-01', ...more })));
const order = (list, query) => search(list, query).matches.map((match) => match.company.name);

test('rule: a name typed exactly as registered beats the same name with brackets', () => {
  const list = make(['Girnar Infra (India) Limited'], ['Girnar Infra India Limited']);
  assert.equal(order(list, 'Girnar Infra India Limited')[0], 'Girnar Infra India Limited');
  assert.equal(order(list, 'girnar infra (india) ltd')[0], 'Girnar Infra (India) Limited');
});

test('rule: a name typed in full beats a longer one that contains it', () => {
  assert.deepEqual(order(make(['Alpha Beta Limited'], ['Beta Limited']), 'beta limited'), ['Beta Limited', 'Alpha Beta Limited']);
  // Even when the full name is a former one, and the words are in another order.
  const renamed = make(['Girnar Foods India Limited'], ['Aarohan Limited', { old_name: 'Girnar Foods Limited' }]);
  assert.deepEqual(order(renamed, 'foods girnar limited'), ['Aarohan Limited', 'Girnar Foods India Limited']);
});

test('rule: a current name comes before the same former name', () => {
  const list = make(['Aarohan Foods Limited', { old_name: 'Girnar Foods Limited' }], ['Girnar Foods Limited']);
  assert.deepEqual(order(list, 'girnar foods'), ['Girnar Foods Limited', 'Aarohan Foods Limited']);
});

test('rule: fewer untyped words first, then the plain name before its India variant', () => {
  assert.deepEqual(order(make(['Girnar Agro Foods Limited'], ['Girnar Limited']), 'girnar'), ['Girnar Limited', 'Girnar Agro Foods Limited']);
  assert.deepEqual(order(make(['Girnar India Limited'], ['Girnar Limited']), 'girnar'), ['Girnar Limited', 'Girnar India Limited']);
});

test('rule: among companies with one name, active ones first, then by state, then oldest first', () => {
  const list = make(
    ['Girnar Limited', { state: 'Assam', status: 'Strike Off' }],
    ['Girnar Limited', { state: 'Kerala', incorporated: '2005-01-01' }],
    ['Girnar Limited', { state: 'Kerala', incorporated: '1999-01-01' }],
    ['Girnar Limited', { state: 'Delhi' }],
  );
  const got = search(list, 'girnar').matches.map(({ company }) => `${company.state} ${company.incorporated.slice(0, 4)}`);
  assert.deepEqual(got, ['Delhi 2001', 'Kerala 1999', 'Kerala 2005', 'Assam 2001']);
});

test('rule: rare words count for more than common ones', () => {
  const list = make(['Girnar Steels Limited'], ['Aarohan Foods Limited'], ['Devgiri Foods Limited'], ['Manthan Foods Limited']);
  assert.equal(order(list, 'girnar foods')[0], 'Girnar Steels Limited');
});

test('rule: when no company fits, only the closest ones are kept', () => {
  const list = make(['Girnar Steels Limited'], ['Aarohan Foods Limited'], ['Devgiri Foods Limited'], ['Manthan Foods Limited']);
  assert.deepEqual(order(list, 'girnar foods'), ['Girnar Steels Limited']);
});

test('rule: a misspelt word is not torn into two shorter ones', () => {
  const list = make(['Flower Limited'], ['Sun Limited'], ['Sunflower Limited'], ['Sun Flower Limited', { old_name: 'Moon Limited' }]);
  assert.deepEqual(order(list, 'sunflowr'), ['Sunflower Limited']);
});

test('rule: the start of one word may be a misspelling of another', () => {
  const result = search(index, 'Jaldhara Indra Private Limited');
  assert.equal(result.mode, 'match');
  assert.equal(result.matches[0].company.name, 'Jaldhara Infra Private Limited');
});

test('rule: a full company number may have two wrong characters, a short piece only one', () => {
  assert.equal(search(index, 'U26441RJ1989PLC100187').matches[0].company.cin, 'U26441RJ1988PLC100137');
  assert.equal(search(index, '26441RJ').matches[0].company.cin, 'U26441RJ1988PLC100137');
  assert.equal(search(index, '26551RJ').matches.some((match) => match.company.cin === 'U26441RJ1988PLC100137'), false);
});

test('rule: a word found in both names is credited to the current one', () => {
  const list = make(['Girnar Foods Limited', { old_name: 'Girnar Steels Limited' }]);
  const [match] = search(list, 'girnar foods steels').matches;
  assert.equal(match.via, 'both');
  assert.deepEqual(match.nameRanges, [[0, 6], [7, 12]]);
  assert.deepEqual(match.formerRanges, [[7, 13]]);
});

test('a company number with three or four wrong characters is still found, and listed as a close match', () => {
  const right = 'U26441RJ1988PLC100137';
  for (const typed of ['U26442RJ1989PLC100187', 'U26442RK1989PLC100187', 'u26442 rk 1989 plc 100187', 'CIN: X26442RK1989PLC10013']) {
    const result = search(index, typed);
    assert.equal(result.mode, 'near-number', typed);
    assert.equal(result.matches[0].company.cin, right, typed);
  }
  // Five wrong is no longer clearly that number.
  assert.equal(search(index, 'U26442RK1989PLD100187').matches.length, 0);
});

test('a piece of a company number is forgiven fewer wrong characters than a whole one', () => {
  const right = 'U26441RJ1988PLC100137';
  assert.equal(search(index, 'u26441rk1989').matches[0].company.cin, right); // 12 typed, 2 wrong
  assert.equal(search(index, 'PLC100187').matches[0].company.cin, right); // 9 typed, 1 wrong
  assert.equal(search(index, '100187').matches[0].company.cin, right); // 6 typed, 1 wrong
  assert.equal(search(index, '108187').mode, 'none'); // 6 typed, 2 wrong: too little left to go on
});
