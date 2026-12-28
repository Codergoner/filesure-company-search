// How values from the list are shown to people.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOT_RECORDED = 'Not recorded';

/** "2023-07-22" → "22 Jul 2023". Anything else is shown as it came. */
export function formatDate(iso) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  if (!parts) return iso || NOT_RECORDED;
  const month = MONTHS[Number(parts[2]) - 1];
  return month ? `${Number(parts[3])} ${month} ${parts[1]}` : iso;
}

const trim = (number) => String(Number(number.toFixed(2)));

/** 14200000 → "₹1.42 crore", 600000 → "₹6 lakh": the units Indian accounts use. */
export function formatCapital(amount) {
  if (amount == null || !Number.isFinite(amount)) return NOT_RECORDED;
  if (amount >= 1e7) return `₹${trim(amount / 1e7)} crore`;
  if (amount >= 1e5) return `₹${trim(amount / 1e5)} lakh`;
  return formatRupees(amount);
}

/** 14200000 → "₹1,42,00,000", the exact figure with Indian digit grouping. */
export function formatRupees(amount) {
  if (amount == null || !Number.isFinite(amount)) return NOT_RECORDED;
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(amount)}`;
}

/** Cut long text for display, e.g. when echoing a very long search back. */
export function shorten(text, max = 60) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const joinList = (items, word) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items[items.length - 1]}`;

/** ["a", "b", "c"] → "a, b or c". */
export const listWithOr = (items) => joinList(items, 'or');

/** ["a", "b", "c"] → "a, b and c". */
export const listWithAnd = (items) => joinList(items, 'and');

/* ------------------------------------------- terms of the register, in plain words */

export const STATUS_MEANINGS = {
  Active: 'On the register and able to do business.',
  Amalgamated: 'Merged into another company, which took over its business.',
  'Strike Off': 'Removed from the register. It can no longer do business.',
  'Under Liquidation': 'Being closed down. What it owns is sold to pay what it owes.',
};

const LISTINGS = { L: 'Listed on a stock exchange', U: 'Not listed on a stock exchange' };
const COMPANY_TYPES = { PTC: 'Private company', PLC: 'Public company' };

/**
 * What each part of a company number says. "U26441RJ1988PLC100137" →
 * [{ part: 'U', meaning: 'Not listed on a stock exchange' }, ...]
 * `stateCodes` maps "rj" to "Rajasthan". Returns [] for anything not shaped like a CIN.
 */
export function explainCin(cin, stateCodes = new Map()) {
  const parts = /^([LU])(\d{5})([A-Z]{2})(\d{4})([A-Z]{3})(\d{6})$/.exec(cin ?? '');
  if (!parts) return [];
  const [, listing, industry, state, year, type, registration] = parts;
  return [
    { part: listing, meaning: LISTINGS[listing] },
    { part: industry, meaning: 'Industry code' },
    { part: state, meaning: stateCodes.get(state.toLowerCase()) ?? 'State code' },
    { part: year, meaning: 'Year it was incorporated' },
    { part: type, meaning: COMPANY_TYPES[type] ?? 'Type of company' },
    { part: registration, meaning: 'Registration number' },
  ];
}
