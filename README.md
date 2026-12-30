# Company search

A search page over 600 made-up Indian companies that finds the right one even when the name is typed wrong, typed the old way, or only the company number is known. Built as the take-home project for FileSure.

**GitHub Pages deployment:** https://codergoner.github.io/filesure-company-search/

| Laptop | Phone |
| --- | --- |
| ![Search results on a laptop](docs/laptop.jpg) | ![Search results on a phone](docs/phone.jpg) |

## FileSure interface

The redesigned page retains the CSV, search engine, ranking rules, automatic hints and shared-name comparisons. It uses the FileSure wordmark, a Mumbai skyline, industry icons and a locally hosted Geist font. The wordmark and favicon belong to [FileSure](https://www.filesure.in/). See the [Geist licence](assets/Geist-LICENSE.txt).

- Click a company to view all its details. Each company has its own row and CIN. When names repeat, open the company details to find its namesakes.
- Bookmark a record to find it in **Saved companies**. Only the CIN is stored in this browser. If browser storage is unavailable, bookmarks last for this visit.
- Open **All statuses** to select several statuses and see live counts. The question mark explains the status labels.
- Browsing shows ten companies per page, newest first. Typing restores relevance ranking. The sort menu also offers incorporation date and capital. The URL preserves the selected page and filters.

## Try these

| Type this | What it shows |
| --- | --- |
| `blupeak tradng` | Two misspelt words still find Bluepeak Trading, and the page says how it read them |
| `BluepakInfraPvtLtd` | No spaces and a typo: it is cut into Bluepeak, Infra, Private, Limited |
| `vasundhara agro` | A common alternative spelling finds Vasundhra Agro |
| `Everline Foods` | A former name finds the company under the name it has today |
| `U26441RJ1988PLC100137` | A company number finds exactly one company |
| `u26441 rj 1988 plc 100187` | Lower case, spaces and one wrong digit still find it, marked as a close match |
| `U26442RK1989PLC100187` | Four characters wrong in a full number, and it is still the closest one |
| `CIN: U26441RJ1988PLC100137` | A number pasted together with its label is still read as a number |
| `Aar0han Logistics` | A digit hit instead of a letter is read as a spelling mistake, not as a company number |
| `Manthan Logistics Private Limited` | Five different companies share this exact name; the page explains how to tell them apart |
| `bluepeak trading` | Two companies with one name in one state: compare the incorporation dates |
| `The Bluepeak Trading Co.` | Words that are not part of the name are ignored |
| `bluepeak trading west bengal`, `manthan logistics MH` | A state typed with the name, in full, by code or misspelt: its companies are listed first, with one click to show only those |
| `Reliance Foods` | No company matches, and the page says so first; companies that only share the word Foods are listed below as similar |
| `lupeak trading` | Too far off to be sure, so it asks: did you mean Bluepeak trading? |
| `tata sons` | Nothing matches at all, and the page says what to try next |

## What it does

- **Finds companies by name, former name or company number (CIN)**, with spelling mistakes, missing or extra spaces, typos included (`blue peak`, `bluepaktrading`), short legal forms (`Pvt. Ltd.`, `(P) Ltd`, `(I)`), filler such as `The`, `M/s` or `Co.`, any letter case, and results while still typing.
- **Tells similar companies apart.** 308 of the 600 companies share their exact name with at least one other company. Each result shows its own CIN. A note explains how to distinguish records sharing the top matching name, and offers to reveal the rest when filters hide some. On narrow screens, open a record to check its full date or paid-up capital.
- **Filters by state and status.** Each choice shows how many matches it would give, so a filter never leads to a surprise empty page.
- **Understands a state or status typed with the name** (`bluepeak trading west bengal`, `kaveriya active`). Those companies move to the top and the rest stay below, so a wrong guess hides nothing.
- **Says clearly when nothing matches** and what to do: a suggested spelling (offered only if it leads to a company), a company-number example, a reminder about former names. An unknown brand with a common word, such as `Reliance Foods`, is a "no match" too: similar companies are shown, but under that heading. If the filters are what is hiding the matches, it says how many each filter is hiding and offers to drop it.
- **Explains the register's own terms.** A "?" in the status menu says what Amalgamated, Strike Off and the others mean in plain words. When a search comes down to one company, its number is explained part by part (not listed, industry code, state, year, private or public, registration number). A test checks that explanation against the record of every company in the list.
- **The list itself can be downloaded** as a CSV file from the foot of the page.
- **Handles odd input:** nothing typed (all companies, newest first), punctuation only, one or two digits, 120+ characters, pasted HTML. None of these breaks the layout or the search.
- A search can be shared: the address bar and the tab title always hold the current search and filters. Clicking a filter, an example or a suggestion can be undone with the Back button; typing is not recorded letter by letter.
- Works with a keyboard (`/` jumps to the search box; `Esc` clears it) and with a screen reader (result counts and copied numbers are announced; every fact has a label).
- Follows the device's light or dark setting. On a laptop the column headings stay in view while scrolling, and the CIN copies as one string.
- The browser loads the list and code in parallel. The content security policy restricts scripts, styles and fonts to this site.

## How it works

Everything runs in the browser. There is no server, no framework and no build step: the files in this repository are the files the browser loads.

```
data/companies.csv
        │  fetch, once
        ▼
src/csv.js      parseCsv()      text  → rows
        ▼
src/search.js   buildIndex()    rows  → index (words, how rare each is, how it sounds, shared names)
src/lookup.js   buildLookup()         + lookup tables (which words and companies are worth checking)
        ▼
src/search.js   search()        index + what was typed + filters + which page → that page of ranked matches, counts, hints
        ▼
src/app.js      render…()       ranked companies → the page
```

| File | What it is for |
| --- | --- |
| `index.html`, `styles.css` | The page and how it looks |
| `src/boot.js` | Starts the page. If the browser has mixed files from before and after an update, it fetches fresh copies once, and says so if that does not help |
| `src/app.js` | Runs the page. Keeps what was typed and which filters are on, calls `search()` on every change, draws the result, keeps the address bar in step |
| `src/icons.js` | Industry badges and interface icons |
| `src/search.js` | The search engine. Knows nothing about the page, so it runs in tests as it is |
| `src/lookup.js` | Lookup tables, so a search checks only the words and companies that could match instead of the whole list. They never decide what matches: see "How it scales" |
| `src/text.js` | Word helpers: splitting into words, typo distance, the "sounds like" key |
| `src/csv.js` | A small CSV reader |
| `src/format.js` | How values are shown: dates, rupees in lakh and crore, what a status or a company number means |
| `tests/` | 73 tests, most of them against the real list |
| `scripts/typo-check.js` | Misspells every company's name on purpose and measures how often the search still finds it |
| `scripts/scale-check.js` | Makes up a list of any size (10,000, a million) and times the searches a person would type, the way the page runs them |

## How a search is read

1. **Clean up.** Lower case, drop punctuation, turn `Pvt`/`Ltd`/`(P)`/`(I)` into the full words, glue words that were split (`blue peak`), and drop filler (`The`, `M/s`, `Co.`, `and`) unless a company name really uses it.
   A name typed without spaces is cut into known words, whichever way needs the fewest typos, and never more than two: `BluepakInfraPvtLtd` is read as Bluepeak, Infra, Private, Limited.
2. **Company number first.** If what was typed has digits, it is compared with every CIN: the whole number, the start of it, any part of it (a registration number, `RJ1988`), and, failing those, numbers one or two characters off.
3. **Match each word** against the words used in company names:
   - the word as typed, or as the start of a word (so results appear while typing);
   - if it is not found as typed, a word within one typo (words up to 6 letters) or two (longer words), where a typo is a missing, extra, wrong or swapped letter;
   - or a word that *sounds* the same. Indian names reach English through transliteration, so `Yashodip`/`Yashodeep`, `Zefirus`/`Zephyrus` and `Vestbruke`/`Westbrooke` are treated as one word even when they are several letters apart.
4. **Decide which companies match.** Every word that matters must fit one name, current or former. Legal words (`Private`, `Limited`, `India`) are welcome but never required, because people get them wrong: searching `Vasundhra Agro Private Limited` still lists `Vasundhra Agro India Limited` further down.
5. **Rank.** Rare words count for more than common ones (`Bluepeak` is in 25 names, `Limited` in all 600). Among equally good fits: the name typed in full comes first, then current names before former names, then names with the fewest untyped words, then A to Z.
6. **If nothing fits,** loosen in steps: read ambiguous words more loosely, allow words to be spread across the current and former name, then check whether a word is really a state or a status. If so, search for the rest and list the companies in that state, or with that status, first.
7. **If there is still no company with every word, that is "no match"**, and the page says so. Companies that fit some of the words are shown below as similar, never counted as matches.

Typo tolerance only starts when a word is not found as typed. A correctly spelt search never drags in look-alikes.

## How it scales

The page ships 600 companies, but a search no longer walks the list. `buildIndex()` also builds lookup tables (`src/lookup.js`), and each step of a search asks a table instead of checking everything:

| Table | The question it answers |
| --- | --- |
| Word tree | Which known words are within one or two typos of this one? Every word is stored letter by letter, and a branch is dropped as soon as it is too far off, so most words are never looked at |
| Sorted words | Which known words start with this? (binary search) |
| Sound tree | Which words sound the same, or nearly? |
| Word → companies | Which companies have this word in their name or former name? Only the companies with the rarest word typed are weighed |
| Number pieces | Which company numbers contain this run of characters? Every three characters in a row of every number are listed. For a number with a wrong character, the number is cut into parts: one part must still be right |

**The tables never decide what matches.** Each one returns a shortlist that always contains every right answer, and the same rules as before are run on the shortlist. With the tables switched off (`buildIndex(rows, { indexed: false })`) every search gives the same result, only slower. That is checked three ways: three tests run thousands of searches both ways, on the real list and on a made-up list of 3,000 companies, and compare the results in every detail; 31,734 recorded searches came out identical before and after the change; and the tables were broken on purpose in 13 ways, of which the tests catch all 9 that change a result (the other 4 only make a search slower).

`node --expose-gc scripts/scale-check.js` makes up lists of any size, with one new brand for every ten companies so the vocabulary grows too, and times the searches a person would type, each run the way the page runs it (asking for one page of ten matches). Typical time per search, in milliseconds, on a laptop:

| Search | 600 | 100,000 before | 100,000 now | 1,000,000 without tables | 1,000,000 now |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full name | 0.02 | 38 | 0.02 | 482 | 0.04 |
| One word misspelt | 0.07 | 32 | 0.6 | 399 | 2.2 |
| Name typed without spaces | 0.24 | 63 | 3.8 | 1,016 | 15 |
| Old name | 0.02 | 38 | 0.02 | not timed | 0.03 |
| Company number | 0.01 | 15 | 0.03 | 232 | 0.2 |
| Part of a number | 0.01 | 18 | 0.09 | 255 | 1.1 |
| Number with one wrong digit | 0.03 | 600 | 1.2 | 6,459 | 13 |
| Nothing matches | 0.22 | 76 | 2.5 | 856 | 8.0 |

Building the index takes 0.3 seconds and about 110 MB for 100,000 companies, and 4.3 seconds and about 1.1 GB for a million.

### Searches that fit most of the list

The tables shorten the list of companies to weigh. They do not help when most of the list fits: `limited` is in every name, and a single letter starts thousands of words. Those searches used to build, mark up and sort every match, although the page shows ten.

So the page now asks for what it shows: `search(index, query, filters, { limit, order })`. Every match is still ranked and counted, but in one pass over plain numbers, and only the matches on the page are worked out in full (which letters to mark, which name they came from). Sorting by name, date or capital happens in the engine for the same reason. Typical time, in milliseconds:

| Search | 600 in full | 600 one page | 100,000 in full | 100,000 one page | 1,000,000 in full | 1,000,000 one page |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `limited` | 0.7 | 0.15 | 187 | 20 | 3,139 | 307 |
| `private limited` | 0.5 | 0.19 | 154 | 18 | 2,311 | 283 |
| `p` | 0.5 | 0.19 | 151 | 24 | 2,394 | 322 |

**A page never changes the answer.** Without `page`, `search()` returns every match as before. `tests/page.test.js` runs searches both ways, across filters, sort orders and page sizes, on the real list and on a made-up list of 5,000 companies, and requires the page to be the start of the full list with the same counts. When this was built, 11,136 searches were also run through the engine as it was before and after, and every result was the same.

What this does not fix:

- **A search that fits most of the list is faster, but it does not stop early.** Every match is still looked at once, so the time still grows with the number of matches: about 0.3 seconds for `limited` among a million companies. Stopping after the first page would need each word's companies kept in ranked order ahead of time, which is not built here.
- **A million companies do not belong in a browser tab.** The 1 GB index is a server's job. `search.js` and `lookup.js` have no page code in them, so the same two files run on a server as they are; the page would then ask it for each search instead of searching locally. That server is not built here: this page has 600 companies and is faster without one.
- **The made-up lists follow this list's naming pattern.** A real register has messier names, so these timings are a floor, not a promise.

## How it was checked

**Tests.** `node --test` runs 73 tests, most against the real list: exact names, typos, former names, company numbers, shared names, typed states, filters, no-match cases and odd input. Each ranking rule also has a test on a list of two to four companies, small enough to check by eye.

**Do the tests notice a broken rule?** 42 rules in the search were broken on purpose, one at a time, and the tests run each time. An earlier round of this caught only 4 of 12, which is why the ranking-rule tests exist. All 42 are now caught.

**Typo stress check.** `node scripts/typo-check.js` damages every company's name (drops a letter, swaps two, replaces one, doubles one) and searches for it:

| Search | Searches | Right name first | In top 3 |
| --- | ---: | ---: | ---: |
| Full name, typed correctly | 600 | 100% | 100% |
| Full name, one word misspelt | 3,000 | 98.4% | 100% |
| Full name, two words misspelt | 3,000 | 98.1% | 100% |
| Name without legal words, one word misspelt | 3,000 | 62.4% | 99.6% |
| Full name in capitals with `PVT. LTD.` | 600 | 100% | 100% |
| No spaces, typed correctly | 600 | 98.7% | 100% |
| No spaces, one word misspelt | 3,000 | 98.6% | 100% |
| No spaces or legal words, one word misspelt | 3,000 | 62.2% | 99.6% |
| Former name, typed correctly | 90 | 38.9% | 100% |
| Former name, one word misspelt | 450 | 38.9% | 99.8% |
| Company number: exact, lower case with spaces, one character wrong | 600 each | 100% | 100% |

Some of these numbers look low and are meant to be. Without the legal words, `Bluepeak Trading` is the honest start of several registered names, so the one the check had in mind is first only some of the time, but it is in the top 3. And 53 of the 90 former names are also some other company's *current* name (`Pvt Ltd` read as `Private Limited`); the page lists the current holder first and the renamed company just after it.

A search of the 600 takes about 0.04 milliseconds on average, so it runs on every keystroke with no delay.

**False matches.** Guessing at joined words must not turn unknown names into matches. Of 18,000 English words, joined pairs of words, and words joined to a trade (`menthoneagro`), 10 were read as a match, against 9 before joined words with typos were understood. Allowing three typos instead of two would have found a few more names, but let in more of these.

**Typed states.** For each of the 281 companies that share their name with a company in another state, name plus state was searched: the right state is first every time.

**In the browser.** The redesigned interface was checked with ten searches at 16 widths from 320 to 1440 px. The checks covered shared-name comparisons, spelling hints, status selection, browser history, bookmarks, CIN explanations, sorting and filter recovery.

## Problems found while building, and how

These came out of the checks above, not out of reading the code.

| Problem | How it was found | Fix |
| --- | --- | --- |
| Typing `Jaldhara Infra India Private Limited` exactly listed the `(India)` twin first | The stress check reported "full name, typed correctly: 98.7% first" instead of 100% | A tie-break for the name as typed, keeping brackets |
| `Agrohan` (for Aarohan) was read as the word `Agro` with extra letters, so the right company was not found | The stress check printed the searches it failed on | "Starts with a known word" is now a weak guess that competes with typo matches, not a certain match |
| `Jaldhara Indra` (for Infra) found nothing useful, because `indra` is the start of `Indrayani` | Same | A second, looser reading when the strict one finds no company |
| `Tata Sons Private Limited` "partly matched" every Tarangini company, because `tata` was read as a half-typed, misspelt `Tara…` | A test written to prove that unknown names return nothing | The half-typed-with-a-typo rule now needs at least 5 letters |
| Pasting `<img src=x onerror=alert(1)>` "partly matched" all 600 companies, because the digit `1` is inside almost every CIN | Typing junk into the page | Fewer than 3 characters of a number are not searched; the page says "keep typing" instead |
| The Copy button stuck out past the page edge at 1024 px | Measuring element positions in the browser | Narrower column minimums, sized to fit the breakpoint |
| Dates wrapped in the middle (`17 Feb` / `2018`) on a 375 px phone | Looking at the phone layout | Facts stack one per line on narrow phones |
| Results for one word (`bluepeak`) came out in an order that looked random | Reading the output of sample searches | Equal fits are sorted A to Z |
| On a phone the page was wider than the screen (36 px at 375, 121 px at 320), and an earlier check had reported it as fine | A second review. The first check compared the page with a width that had itself stretched | The hidden checkboxes of the status row stay inside the row; the check now measures against the real screen width |
| `bluepeak trading west bengal` listed the Kerala company first; the right state was first for only 88 of 281 such searches | Searching every shared name together with its state | A typed state or status is recognised and ranked first |
| `Reliance Foods` was announced as "49 companies partly match" | Searching for well-known names that are not in the list | "No company matches" comes first, similar companies below |
| A name typed without spaces and with one typo had the right company in the top five only 18% of the time, and a full name without spaces only 31% even when spelt right | Misspelling every name after taking its spaces out | The step that cut a word in two now cuts it into any number of known words and allows for typos: 100% for both |
| Just after an update, the page could stay on "Loading…" for ever: the browser had kept the old page for its 10 minutes and paired it with new code | Checking the live page after publishing, and reading the browser console when it did not load | A small starter file notices, fetches fresh copies once, and shows a message if that fails |
| `CIN: U26441RJ1988PLC100137`, pasted with its label, was announced as "no company matches", with the right company listed underneath as merely similar. `Aar0han Logistics` (a zero for the o) went the same way, because any word with a digit was taken for a piece of a company number | A last check of the page against the brief, one requirement at a time, typing what a person would paste | The label is dropped before the number is read. A word that is mostly letters and appears in no company number is read as a misspelt word |
| A company number with three characters wrong (`U26442RJ1989PLC100187`) was announced as "No company matches": only two wrong characters were forgiven, however long the number. With three wrong, the right company was found for 94 of the 600 | Typing numbers with mistakes into the live page, then searching every number with 21 kinds of mistake | Wrong characters are forgiven one more at a time while nothing is found, about one in every five typed and four at most: 600 of 600 with three wrong. The no-match screen also says what to do when the search looks like a number |
| The first tests comparing a search with and without the lookup tables passed even when same-sounding words were left out of a shortlist | Breaking the tables on purpose, one way at a time | A search that matches by sound alone (`aaghrro` for Agro) was added to those tests |
| This README said every rule had a test. Most did not | Breaking the rules one at a time and seeing which breaks no test noticed | A test for each of them |

## Decisions

- **No framework, no build.** 600 rows and one page do not need React or a bundler. Plain modules load directly, the repository is the site, and anyone can read the whole thing in one sitting.
- **Search in the browser.** The list is 61 KB. Searching it locally is instant and needs no server to run or pay for. The engine itself is built for a far bigger list (see "How it scales": about 2 ms for a misspelt name among a million companies), so what would change for the real register is where it runs: the same reading and ranking rules on a server, with the browser only drawing the results.
- **Own matching code instead of a fuzzy-search library.** The interesting cases here are specific: legal words that should not count, former names, twins, transliteration, company numbers. A general library scores a string against a string; it does not know that `Limited` means nothing and `1993` is part of a CIN. The engine, its lookup tables and its word helpers are about 1,340 lines, with comments.
- **One row per CIN.** A separate row keeps each bookmark and copy action next to the correct company. The comparison hint highlights differences between namesakes.
- **Browser storage.** Saved companies stay on the current device. There are no accounts or cloud synchronisation.

## Run it

```bash
python3 -m http.server 4173
```

Then open http://localhost:4173. Any static file server works; opening `index.html` straight from disk does not, because browsers block loading the CSV that way.

```bash
node --test
```

```bash
node scripts/typo-check.js
```

```bash
node --expose-gc scripts/scale-check.js 10000 100000
```

Needs Node 20 or newer for the tests. The page itself needs nothing installed.

## AI use

Two AI tools were used, in four conversations. All four are in `ai-chats/`:

- [`codex-session-1.md`](ai-chats/codex-session-1.md): Codex (the ChatGPT desktop app's coding agent). A first version of the page, published on ChatGPT Sites. Its look is the one this page now has.
- [`claude-code-session.md`](ai-chats/claude-code-session.md): Claude Code. Building this repository's search and page, from the first prompt to the published site.
- [`claude-code-session-2.md`](ai-chats/claude-code-session-2.md): Claude Code, on the last day. Checking the page against the brief (two search bugs found and fixed), making the search scale, and fixing a company-number bug found on the live page.
- [`codex-session-2.md`](ai-chats/codex-session-2.md): Codex, on the last day. Preparing for the video, and bringing the FileSure look, bookmarks, sorting and the detail view into this repository.

Each file has every message typed in full, the AI's replies, and the files written and commands run. Claude's progress notes are in the short form its app keeps; Codex's private reasoning is not included, because its session file holds it only in encrypted form.

Both tools store a session as raw JSON, so the Markdown is produced from those files by [`scripts/chat-to-markdown.py`](scripts/chat-to-markdown.py) and [`scripts/codex-to-markdown.py`](scripts/codex-to-markdown.py), which copy records out in order and reword nothing. The raw file itself is not in the repository because it also holds private notes and account details from outside this project. The script leaves those out and says so in each place.
