// Starts the page, and recovers if it cannot start.
//
// Browsers keep files for a few minutes. Someone who visits just before and just
// after an update can end up with an old page and new code, which do not fit
// together. This file is small and stands alone so that it still works then: it
// fetches a fresh copy of everything and reloads, once. If that does not help,
// it says so instead of leaving "Loading…" on the screen.

const TRIED = 'refreshed-after-failed-start';

/** Remember across the reload that it was tried, so the page can never reload in a loop. */
const memory = {
  get tried() {
    try {
      return sessionStorage.getItem(TRIED) !== null;
    } catch {
      return true; // storage is blocked: do not risk a loop
    }
  },
  set tried(yes) {
    try {
      if (yes) sessionStorage.setItem(TRIED, '1');
      else sessionStorage.removeItem(TRIED);
    } catch {
      // Nothing to do: `tried` reads as true, so the message is shown.
    }
  },
};

async function refreshAndReload() {
  const files = performance
    .getEntriesByType('resource')
    .map((entry) => entry.name)
    .filter((url) => url.startsWith(location.origin));
  await Promise.allSettled([location.href, ...files].map((url) => fetch(url, { cache: 'reload' })));
  location.reload();
}

function showProblem() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button';
  button.textContent = 'Reload the page';
  button.addEventListener('click', refreshAndReload);
  document.getElementById('summary').textContent = 'The page did not start properly';
  const errorPanel = document.getElementById('empty');
  errorPanel.hidden = false;
  errorPanel.replaceChildren(button);
}

try {
  await import('./app.js?v=filesure-2');
  memory.tried = false;
} catch (error) {
  console.error(error);
  if (memory.tried) {
    showProblem();
  } else {
    memory.tried = true;
    refreshAndReload();
  }
}
