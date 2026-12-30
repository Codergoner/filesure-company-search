// The page. It keeps a little state (what is typed, which filters are on),
// asks the search engine for matches on every change, and draws them.
//
//   typing ───────────────▶ update() ─▶ search() ─▶ render…()
//   a click (filter, link) ▶ jump()  ──┘      └────▶ address bar (so a search can be
//                                                     shared, and Back undoes a click)

import { glyph, industryIcon } from './icons.js';
import { parseCsv } from './csv.js';
import { buildIndex, search, groupByName, hasTrait, MAX_QUERY_LENGTH, CIN_SHAPE } from './search.js';
import { formatDate, formatCapital, formatRupees, shorten, listWithAnd, explainCin, STATUS_MEANINGS } from './format.js';

const DATA_URL = 'data/companies.csv';
const PAGE_SIZE = 10;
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
  table: byId('table'),
  list: byId('list'),
  empty: byId('empty'),
};

/** What the person has asked for. Everything on the page is drawn from this. */
const view = { sort: 'default', query: '', state: '', statuses: new Set(), page: 1, savedOnly: false };
let index = null;
let rawRows = [];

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

/* ------------------------------------------------------- state and address */

function readAddress() {
  const params = new URLSearchParams(location.search);
  const sort = params.get('sort');
  view.sort = ['newest', 'oldest', 'name', 'capital'].includes(sort) ? sort : 'default';
  view.query = (params.get('q') ?? '').slice(0, MAX_QUERY_LENGTH);
  const state = params.get('state') ?? '';
  view.state = index.states.includes(state) ? state : '';
  view.statuses = new Set((params.get('status') ?? '').split(',').filter((status) => index.statuses.includes(status)));
  view.page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
  view.savedOnly = params.get('saved') === '1';
}

function writeAddress(remember) {
  const params = new URLSearchParams();
  if (view.query.trim()) params.set('q', view.query.trim());
  if (view.state) params.set('state', view.state);
  if (view.statuses.size) params.set('status', [...view.statuses].join(','));
  if (view.sort !== 'default') params.set('sort', view.sort);
  if (view.page > 1) params.set('page', view.page);
  if (view.savedOnly) params.set('saved', '1');
  const text = params.toString();
  const address = text ? `?${text}` : location.pathname;
  const unchanged = address === location.search || (!text && !location.search);
  if (remember && !unchanged) history.pushState(null, '', address);
  else history.replaceState(null, '', address);
}

/** Change what is asked for, then redraw. The one way the page changes. */
function update(changes, { remember = false } = {}) {
  if ('query' in changes && !('sort' in changes)) view.sort = 'default';
  Object.assign(view, changes);
  if (!('page' in changes)) view.page = 1;
  if (dom.query.value !== view.query) dom.query.value = view.query;
  render();
  writeAddress(remember);
}

/**
 * The same, for a click that takes the person somewhere new (a filter, an
 * example, a suggestion): it is remembered, so the Back button undoes it.
 * Typing is not remembered letter by letter.
 */
const jump = (changes) => update(changes, { remember: true });

/* ----------------------------------------------------------------- render */

function render() {
  const scope = view.savedOnly ? buildIndex(rawRows.filter(row => saved.has(row.company_number))) : index;
  const result = search(scope, view.query, {state: view.state, statuses: [...view.statuses]});
  const sort = byId('sort');
  sort.options[0].disabled = !result.query;
  sort.options[0].hidden = !result.query;
  sort.value = view.sort === 'default' ? (result.query ? 'relevance' : 'newest') : view.sort;
  byId('saved').setAttribute('aria-pressed', String(view.savedOnly));
  document.title = result.query ? shorten(result.query, 40) + ' | FileSure' : 'Company search | FileSure demo';
  renderField(result);
  renderFilters(result);
  renderSummary(result);
  renderNotes(result);
  renderList(result);
  sizeFilters();
  renderAbout(result);
}

function renderField(result) {
  dom.clear.hidden = view.query === '';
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
    const input = el('input', { type: 'checkbox', value: status, class: 'status-check' });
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
  byId('status-label').textContent = view.statuses.size === 0 ? 'All statuses' :
    view.statuses.size === 1 ? [...view.statuses][0] : view.statuses.size + ' statuses';
  byId('status-toggle').classList.toggle('active', !!view.statuses.size);
  byId('reset-status').disabled = !view.statuses.size;
  dom.state.parentElement.classList.toggle('active', !!view.state);
  dom.clearFilters.hidden = !view.state && !view.statuses.size;
}

function renderSummary(result) {
  const count = noRealMatch(result) ? 0 : result.matches.length;
  dom.summary.textContent = count + (view.savedOnly ? ' saved ' : ' ') + (count === 1 ? 'company' : 'companies');
}

/** True when no company fits the search. There may still be similar ones to show. */
const noRealMatch = (result) => result.mode === 'none' || result.mode === 'partial';

/** One sentence per thing the search did that the person did not literally ask for. */
function renderNotes(result) {
  const notes = [];
  if (view.savedOnly) notes.push(el('p', {class:'note'}, 'Saved in this browser. ',
    actionButton('Show all companies', () => jump({savedOnly:false}))));
  if (result.query && !noRealMatch(result)) {
    const first = groupByName(result.matches, index)[0];
    if (first?.sharedBy > 1) notes.push(comparison(first));
  }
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
  if (found && byId('sort').value === 'relevance') notes.push(typedFilterNote(result));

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

function renderList(result) {
  const rows = orderResults(result.matches);
  view.page = Math.max(1, Math.min(view.page, Math.ceil(rows.length / PAGE_SIZE)));
  const start = (view.page - 1) * PAGE_SIZE;
  const visible = rows.slice(start, start + PAGE_SIZE);
  dom.table.hidden = !visible.length;
  dom.list.replaceChildren(...visible.map(renderRecord));
  setPageButtons(rows.length);

  // Either there is nothing to show, or what is shown is only similar: say what to do.
  const similar = result.mode === 'partial' && visible.length > 0;
  dom.empty.hidden = visible.length > 0 && !similar;
  if (!dom.empty.hidden) {
    const hidden = result.total > 0 && !visible.length && !noRealMatch(result);
    const title = hidden ? 'No companies match these filters' :
      view.savedOnly && !saved.size ? 'No saved companies yet' : 'No company matches ' + quote(result.query);
    const help = view.savedOnly && !hidden
      ? [el('p', {}, saved.size ? 'Try a shorter name or search all companies.' : 'Use the bookmark next to a company to save it here.'),
         actionButton('Browse all companies', () => trySearch(''), 'primary')]
      : hidden ? hiddenByFilters(result) : nothingFound(result, similar);
    dom.empty.replaceChildren(glyph(view.savedOnly ? 'bookmark' : 'search'), el('h2', {}, title), ...help);
  }
  dom.similar.hidden = !similar;
  if (similar) {
    const n = result.matches.length;
    dom.similar.textContent = `${n === 1 ? '1 similar company matches' : `${n} similar companies match`} only ${listWithAnd(result.matchedWords.map((word) => `“${shorten(word, 30)}”`))}`;
  }
}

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

function comparison(group) {
  const { items, sharedBy, name } = group;
  if (items.length === sharedBy) {
    return el('p', {class:'comparison'}, el('strong', {}, sharedBy + ' companies share the name ' + name + '. '), tellApart(items));
  }
  return el('p', {class:'comparison'}, 'Showing ' + items.length + ' of ' + sharedBy + ' companies named ' + name + '. ',
    actionButton('Show all ' + sharedBy, () => trySearch(name)));
}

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

function renderRecord(match) {
  const c = match.company;
  const name = actionButton(highlight(c.name, match.nameRanges), () => showCompany(c), 'name');
  name.setAttribute('aria-haspopup', 'dialog');
  const former = c.formerName && (match.via === 'former' || match.via === 'both')
    ? el('div', {class:'former'}, 'Formerly ', highlight(c.formerName, match.formerRanges)) : null;
  const info = el('div', {class:'info'}, name, numberLine(c, match.cinRange), former);
  const date = formatDate(c.incorporated);
  const row = el('tr', {class:'record'},
    el('td', {}, el('div', {class:'company'}, industryIcon(c.name), info)),
    el('td', {class:'fact-state'}, c.state),
    el('td', {}, statusBadge(c)),
    el('td', {class:'fact-date'}, el('span', {}, date.slice(0,-4)), date.slice(-4)),
    el('td', {title:formatCapital(c.capital)}, formatRupees(c.capital)),
    el('td', {}, bookmark(c)));
  row.addEventListener('click', event => {
    if (!event.composedPath().some(node => node.tagName === 'BUTTON') && !window.getSelection().toString()) showCompany(c);
  });
  return row;
}

function setPageButtons(count){
  const page = view.page, pageSize = PAGE_SIZE;
  const pages = Math.ceil(count/pageSize);
  if (pages < 2) { byId('pagination').innerHTML = ''; return; }
  const pagesShown = new Set([1, page, pages]);
  if (page === 1 && pages>2) pagesShown.add(2);
  if (page === pages && pages>2) pagesShown.add(page-1);
  if (matchMedia('(min-width: 600px)').matches) {
    for (let i=Math.max(1,page-2);i<=Math.min(pages,page+2);i++) pagesShown.add(i);
  }
  let buttons = `<button data-page="${page-1}" ${page===1?'disabled':''}>Previous</button>`;
  let last=0;
  for (const n of [...pagesShown].sort((a,b)=>a-b)){
    if (n-last>1) buttons += '<span>…</span>';
    buttons += `<button data-page="${n}" aria-label="Page ${n}" ${page===n?'aria-current="page"':''}>${n}</button>`;
    last=n;
  }
  buttons += `<button data-page="${page+1}" ${page===pages?'disabled':''}>Next</button>`;
  byId('pagination').innerHTML = `<span>Showing ${(page-1)*pageSize+1}–${Math.min(page*pageSize,count)} of ${count}</span><div class="pagelist" role="navigation" aria-label="Results pages">${buttons}</div>`;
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

  // Several digits and no match: most likely a company number with too many characters wrong.
  const numberLike = (result.query.match(/\d/g) ?? []).length >= 4;
  const hiddenSimilar = result.total; // similar companies that the filters leave out
  const filtered = view.state !== '' || view.statuses.size > 0;
  return [
    el('p', {}, `This list has ${countOf(index.size)}. None has a name, former name or number like that.`),
    el(
      'ul',
      { class: 'steps' },
      didYouMean && el('li', {}, didYouMean, '?'),
      numberLike && el('li', {}, 'If this is a company number, check each character, or type only the six digits at the end.'),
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

/** Apply the selected sort to individual records. The engine's rank breaks ties. */
function orderResults(matches) {
  const compare = {
    name: (a, b) => a.name.localeCompare(b.name, 'en-IN'),
    newest: (a, b) => b.incorporated.localeCompare(a.incorporated),
    oldest: (a, b) => a.incorporated.localeCompare(b.incorporated),
    capital: (a, b) => b.capital - a.capital,
  }[byId('sort').value];
  return compare ? [...matches].sort((a, b) => compare(a.company, b.company)) : matches;
}

const savedKey = 'filesure-demo-saved-v1';
const modal = byId('dialog');
const saved = new Set();
let notice;
function notify(text) {
  const toast = byId('toast');
  (modal.open ? modal : document.body).append(toast);
  toast.hidden = false;
  toast.textContent = text;
  clearTimeout(notice);
  notice = setTimeout(() => { toast.hidden = true; }, 2000);
}

function restoreSaved() {
  try {
    const previous = new Set(JSON.parse(localStorage.getItem(savedKey) || '[]'));
    for (const c of index.companies) if (previous.has(c.cin)) saved.add(c.cin);
  } catch { /* Storage may be disabled. Bookmarks still work for this visit. */ }
  displayCount();
}

function displayCount() {
  byId('saved-count').textContent = saved.size;
  byId('saved-count').hidden = !saved.size;
  byId('saved').setAttribute('aria-label', 'Saved companies, ' + saved.size);
}

function updateSave(button, company) {
  const active = saved.has(company.cin);
  const text = active ? 'Remove from saved' : 'Save company';
  button.title = text;
  button.setAttribute('aria-pressed', String(active));
  button.setAttribute('aria-label', [text, company.name, company.cin].join(', '));
  button.replaceChildren(glyph('bookmark'));
  if (button.classList.contains('secondary')) button.append(text);
}

function bookmark(company, expanded = false) {
  const button = actionButton('', () => {
    if (saved.has(company.cin)) saved.delete(company.cin);
    else saved.add(company.cin);
    try {
      localStorage.setItem(savedKey, JSON.stringify([...saved]));
      notify(saved.has(company.cin) ? 'Company saved' : 'Removed from saved');
    } catch { notify('Changes apply to this tab only'); }
    displayCount();
    document.querySelectorAll('[data-save]').forEach(other => {
      if (other.dataset.save === company.cin) updateSave(other, company);
    });
    if (view.savedOnly) {
      render();
      writeAddress(false);
      if (!modal.open) byId('saved').focus({preventScroll:true});
    }
  }, expanded ? 'secondary' : 'save');
  button.dataset.save = company.cin;
  updateSave(button, company);
  return button;
}

function openPanel(title, ...contents) {
  byId('contents').replaceChildren(el('h2', {id: 'dialog-title'}, title), ...contents);
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  byId('close').focus({ preventScroll: true });
}

function trySearch(query) {
  modal.close();
  jump({query, ...noFilters(), sort: 'default', savedOnly:false});
  window.scrollTo({top: 0});
}

function showTips() {
  const examples = [
    ['Misspellings and missing spaces', 'Try two missing letters, or join the words.', 'blupeak tradng'],
    ['Former company names', 'Look for “Formerly” under the current name.', 'Everline Foods'],
    ['State and status', 'Add a state to rank those companies first.', 'Manthan Logistics MH'],
    ['Company numbers', 'Paste a CIN to see what each part means.', SAMPLE_NUMBER],
  ];
  openPanel('Search tips', el('p', {}, 'Press / to search and Esc to clear the box.'),
    ...examples.map(([heading, text, q]) => el('div', {class:'tip'}, el('strong',{}, heading), text,
      actionButton(q, () => trySearch(q)))));
}

function showCompany(c) {
  const fields = [
    ['Company number', numberLine(c)], ['Former name', c.formerName], ['State', c.state],
    ['Incorporated', formatDate(c.incorporated)], ['Paid-up capital', formatRupees(c.capital)]
  ];
  const twins = index.companies.filter(company => company.name === c.name).map(company => ({company}));
  const compare = twins.length > 1
    ? el('p', {class:'comparison'}, tellApart(twins) + ' ', actionButton('Show all ' + twins.length, () => trySearch(c.name))) : '';
  openPanel(c.name, statusBadge(c),
    el('dl', {}, fields.filter(([,value]) => value).map(([label, value]) =>
      el('div',{}, el('dt',{}, label), el('dd',{}, value)))),
    compare,
    el('div', {class:'actions'}, bookmark(c, true), actionButton('Find similar names', () => trySearch(c.name), 'primary')));
  byId('contents').prepend(industryIcon(c.name));
}

function statusBadge(c) {
  const labels = {'Active':'active', 'Amalgamated':'amalgamated', 'Strike Off':'strike', 'Under Liquidation':'liquidation'};
  return el('span', {class:'tag ' + labels[c.status]}, c.status);
}

function numberLine(company, range) {
  return el('span', {class:'number'},
    el('span', {class:'cin'}, renderCin(company.cin, range)),
    el('button', {type:'button', class:'copy', 'data-cin': company.cin, title:'Copy CIN',
      'aria-label':'Copy CIN ' + company.cin}, glyph('copy')));
}

function sizeFilters() {
  const ctx = document.createElement('canvas').getContext('2d');
  for (const input of [dom.state, byId('sort')]) {
    const style = getComputedStyle(input);
    ctx.font = style.fontWeight + ' ' + style.fontSize + ' Geist, sans-serif';
    const text = input.selectedOptions[0].text;
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    input.style.width = Math.ceil(ctx.measureText(text).width + padding + 5) + 'px';
    input.title = text;
  }
  dom.query.placeholder = innerWidth < 365 ? 'Name or CIN' : innerWidth < 550 ? 'Name, old name or CIN' :
    innerWidth < 810 ? 'Company name, former name or CIN' : 'Search by company name, former name or CIN';
}

function bindTools() {
  restoreSaved();
  document.querySelectorAll('[data-icon]').forEach(node => node.append(glyph(node.dataset.icon)));
  byId('tips').setAttribute('aria-label', 'Search tips');
  byId('tips').onclick = showTips;
  byId('saved').onclick = () => jump({savedOnly:!view.savedOnly, query:'', ...noFilters()});
  byId('close').onclick = () => modal.close();
  modal.addEventListener('click', event => {
    if (event.target !== modal) return;
    const box = modal.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) modal.close();
  });
  byId('search').onsubmit = event => {
    event.preventDefault();
    update({query:dom.query.value});
    dom.query.blur();
  };
  byId('sort').onchange = e => jump({sort: e.target.value === 'relevance' ? 'default' : e.target.value});
  byId('pagination').onclick = e => {
    const button = e.target.closest('[data-page]');
    if (!button) return;
    jump({page:Number(button.dataset.page)});
    byId('toolbar').scrollIntoView({block:'start'});
    byId('pagination').querySelector('[aria-current]')?.focus({preventScroll:true});
  };
  const panel = byId('status-panel');
  const trigger = byId('status-toggle');
  function toggleStatus(visible, focus = false) {
    panel.hidden = !visible;
    trigger.setAttribute('aria-expanded', String(visible));
    if (focus) trigger.focus();
  }
  trigger.onclick = () => toggleStatus(panel.hidden);
  byId('done').onclick = () => toggleStatus(false, true);
  byId('reset-status').onclick = () => jump({statuses: new Set()});
  document.addEventListener('keydown', e => {
    if (!panel.hidden && e.key === 'Escape') toggleStatus(false, true);
  });
  for (const event of ['pointerdown','focusin']) {
    document.addEventListener(event, e => {
      if (event === 'focusin' && e.target === byId('results')) return;
      if (!panel.hidden && !e.target.closest('.status-wrap')) toggleStatus(false);
    });
  }
}

function wireEvents() {
  bindTools();
  dom.query.addEventListener('input', () => {
    update({ query: dom.query.value });
  });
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
    if (example) trySearch(example.dataset.query);
  });
  // "/" jumps to the search box, as on most search pages.
  document.addEventListener('keydown', (event) => {
    if (modal.open) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      dom.query.focus();
      dom.query.select();
    }
  });

  // One listener for every Copy button in the list.
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('.copy');
    if (!button) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(button.dataset.cin);
      copied = true;
    } catch {
      // No clipboard access (old browser, or blocked): select the number and try the
      // older way of copying. If that fails too, it is at least selected for Ctrl+C.
      const range = document.createRange();
      range.selectNodeContents(button.previousElementSibling);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      if (copied) selection.removeAllRanges();
    }
    dom.announce.textContent = copied ? `Copied ${button.dataset.cin}` : 'Company number selected';
    notify(copied ? 'CIN copied' : 'CIN selected');
    button.replaceChildren(glyph('check'));
    button.classList.add('is-done');
    setTimeout(() => {
      button.replaceChildren(glyph('copy'));
      button.classList.remove('is-done');
      dom.announce.textContent = '';
    }, 1600);
  });

  window.addEventListener('popstate', () => {
    modal.close();
    readAddress();
    dom.query.value = view.query;
    render();
  });

  const paginationWidth = matchMedia('(min-width: 600px)');
  paginationWidth.addEventListener('change', render);
  window.addEventListener('resize', sizeFilters);
  document.fonts.ready.then(sizeFilters);
}

/* ------------------------------------------------------------------ start */

async function start() {
  dom.summary.textContent = 'Loading the company list…';
  dom.empty.hidden = true;
  try {
    const response = await fetch(DATA_URL);
    if (!response.ok) throw new Error(`The list came back with status ${response.status}`);
    rawRows = parseCsv(await response.text());
    index = buildIndex(rawRows);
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
}

await start(); // boot.js catches it if this fails
