import test from 'node:test';
import assert from 'node:assert/strict';

import { tokenize, editDistance, findApprox, soundKey } from '../src/text.js';
import { parseCsv } from '../src/csv.js';

const norms = (text) => tokenize(text).map((token) => token.norm);

test('tokenize normalises legal short forms and keeps positions', () => {
  assert.deepEqual(norms('Everline Foods Pvt. Ltd.'), ['everline', 'foods', 'private', 'limited']);
  assert.deepEqual(norms('Girnar Infra (I) Pvt Ltd'), ['girnar', 'infra', 'india', 'private', 'limited']);
  assert.deepEqual(norms('Bluepeak Trading (P) Ltd'), ['bluepeak', 'trading', 'private', 'limited']);
  assert.deepEqual(norms('P I Industries'), ['p', 'i', 'industries'], 'a lone letter is left alone');
  const [first, second] = tokenize('Girnar  (India)');
  assert.deepEqual([first.start, first.end], [0, 6]);
  assert.equal('Girnar  (India)'.slice(second.start, second.end), 'India');
});

test('editDistance counts inserts, deletes, replacements and swaps', () => {
  assert.equal(editDistance('bluepeak', 'bluepeak'), 0);
  assert.equal(editDistance('blupeak', 'bluepeak'), 1);
  assert.equal(editDistance('bluepeakk', 'bluepeak'), 1);
  assert.equal(editDistance('bluepeek', 'bluepeak'), 1);
  assert.equal(editDistance('bleupeak', 'bluepeak'), 1, 'two neighbours swapped is one slip');
  assert.equal(editDistance('', 'abc'), 3);
  assert.equal(editDistance('kitten', 'sitting'), 3);
});

test('editDistance gives up early past the limit', () => {
  assert.equal(editDistance('bluepeak', 'zephyrus', 2), 3);
  assert.equal(editDistance('ab', 'abcdefgh', 1), 2);
});

test('findApprox locates the closest stretch of a longer text', () => {
  assert.deepEqual(findApprox('100137', 'U26441RJ1988PLC100137', 0), { distance: 0, start: 15, end: 21 });
  assert.deepEqual(findApprox('RJ1988', 'U26441RJ1988PLC100137', 1), { distance: 0, start: 6, end: 12 });
  assert.equal(findApprox('100187', 'U26441RJ1988PLC100137', 1).distance, 1);
  assert.equal(findApprox('999999', 'U26441RJ1988PLC100137', 1), null);
});

test('soundKey treats common transliteration variants as one word', () => {
  assert.equal(soundKey('Yashodeep'), soundKey('Yashodip'));
  assert.equal(soundKey('Kaveriya'), soundKey('Kaveria'));
  assert.equal(soundKey('Bluepeak'), soundKey('Bluepeek'));
  assert.equal(soundKey('Westbrooke'), soundKey('Vestbruke'));
  assert.equal(soundKey('Jaldhara'), soundKey('Jaldara'), 'dh and d');
  assert.equal(soundKey('Zephyrus'), soundKey('Sefirus'), 'z and s, ph and f');
  assert.equal(soundKey('Quillon'), soundKey('Kuilon'), 'q and k, ll and l');
  assert.notEqual(soundKey('Chandika'), soundKey('Kandika'));
});

test('parseCsv handles quotes, commas in fields, blank lines and Windows line endings', () => {
  const rows = parseCsv('\uFEFFname,note\r\n"Acme, Inc.","said ""hi"""\r\n\r\nPlain,\r\n');
  assert.deepEqual(rows, [
    { name: 'Acme, Inc.', note: 'said "hi"' },
    { name: 'Plain', note: '' },
  ]);
  assert.deepEqual(parseCsv(''), []);
});
