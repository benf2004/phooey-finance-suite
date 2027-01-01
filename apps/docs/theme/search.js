const filler = new Set('a an and are can could do does for from help how i in into is me my of on or phooey please see the to want what where with would you your'.split(' '));

function words(text) {
  return text.toLowerCase()
    .replace(/simple[ -]fin/g, 'simplefin')
    .replace(/\b(import|export|sync|download|link|connect)(ing|ed)\b/g, '$1')
    .replace(/\bsetting up\b/g, 'set up')
    .replace(/\blog[ -]?in\b/g, 'sign in')
    .match(/[a-z0-9]+/g) || [];
}

// For longer words accept one missing, extra, mistyped or transposed character.
function near(a, b) {
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) {
    return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(b.length > a.length));
  }
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function excerpt(text, terms) {
  const match = text.toLowerCase().split(/\b/).find(t => terms.some(term => t.startsWith(term)));
  const pos = match ? text.toLowerCase().indexOf(match) : 0;
  const start = pos > 65 ? text.lastIndexOf(' ', pos - 45) + 1 : 0;
  const snippet = text.slice(start);
  const prefix = start ? '…' : '';
  if (snippet.length <= 170) return prefix + snippet;
  const end = snippet.lastIndexOf(' ', 170);
  return prefix + snippet.slice(0, end > 0 ? end : 170).replace(/[, —]+$/, '') + '…';
}

function relevance(term, tokens) {
  if (tokens.includes(term)) return 1;
  if (term.length >= 2 && tokens.some(t => t.startsWith(term) || term === t + 's')) return 0.8;
  if (term.length >= 5 && tokens.some(t => near(term, t))) return 0.55;
  return 0;
}

export function makeSearch(pages) {
  const sections = pages.flatMap(page => page.parts.map(part => ({
    page, part, title: words(page.title), aliases: words(page.aliases.join(' ')),
    app: page.section === 'Start here' ? [] : words(page.section),
    heading: part.anchor ? words(part.heading) : [], body: words(part.text)
  })));

  return (query, scope = '') => {
    const input = words(query);
    const terms = [...new Set(input.filter(t => !filler.has(t)))];
    if (!terms.length) return [];
    const phrase = terms.join(' ');
    const best = new Map();
    for (const { page, part, app, title, aliases, heading, body } of sections) {
      // A mixed article can contain both coursework and banking instructions.
      // Apply the section boundary before ranking and selecting excerpts.
      if (scope && !(part.apps || page.apps).includes(scope)) continue;
      let score = 0;
      let hits = 0;
      for (const term of terms) {
        // A navigation label or article title should beat a passing mention in another guide.
        const weight = Math.max(relevance(term, title) * 12, relevance(term, app) * 11,
          relevance(term, aliases) * 10, relevance(term, heading) * 9, relevance(term, body) * 3);
        if (weight) hits++;
        score += weight;
      }
      if (hits < Math.ceil(terms.length * 0.75)) continue;
      if (!part.anchor) score += 1;
      if (part.anchor && heading.join(' ') === phrase) score += 6;
      const inLabel = terms.every(t => title.includes(t) || app.includes(t) || aliases.includes(t));
      if (!inLabel && terms.length > 1 && part.text.toLowerCase().includes(phrase)) score += 5;
      if (phrase === title.filter(t => !filler.has(t)).join(' ')) score += 18;
      else if (page.aliases.some(label => phrase === words(label).filter(t => !filler.has(t)).join(' '))) score += 10;
      if (terms.length === 1 && app.includes(terms[0]) && page.url === '/' + terms[0] + '/') score += 20;
      if (hits === terms.length) score += 20;
      if (score <= (best.get(page.url)?.score || 0)) continue;

      const shared = scope && page.section === 'Start here';
      const context = shared ? '?app=' + scope : '';
      const section = shared && !part.anchor && !part.text
        ? page.parts.find(p => p.anchor && (p.apps || page.apps).includes(scope)) || part
        : part;
      best.set(page.url, {
        score, snippet: excerpt(section.text, terms), terms, title: page.title, section: page.section,
        heading: section.anchor ? section.heading : '',
        href: page.url + context + (section.anchor ? '#' + section.anchor : '')
      });
    }
    return [...best.values()].sort((a, b) => b.score - a.score || a.href.localeCompare(b.href));
  };
}
