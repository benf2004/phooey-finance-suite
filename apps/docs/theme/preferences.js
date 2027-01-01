// Apply preferences before first paint, even on direct article links.
const preferences = document.documentElement;
try {
  const theme = localStorage.getItem('help.theme');
  if (theme === 'dark' || theme === 'light') preferences.dataset.theme = theme;
  preferences.classList.toggle('collapsed', localStorage.getItem('help.collapsed') === 'true');
} catch {
  // Storage is optional.
}
if (!preferences.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches) {
  preferences.dataset.theme = 'dark';
}

// Old app homepages were the setup articles. Preserve bookmarked headings,
// including links followed from the same page after it has already loaded.
const legacy = document.currentScript.dataset.legacy;
if (legacy) {
  function followSetupLink() {
    if (!legacy.split(' ').includes(location.hash.slice(1))) return;
    const url = new URL(location.href);
    url.pathname = url.pathname.replace(/\/index\.html$|\/$/, '') + '/getting-started/';
    location.replace(url.href);
  }
  followSetupLink();
  addEventListener('hashchange', followSetupLink);
}
