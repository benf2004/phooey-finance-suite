// Run against the strict builder's output so changes to headings and navigation are tested too.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSearch } from '../theme/search.js';

const site = new URL('../site/', import.meta.url);
const pages = JSON.parse(readFileSync(new URL('assets/search-index.json', site), 'utf8'));
const find = makeSearch(pages);

test('search uses readable text and links to real article sections', () => {
  for (const page of pages) {
    const html = readFileSync(new URL(page.url.slice(1) + 'index.html', site), 'utf8');
    for (const part of page.parts) {
      if (part.anchor) assert.ok(html.includes('id="' + part.anchor + '"'), page.url + part.anchor);
      assert.doesNotMatch(part.text, /Where to click:|\.md\)|\.png\)|Problem What to try/);
    }
  }
});

test('app names disambiguate common tasks and queries can use sidebar labels', () => {
  for (const [query, expected] of [
    ['How do I import a CSV in Finance?', '/finance/import-csv/'],
    ['budget csv', '/budget/import-csv/'],
    ['link transactions in Finance', '/finance/link-transactions/'],
    ['sync coursework', '/due/sync/'],
    ['set up a budget', '/budget/create-a-budget/'],
    ['I want to create an invoice', '/invoicer/create-invoice/'],
    ['budegt', '/budget/'],
    ['canvas', '/due/sync/#canvas'],
    ['simple fin setup token', '/simplefin/#3-create-a-setup-token'],
    ['sync failed', '/troubleshooting/#bank-sync'],
    ['apple receipt', '/troubleshooting/#subscription-invoices-and-receipts'],
    ['change payee icon', '/payees-and-rules/#change-a-payee-icon'],
  ]) assert.equal(find(query)[0]?.href, expected, query);
});

test('one result per guide, including when multiple sections match', () => {
  const matches = find('invoice');
  assert.ok(matches.length > 1);
  assert.equal(new Set(matches.map(m => m.href.split('#')[0])).size, matches.length);
  for (const query of ['', '???', 'how do I', 'zzzzzzzz']) assert.deepEqual(find(query), []);
});

test('app searches exclude other products and unrelated sections of shared guides', () => {
  assert.deepEqual(find('CSV', 'due').map(m => m.href), ['/due/csv/']);
  assert.deepEqual(find('CSV', 'invoicer'), []);
  for (const app of ['budget', 'finance']) {
    const matches = find('CSV', app).map(m => m.href);
    assert.equal(matches[0], '/' + app + '/import-csv/');
    assert.ok(matches.includes('/troubleshooting/?app=' + app + '#csv-import'));
    assert.ok(!matches.includes('/due/csv/'));
    assert.ok(find('CSV').some(m => m.href === matches[0]));
  }
  assert.deepEqual(find('SimpleFIN', 'due'), []);
  assert.deepEqual(find('Canvas', 'budget'), []);
  assert.equal(find('troubleshooting', 'due')[0].href, '/troubleshooting/?app=due#due-assignments-and-tasks');
  assert.equal(find('troubleshooting', 'invoicer')[0].href, '/troubleshooting/?app=invoicer#invoice-pdf');
});

test('the same shared article keeps the app and relevant section in result links', () => {
  for (const app of ['budget', 'finance']) {
    assert.equal(find('change payee icon', app)[0].href, '/payees-and-rules/?app=' + app + '#change-a-payee-icon');
    assert.equal(find('setup token', app)[0].href, '/simplefin/?app=' + app + '#3-create-a-setup-token');
  }
  assert.equal(find('change payee icon')[0].href, '/payees-and-rules/#change-a-payee-icon');
  assert.deepEqual(find('payee icon', 'invoicer'), []);
});

test('app directories lead to their own tasks and preserve old setup bookmarks', () => {
  const featured = {
    budget: ['create-a-budget/', 'bank-sync/', 'savings-envelopes/'],
    due: ['sync/', 'tasks/', 'csv/'],
    finance: ['bank-sync/', 'import-csv/', 'link-transactions/'],
    invoicer: ['create-invoice/', 'preview-download/', 'preview-download/#create-a-receipt'],
  };
  for (const [app, paths] of Object.entries(featured)) {
    const home = '/' + app + '/';
    const html = readFileSync(new URL(app + '/index.html', site), 'utf8');
    const article = html.split('<article>')[1].split('</article>')[0];
    const popular = article.split('id="popular-guides"')[1].split('</ul>')[0];
    assert.deepEqual([...popular.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]), paths.map(p => home + p));
    const directoryLinks = [...article.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]);
    for (const page of pages.filter(p => p.apps.includes(app) && p.url !== home)) {
      const href = page.url + (page.section === 'Start here' ? '?app=' + app : '');
      assert.ok(directoryLinks.some(link => link.split('#')[0] === href), href);
    }
    const setup = home + 'getting-started/';
    assert.equal(find('getting started', app)[0].href, setup);
    const oldAnchors = html.match(/data-legacy="([^"]+)"/)[1].split(' ');
    const guide = readFileSync(new URL(setup.slice(1) + 'index.html', site), 'utf8');
    for (const id of oldAnchors) assert.ok(guide.includes('id="' + id + '"'), home + '#' + id);
  }
});
