import { makeSearch } from './search.js';

const root = document.documentElement;
const menu = document.querySelector('#menu-toggle');
const sidebar = document.querySelector('#sidebar');
const theme = document.querySelector('#theme-toggle');
const mobile = matchMedia('(max-width: 800px)');

// Only shared articles and search accept an app in the URL. The builder supplies
// an allowed navigation template for each applicable app on those pages.
function applyNavigation() {
  const requested = new URLSearchParams(location.search).get('app');
  const variant = [...document.querySelectorAll('template[data-app]')]
    .find(el => el.dataset.app === requested);
  if (!variant) return document.body.dataset.section;

  const content = variant.content;
  document.body.dataset.section = requested;
  const trail = content.querySelector('.breadcrumbs');
  const name = trail.lastElementChild.textContent;
  document.querySelector('.breadcrumbs').replaceWith(trail);
  const related = content.querySelector('.guide-nav');
  if (related) document.querySelector('.guide-nav').replaceWith(related);
  sidebar.replaceChildren(content);
  document.querySelector('footer .contact').href = sidebar.querySelector('.support').href;
  const trouble = sidebar.querySelector('a[href^="/troubleshooting/"]');
  document.querySelector('footer .trouble').href = trouble.href;

  // Follow links between shared articles without losing the reader's app.
  const shared = new Map([...sidebar.querySelectorAll('a[href*="?app="]')].map(a => [a.pathname, a]));
  for (const link of document.querySelectorAll('article a[href^="/"]')) {
    const target = shared.get(link.pathname);
    if (target) link.href = target.pathname + target.search + (link.hash || target.hash);
  }
  const appField = document.querySelector('input[name="app"]');
  appField.disabled = false;
  appField.value = requested;
  const label = 'Search ' + name + ' guides';
  document.querySelector('label[for="query"]').textContent = label;
  document.querySelector('#query').placeholder = label + '…';
  const heading = document.querySelector('#search-guides');
  if (heading) heading.textContent = label;
  return requested;
}

const scope = applyNavigation();
const switcher = sidebar.querySelector('.switcher');
if (switcher) {
  const summary = switcher.querySelector('summary');
  const links = [...switcher.querySelectorAll('a')];
  switcher.addEventListener('keydown', event => {
    if (event.key === 'Escape' && switcher.open) {
      event.preventDefault();
      event.stopPropagation();
      switcher.open = false;
      summary.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      switcher.open = true;
      const index = links.indexOf(event.target);
      const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? -1 : index - 1);
      links[(next + links.length) % links.length].focus();
    }
  });
  for (const type of ['pointerdown', 'focusin']) {
    document.addEventListener(type, event => {
      if (!switcher.contains(event.target)) switcher.open = false;
    });
  }
  switcher.addEventListener('toggle', () => {
    if (switcher.open) sidebar.scrollTop = 0;
  });
  // Back/forward restoration should return to the page, with navigation closed.
  addEventListener('pageshow', () => { switcher.open = false; });
}

function remember(key, value) {
  try { localStorage.setItem('help.' + key, value); } catch { /* Private browsing */ }
}

function updateTheme() {
  const dark = root.dataset.theme === 'dark';
  theme.setAttribute('aria-pressed', String(dark));
}

theme.addEventListener('click', () => {
  root.dataset.theme = theme.getAttribute('aria-pressed') === 'true' ? 'light' : 'dark';
  remember('theme', root.dataset.theme);
  updateTheme();
});
updateTheme();

function updateSidebar(drawerOpen = false) {
  root.classList.toggle('drawer', drawerOpen);
  const open = mobile.matches ? drawerOpen : !root.classList.contains('collapsed');
  menu.setAttribute('aria-expanded', String(open));
  menu.title = menu.ariaLabel = open ? 'Hide sidebar' : 'Show sidebar';
  for (const el of document.querySelectorAll('main, .header-inner > :not(#menu-toggle), .skip')) {
    el.inert = drawerOpen;
  }
  if (open) {
    const current = sidebar.querySelector('[aria-current]');
    if (current && current.getBoundingClientRect().bottom > innerHeight) {
      sidebar.scrollTop = current.offsetTop - sidebar.clientHeight / 2;
    }
  }
}

menu.addEventListener('click', () => {
  if (mobile.matches) {
    updateSidebar(!root.classList.contains('drawer'));
  } else {
    remember('collapsed', root.classList.toggle('collapsed'));
    updateSidebar();
  }
});
function dismissDrawer() {
  updateSidebar();
  menu.focus();
}
document.querySelector('.scrim').addEventListener('click', dismissDrawer);
mobile.addEventListener('change', () => updateSidebar());
updateSidebar();

const toc = [...document.querySelectorAll('.toc a')];
if (toc.length) {
  const headings = toc.map(a => document.getElementById(a.hash.slice(1)));
  function updateContents() {
    const atEnd = innerHeight + scrollY >= root.scrollHeight - 2;
    const selected = atEnd ? toc.length - 1 : headings.findLastIndex(h => h.getBoundingClientRect().top <= 155);
    toc.forEach((link, i) => {
      if (i === selected) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }
  addEventListener('scroll', updateContents, { passive: true });
  updateContents();
}

const input = document.querySelector('#query');
const results = document.querySelector('#results');
const popup = document.querySelector('.suggestions');
const options = document.querySelector('#options');
const viewAll = document.querySelector('#view-all');
const broaden = document.querySelector(results ? 'article .all-apps' : '.suggestions .all-apps');
for (const action of [viewAll, broaden]) {
  action.addEventListener('mousedown', event => event.preventDefault());
}
const status = document.querySelector(results ? '#search-status' : '#suggestion-status');
const list = results || options;
let active = -1;
let index;
let revision = 0;

function loadIndex() {
  index ??= fetch('/assets/search-index.json')
    .then(response => {
      if (!response.ok) throw new Error('Search index unavailable');
      return response.json();
    }).then(makeSearch).catch(error => {
      index = null;
      throw error;
    });
  return index;
}

function highlight(text, terms) {
  const fragment = document.createDocumentFragment();
  for (const word of text.split(/\b/)) {
    if (word && terms.some(t => word.toLowerCase().startsWith(t))) {
      const mark = document.createElement('mark');
      mark.textContent = word;
      fragment.append(mark);
    } else fragment.append(word);
  }
  return fragment;
}

function renderMatch(match, i) {
  const link = document.createElement('a');
  link.className = 'result';
  link.href = match.href;
  const section = document.createElement('small');
  section.textContent = match.section === 'Start here' ? 'Shared guides' : match.section;
  const title = document.createElement('strong');
  title.append(highlight(match.title, match.terms));
  link.append(section, title);
  if (match.heading) {
    const part = document.createElement('span');
    part.append(' › ', highlight(match.heading, match.terms));
    link.append(part);
  }
  if (results) {
    const desc = document.createElement('p');
    desc.append(highlight(match.snippet, match.terms));
    link.append(desc);
  } else {
    link.id = 'option-' + i;
    link.tabIndex = -1;
    link.setAttribute('role', 'option');
    link.setAttribute('aria-selected', 'false');
    link.addEventListener('mousedown', e => e.preventDefault());
  }
  list.append(link);
}

function closePopup() {
  if (results) return;
  revision++;
  popup.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  active = -1;
}

async function search() {
  const query = input.value.trim();
  const request = ++revision;
  broaden.hidden = !scope || !query;
  if (!broaden.hidden) broaden.href = '/search/?' + new URLSearchParams({ q: query });
  list.replaceChildren();
  viewAll.hidden = true;
  status.classList.remove('sr-only');
  active = -1;
  input.removeAttribute('aria-activedescendant');
  if (!query) {
    closePopup();
    status.textContent = 'Enter a term in the search box.';
    return;
  }
  if (!results) {
    popup.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  status.textContent = 'Searching…';
  try {
    const find = await loadIndex();
    if (request !== revision) return;
    const matches = find(query, scope);
    const count = matches.length;
    if (!count) {
      status.textContent = scope ? 'No matching guides in this app.' :
        'No guides found. Try an app name or a shorter search.';
      return;
    }
    const total = count + (count === 1 ? ' guide' : ' guides');
    status.textContent = results ? total + ' found for “' + query + '”' : total + ' found.';
    if (!results) {
      status.classList.add('sr-only');
      viewAll.textContent = count === 1 ? 'View result' : 'View ' + (scope ? '' : 'all ') + count + ' results';
      viewAll.hidden = false;
    }
    (results ? matches : matches.slice(0, 5)).forEach(renderMatch);
    options.scrollTop = 0;
  } catch {
    if (request === revision) status.textContent = 'Search couldn’t load. Try again or browse the sidebar.';
  }
}

if (results) {
  input.value = (new URLSearchParams(location.search).get('q') || '').slice(0, 120);
  search();
} else {
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'options');
  closePopup();
  input.addEventListener('focus', search);
  input.addEventListener('click', () => { if (popup.hidden) search(); });
  input.form.addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.target !== input) {
      input.focus();
      closePopup();
    }
  });
  input.form.addEventListener('focusout', event => {
    if (!input.form.contains(event.relatedTarget)) closePopup();
  });
  document.addEventListener('pointerdown', event => {
    if (!input.form.contains(event.target)) closePopup();
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && !popup.hidden) {
      event.preventDefault();
      closePopup();
    } else if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      list.children[active].click();
    } else if (['ArrowUp', 'ArrowDown'].includes(event.key) && list.children.length && !popup.hidden) {
      event.preventDefault();
      const size = list.children.length;
      const down = event.key === 'ArrowDown';
      active = active < 0 ? (down ? 0 : size - 1) : (active + (down ? 1 : -1) + size) % size;
      [...list.children].forEach((el, i) => el.setAttribute('aria-selected', String(i === active)));
      const selected = list.children[active];
      input.setAttribute('aria-activedescendant', selected.id);
      selected.scrollIntoView({ block: 'nearest' });
    }
  });
}

input.addEventListener('input', () => {
  if (results) {
    const url = new URL(location.href);
    if (input.value) url.searchParams.set('q', input.value);
    else url.searchParams.delete('q');
    history.replaceState(null, '', url);
  }
  search();
});

document.addEventListener('keydown', event => {
  if (root.classList.contains('drawer')) {
    if (event.key === 'Escape') dismissDrawer();
    return;
  }
  if (event.altKey || event.isComposing) return;
  const shortcut = (event.metaKey || event.ctrlKey) ? event.key.toLowerCase() === 'k' : event.key === '/';
  if (shortcut && (event.target !== input || event.key !== '/')) {
    event.preventDefault();
    input.focus();
    input.select();
  }
});
