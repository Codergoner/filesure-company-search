// The page. It keeps a little state (what is typed, which filters are on),
// asks the search engine for matches on every change, and draws them.
//
//   typing ───────────────▶ update() ─▶ search() ─▶ render…()
//   a click (filter, link) ▶ jump()  ──┘      └────▶ address bar (so a search can be
//                                                     shared, and Back undoes a click)

import { parseCsv } from './csv.js';
import { buildIndex, search, groupByName, hasTrait, MAX_QUERY_LENGTH, CIN_SHAPE } from './search.js';
import { formatDate, formatCapital, formatRupees, shorten, listWithOr, listWithAnd, explainCin, STATUS_MEANINGS } from './format.js';

const DATA_URL = 'data/companies.csv';
const PAGE_SIZE = 30; // names shown before "Show more"
const SAMPLE_NUMBER = 'U26441RJ1988PLC100137';

const byId = (id) => document.getElementById(id);
const dom = {
  query: byId('query'),
  clear: byId('clear'),
  hint: byId('query-hint'),
  examples: byId('examples'),
  state: byId('state'),
  statuses: byId('statuses'),
  clearFilters: byId('clear-filters'),
  summary: byId('summary'),
  notes: byId('notes'),
  similar: byId('similar'),
  about: byId('about'),
  aboutNumber: byId('about-number'),
  aboutStatus: byId('about-status'),
  statusHelp: byId('status-help'),
  statusHelpButton: byId('status-help-button'),
  announce: byId('announce'),
  columns: byId('columns'),
  list: byId('list'),
  empty: byId('empty'),
  more: byId('more'),
  moreButton: byId('more-button'),
  moreCount: byId('more-count'),
};

/** What the person has asked for. Everything on the page is drawn from this. */
const view = { query: '', state: '', statuses: new Set(), shown: PAGE_SIZE };
let index = null;

/* ---------------------------------------------------------------- helpers */

/** Build an element. Text always goes in as text, never as HTML. */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child != null && child !== false));
  return node;
}

const actionButton = (label, onclick, className = 'text-button') => el('button', { type: 'button', class: className, onclick }, label);

/** Text with the matched stretches wrapped in <mark>. */
function highlight(text, ranges) {
  if (!ranges?.length) return [text];
  const parts = [];
  let at = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (end <= at) continue;
    const from = Math.max(start, at);
    if (from > at) parts.push(text.slice(at, from));
    parts.push(el('mark', {}, text.slice(from, end)));
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

const statusClass = (status) => `status-${status.toLowerCase().replace(/[^a-z]+/g, '-')}`;
const quote = (text) => `“${shorten(text)}”`;
const countOf = (n) => (n === 1 ? '1 company' : `${n.toLocaleString('en-IN')} companies`);
const noFilters = () => ({ state: '', statuses: new Set() });

function filterPhrase() {
  const parts = [];
  if (view.state) parts.push(`in ${view.state}`);
  if (view.statuses.size) parts.push(`with status ${listWithOr([...view.statuses])}`);
  return parts.join(' ');
}

/* ------------------------------------------------------- state and address */

function readAddress() {
  const params = new URLSearchParams(location.search);
  view.query = (params.get('q') ?? '').slice(0, MAX_QUERY_LENGTH);
  const state = params.get('state') ?? '';
  view.state = index.states.includes(state) ? state : '';
  view.statuses = new Set((params.get('status') ?? '').split(',').filter((status) => index.statuses.includes(status)));
  view.shown = PAGE_SIZE;
}

function writeAddress(remember) {
  const params = new URLSearchParams();
  if (view.query.trim()) params.set('q', view.query.trim());
  if (view.state) params.set('state', view.state);
  if (view.statuses.size) params.set('status', [...view.statuses].join(','));
  const text = params.toString();
  const address = text ? `?${text}` : location.pathname;
  const unchanged = address === location.search || (!text && !location.search);
  if (remember && !unchanged) history.pushState(null, '', address);
  else history.replaceState(null, '', address);
}

/** Change what is asked for, then redraw. The one way the page changes. */
function update(changes, { remember = false } = {}) {
  Object.assign(view, changes);
  if (!('shown' in changes)) view.shown = PAGE_SIZE;
  if (dom.query.value !== view.query) dom.query.value = view.query;
  writeAddress(remember);
  render();
}

/**
 * The same, for a click that takes the person somewhere new (a filter, an
 * example, a suggestion): it is remembered, so the Back button undoes it.
 * Typing is not remembered letter by letter.
 */
const jump = (changes) => update(changes, { remember: true });

/* ----------------------------------------------------------------- render */

function render() {
  const result = search(index, view.query, { state: view.state, statuses: [...view.statuses] });
  const groups = groupByName(result.matches, index);
  document.title = result.query ? `${shorten(result.query, 40)} - Company search` : 'Company search';
  renderField(result);
  renderFilters(result);
  renderSummary(result);
  renderNotes(result);
  renderList(result, groups);
  renderAbout(result);
}

function renderField(result) {
  dom.clear.hidden = view.query === '';
  dom.examples.hidden = view.query.trim() !== '';
  let hint = '';
  if (view.query.length >= MAX_QUERY_LENGTH) {
    hint = `A search can be up to ${MAX_QUERY_LENGTH} characters. Anything longer is left out.`;
  } else if (result.tooShort) {
    hint = 'Keep typing. A company number needs at least 3 characters to search on.';
  } else if (view.query.trim() && result.mode === 'browse') {
    hint = 'Type letters or digits to search. Punctuation on its own finds nothing.';
  }
  dom.hint.textContent = hint;
  dom.hint.hidden = !hint;
}

function buildFilters() {
  for (const state of index.states) dom.state.append(el('option', { value: state }, state));
  dom.state.disabled = false;

  for (const status of index.statuses) {
    const input = el('input', { type: 'checkbox', value: status, class: 'visually-hidden' });
    input.addEventListener('change', () => {
      const statuses = new Set(view.statuses);
      if (input.checked) statuses.add(status);
      else statuses.delete(status);
      jump({ statuses });
    });
    dom.statuses.append(
      el(
        'label',
        { class: 'chip' },
        input,
        el(
          'span',
          { class: 'chip-face' },
          el('span', { class: `dot ${statusClass(status)}`, 'aria-hidden': 'true' }),
          status,
          el('span', { class: 'chip-count' }),
        ),
      ),
    );
  }
}

const statusDot = (status) => el('span', { class: `dot ${statusClass(status)}`, 'aria-hidden': 'true' });

/** The "?" next to Status: each status in plain words. */
function buildStatusHelp() {
  const known = index.statuses.filter((status) => STATUS_MEANINGS[status]);
  dom.statusHelp.replaceChildren(
    ...known.map((status) => el('div', {}, el('dt', {}, statusDot(status), status), el('dd', {}, STATUS_MEANINGS[status]))),
  );
}

/** With one company left there is room to explain its number and its status. */
function renderAbout(result) {
  const only = result.matches.length === 1 && !noRealMatch(result) ? result.matches[0].company : null;
  const parts = only ? explainCin(only.cin, index.stateCodes) : [];
  dom.about.hidden = !parts.length;
  if (!parts.length) return;
  dom.aboutNumber.replaceChildren(...parts.map(({ part, meaning }) => el('div', {}, el('dt', {}, part), el('dd', {}, meaning))));
  const meaning = STATUS_MEANINGS[only.status];
  dom.aboutStatus.hidden = !meaning;
  dom.aboutStatus.replaceChildren(...(meaning ? [el('strong', {}, `${only.status}: `), meaning] : []));
}

function renderFilters(result) {
  const stateCount = new Map(result.facets.states.map((facet) => [facet.value, facet.count]));
  for (const option of dom.state.options) {
    if (option.value) option.textContent = `${option.value} (${stateCount.get(option.value) ?? 0})`;
  }
  dom.state.value = view.state;
  dom.state.classList.toggle('is-set', view.state !== '');

  const statusCount = new Map(result.facets.statuses.map((facet) => [facet.value, facet.count]));
  for (const chip of dom.statuses.children) {
    const input = chip.querySelector('input');
    const count = statusCount.get(input.value) ?? 0;
    input.checked = view.statuses.has(input.value);
    chip.querySelector('.chip-count').textContent = count.toLocaleString('en-IN');
    chip.classList.toggle('is-empty', count === 0 && !input.checked);
  }
  dom.clearFilters.hidden = !view.state && !view.statuses.size;
}

function renderSummary(result) {
  const found = result.matches.length;
  const where = filterPhrase();
  const typed = quote(result.query);
  let text;
  if (result.mode === 'browse') {
    text = found ? (where ? `${countOf(found)} ${where}` : `All ${countOf(found)}, A to Z`) : `No companies ${where}`;
  } else if (noRealMatch(result)) {
    text = `No company matches ${typed}`;
  } else if (found) {
    text =
      result.mode === 'near-number'
        ? `${countOf(found)} with a number close to ${typed}`
        : `${countOf(found)} ${found === 1 ? 'matches' : 'match'} ${quote(result.nameText || result.query)}`;
    if (where) text += ` ${where}`;
  } else {
    text = `${typed} ${result.total === 1 ? 'matches 1 company, but not' : `matches ${countOf(result.total)}, but none`} ${where}`;
  }
  dom.summary.textContent = text;
}

/** True when no company fits the search. There may still be similar ones to show. */
const noRealMatch = (result) => result.mode === 'none' || result.mode === 'partial';

/** One sentence per thing the search did that the person did not literally ask for. */
function renderNotes(result) {
  const notes = [];
  const found = result.matches.length > 0;

  if (found && result.respellings.length) {
    const parts = result.respellings.map((item, i) => [
      i === 0 ? '' : i === result.respellings.length - 1 ? ' and ' : ', ',
      `“${shorten(item.typed, 30)}” as `,
      el('strong', {}, item.readAs),
    ]);
    notes.push(el('p', { class: 'note' }, 'Read ', parts, '.'));
  }
  if (found && result.mode === 'across') {
    notes.push(
      el('p', { class: 'note' }, 'No single name has all these words. These companies have them between their current and former names.'),
    );
  }
  if (found && result.mode === 'near-number') {
    notes.push(el('p', { class: 'note' }, 'No company has exactly this number. The closest ones are below, with the matching part marked.'));
  }
  if (found) notes.push(typedFilterNote(result));

  dom.notes.replaceChildren(...notes.filter(Boolean));
}

/** A state or status was typed with the name: say what that did, and offer it as a filter. */
function typedFilterNote(result) {
  const typed = result.typedFilters.filter((filter) => (filter.kind === 'state' ? !view.state : !view.statuses.size));
  if (!typed.length) return null; // nothing typed, or the filter itself is already on
  const which = typed.map(({ kind, value }) => (kind === 'state' ? `in ${value}` : `with status ${value}`)).join(' ');
  const n = result.matches.filter((match) => typed.every((filter) => hasTrait(match.company, filter))).length;
  const total = result.matches.length;
  if (!n) return el('p', { class: 'note' }, total === 1 ? `It is not ${which}.` : `None of them is ${which}.`);
  if (n === total) return el('p', { class: 'note' }, `${n === 1 ? 'It is' : 'All of them are'} ${which}.`);

  const showOnly = () => {
    const changes = { query: result.nameText };
    for (const { kind, value } of typed) {
      if (kind === 'state') changes.state = value;
      else changes.statuses = new Set([value]);
    }
    jump(changes);
  };
  const [subject, button] = n === 1 ? [`The one ${which} is`, 'Show only that one'] : [`The ${n} ${which} are`, 'Show only those'];
  return el('p', { class: 'note' }, `${subject} listed first. `, actionButton(button, showOnly));
}

function renderList(result, groups) {
  const visible = groups.slice(0, view.shown);
  dom.columns.hidden = !visible.length;
  dom.list.hidden = !visible.length;
  dom.list.replaceChildren(...visible.map(renderGroup));

  const shownCompanies = visible.reduce((sum, group) => sum + group.items.length, 0);
  dom.more.hidden = groups.length <= visible.length;
  dom.moreCount.textContent = `Showing ${shownCompanies} of ${countOf(result.matches.length)}`;

  // Either there is nothing to show, or what is shown is only similar: say what to do.
  const similar = result.mode === 'partial' && visible.length > 0;
  dom.empty.hidden = visible.length > 0 && !similar;
  if (!dom.empty.hidden) {
    const hidden = result.total > 0 && !visible.length && !noRealMatch(result);
    dom.empty.replaceChildren(...(hidden ? hiddenByFilters(result) : nothingFound(result, similar)));
  }
  dom.similar.hidden = !similar;
  if (similar) {
    const n = result.matches.length;
    dom.similar.textContent = `${n === 1 ? '1 similar company matches' : `${n} similar companies match`} only ${listWithAnd(result.matchedWords.map((word) => `“${shorten(word, 30)}”`))}`;
  }
}

const TWIN_FACTS = ['state', 'incorporated', 'status', 'capital'];

/** In plain words: what is different between companies that share a name. */
function tellApart(items) {
  const values = (key) => new Set(items.map((item) => item.company[key]));
  const both = items.length === 2;
  if (values('state').size === items.length) return both ? 'They are in different states.' : 'Each is in a different state.';
  if (values('incorporated').size < items.length) return 'Only the company number tells them all apart.';
  if (values('state').size === 1) {
    return `${both ? 'Both' : 'All'} are in ${items[0].company.state || 'the same state'}: go by the incorporation date.`;
  }
  return 'Some are in the same state: for those, go by the incorporation date.';
}

/** One registered name, and under it every company that uses it. */
function renderGroup(group) {
  const hidden = group.sharedBy - group.items.length;
  let note = null;
  if (group.sharedBy > 1 && hidden === 0) {
    note = el('p', { class: 'group-note' }, el('strong', {}, `${group.sharedBy} companies share this name.`), ' ', tellApart(group.items));
  } else if (group.sharedBy > 1) {
    const showAll = () => {
      jump({ query: group.name, ...noFilters() });
      window.scrollTo({ top: 0 });
    };
    note = el(
      'p',
      { class: 'group-note' },
      el('strong', {}, `${group.items.length} of the ${group.sharedBy} companies with this name.`),
      ' ',
      actionButton(`Show all ${group.sharedBy}`, showAll),
    );
  }
  // A fact that is the same for every company in the group cannot tell them apart,
  // so it is toned down and the eye goes to what differs.
  const same = new Set(
    group.items.length > 1 ? TWIN_FACTS.filter((key) => new Set(group.items.map((item) => item.company[key])).size === 1) : [],
  );
  return el(
    'li',
    { class: group.sharedBy > 1 ? 'group is-shared' : 'group' },
    el('h2', { class: 'group-name' }, highlight(group.name, group.nameRanges)),
    note,
    el('ul', { class: 'records' }, group.items.map((match) => renderRecord(match, same))),
  );
}

const fact = (className, label, value, title) =>
  el('span', { class: `fact ${className}`, title }, el('span', { class: 'fact-label' }, label, ' '), value);

/**
 * A company number in its six parts (listing, industry, state, year, type,
 * registration number). On a wide screen a hair of space between the parts makes
 * 21 characters readable; the text itself stays unbroken for copying.
 */
function renderCin(cin, range) {
  if (!CIN_SHAPE.test(cin)) return highlight(cin, range ? [range] : []);
  const cuts = [0, 6, 8, 12, 15, 21];
  return cuts.slice(0, -1).map((start, i) => {
    const end = cuts[i + 1];
    const marked = range && range[0] < end && range[1] > start;
    const ranges = marked ? [[Math.max(range[0], start) - start, Math.min(range[1], end) - start]] : [];
    return el('span', { class: 'cin-part' }, highlight(cin.slice(start, end), ranges));
  });
}

function renderRecord(match, same = new Set()) {
  const company = match.company;
  const tone = (key) => (same.has(key) ? ' is-same' : '');
  return el(
    'li',
    { class: 'record' },
    fact(`fact-state${tone('state')}`, 'State', company.state || 'Not recorded'),
    fact(`fact-date${tone('incorporated')}`, 'Incorporated', formatDate(company.incorporated)),
    fact(
      `fact-status${tone('status')}`,
      'Status',
      el('span', { class: 'status' }, el('span', { class: `dot ${statusClass(company.status)}`, 'aria-hidden': 'true' }), company.status || 'Not recorded'),
    ),
    fact(`fact-capital${tone('capital')}`, 'Paid-up capital', formatCapital(company.capital), `Paid-up capital ${formatRupees(company.capital)}`),
    el(
      'span',
      { class: 'fact fact-cin' },
      el('span', { class: 'fact-label' }, 'CIN '),
      el('code', { class: 'cin' }, renderCin(company.cin, match.cinRange)),
      el('button', { type: 'button', class: 'copy', 'data-cin': company.cin, 'aria-label': `Copy company number ${company.cin}` }, 'Copy'),
    ),
    company.formerName &&
      el(
        'span',
        { class: 'fact fact-former' },
        el('span', { class: 'former-label' }, 'Formerly '),
        el('span', { class: 'former-name' }, highlight(company.formerName, match.formerRanges)),
      ),
  );
}

/** The search matched companies, but the filters hide all of them. */
function hiddenByFilters(result) {
  const actions = [];
  if (view.state && result.withoutState) {
    actions.push(actionButton(`Search all states (${result.withoutState})`, () => jump({ state: '' }), 'button'));
  }
  if (view.statuses.size && result.withoutStatus) {
    actions.push(actionButton(`Search any status (${result.withoutStatus})`, () => jump({ statuses: new Set() }), 'button'));
  }
  if (view.state && view.statuses.size) {
    actions.push(actionButton(`Clear both filters (${result.total})`, () => jump(noFilters()), 'button'));
  }
  return [
    el('p', {}, 'The filters are hiding every match. Loosen one to see them.'),
    el('div', { class: 'actions' }, actions),
  ];
}

/** No company fits: say what to try next. Shorter when similar companies follow. */
function nothingFound(result, similar) {
  const sample = () => actionButton(SAMPLE_NUMBER, () => jump({ query: SAMPLE_NUMBER }), 'text-button is-code');
  const didYouMean =
    result.suggestions.length > 0 &&
    result.suggestions.map((query, i) => [i ? ', ' : 'Did you mean ', actionButton(query, () => jump({ query }))]);

  if (similar) {
    return [
      didYouMean && el('p', { class: 'did-you-mean' }, didYouMean, '?'),
      el('p', {}, 'Check the spelling, try a name the company had before, or search by its company number (CIN).'),
    ].filter(Boolean);
  }

  const hiddenSimilar = result.total; // similar companies that the filters leave out
  const filtered = view.state !== '' || view.statuses.size > 0;
  return [
    el('p', {}, `This list has ${countOf(index.size)}. None has a name, former name or number like that.`),
    el(
      'ul',
      { class: 'steps' },
      didYouMean && el('li', {}, didYouMean, '?'),
      el('li', {}, 'Check the spelling, or type only the most unusual word of the name.'),
      el('li', {}, 'If the company was renamed, try the name it had before.'),
      el('li', {}, 'Search by company number (CIN), for example ', sample(), '.'),
    ),
    el(
      'div',
      { class: 'actions' },
      hiddenSimilar > 0 && actionButton(`Clear filters to see ${hiddenSimilar} similar`, () => jump(noFilters()), 'button'),
      actionButton(`Browse all ${countOf(index.size)}`, () => {
        jump({ query: '', ...noFilters() });
        dom.query.focus();
      }, 'button'),
      filtered && !hiddenSimilar && el('span', { class: 'aside' }, 'Clearing the filters will not help here: nothing matches in any state or status.'),
    ),
  ];
}

/* ----------------------------------------------------------------- events */

function wireEvents() {
  dom.query.addEventListener('input', () => update({ query: dom.query.value }));
  dom.query.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && dom.query.value) {
      event.preventDefault();
      update({ query: '' });
    } else if (event.key === 'Enter') {
      dom.query.blur(); // hides the phone keyboard so the results are visible
    }
  });
  dom.clear.addEventListener('click', () => {
    update({ query: '' });
    dom.query.focus();
  });
  dom.state.addEventListener('change', () => jump({ state: dom.state.value }));
  dom.clearFilters.addEventListener('click', () => jump(noFilters()));
  dom.statusHelpButton.addEventListener('click', () => {
    dom.statusHelp.hidden = !dom.statusHelp.hidden;
    dom.statusHelpButton.setAttribute('aria-expanded', String(!dom.statusHelp.hidden));
  });
  // The example searches under the box are plain buttons in the HTML.
  dom.examples.addEventListener('click', (event) => {
    const example = event.target.closest('[data-query]');
    if (example) jump({ query: example.dataset.query });
  });
  dom.moreButton.addEventListener('click', () => update({ shown: view.shown + PAGE_SIZE }));

  // "/" jumps to the search box, as on most search pages.
  document.addEventListener('keydown', (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      dom.query.focus();
      dom.query.select();
    }
  });

  // One listener for every Copy button in the list.
  dom.list.addEventListener('click', async (event) => {
    const button = event.target.closest('.copy');
    if (!button) return;
    try {
      await navigator.clipboard.writeText(button.dataset.cin);
      button.textContent = 'Copied';
    } catch {
      // No clipboard access (old browser, or blocked): select the number and try the
      // older way of copying. If that fails too, it is at least selected for Ctrl+C.
      const range = document.createRange();
      range.selectNodeContents(button.previousElementSibling);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      button.textContent = copied ? 'Copied' : 'Selected';
    }
    button.classList.add('is-done');
    dom.announce.textContent = button.textContent === 'Copied' ? `Copied ${button.dataset.cin}` : 'Company number selected';
    setTimeout(() => {
      button.textContent = 'Copy';
      button.classList.remove('is-done');
      dom.announce.textContent = '';
    }, 1600);
  });

  window.addEventListener('popstate', () => {
    readAddress();
    dom.query.value = view.query;
    render();
  });

  // A shorter prompt on a phone, where the long one would be cut off.
  const narrow = window.matchMedia('(max-width: 30rem)');
  const setPrompt = () => {
    dom.query.placeholder = narrow.matches ? 'Name, former name or CIN' : 'Company name, former name or CIN';
  };
  narrow.addEventListener('change', setPrompt);
  setPrompt();

  // The column headings stick just below the search box, however tall it is.
  const searchbar = dom.query.closest('.searchbar');
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--bar-height', `${searchbar.offsetHeight}px`);
  }).observe(searchbar);

  // A hairline under the search box once it is stuck to the top of the screen.
  new IntersectionObserver(([entry]) => searchbar.classList.toggle('is-stuck', !entry.isIntersecting)).observe(
    document.querySelector('.masthead'),
  );
}

/* ------------------------------------------------------------------ start */

async function start() {
  dom.summary.textContent = 'Loading the company list…';
  dom.empty.hidden = true;
  try {
    const response = await fetch(DATA_URL);
    if (!response.ok) throw new Error(`The list came back with status ${response.status}`);
    index = buildIndex(parseCsv(await response.text()));
    if (!index.size) throw new Error('The list is empty');
  } catch (error) {
    console.error(error);
    dom.summary.textContent = 'The company list did not load';
    dom.list.replaceChildren();
    dom.empty.hidden = false;
    dom.empty.replaceChildren(
      el('p', {}, 'Check your connection, then load the list again. Nothing you typed is lost.'),
      el('div', { class: 'actions' }, actionButton('Load the list again', start, 'button')),
    );
    return;
  }

  if (!dom.statuses.children.length) {
    buildFilters();
    buildStatusHelp();
    wireEvents();
  }
  const typedWhileLoading = dom.query.value;
  readAddress();
  if (typedWhileLoading) view.query = typedWhileLoading.slice(0, MAX_QUERY_LENGTH);
  dom.query.value = view.query;
  render();

  // Ready to type on a laptop. On a phone this would pop the keyboard over the page.
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) dom.query.focus({ preventScroll: true });
}

await start(); // boot.js catches it if this fails
