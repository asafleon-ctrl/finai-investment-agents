// The plain-language view on the recommendation screen: waiting count, accept / decline / undo, and no execution.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const PUBLIC = new URL('../public/', import.meta.url);
const script = await readFile(new URL('shared/screen-actions.js', PUBLIC), 'utf8');
const screen = await readFile(new URL('screens/03-recommendation.html', PUBLIC), 'utf8');

/** Runs screen-actions.js on a stand-in for the page, with only the elements the simple view uses. */
function load(storage = new Map()) {
  const element = (attrs = {}) => ({
    id: attrs.id ?? '', hidden: false, textContent: '', attrs: { ...attrs },
    getAttribute(k) { return this.attrs[k] ?? null; },
    setAttribute(k, v) { this.attrs[k] = v; },
    closest() { return this; }
  });
  const answer = (value, id) => element({ 'data-action': 'simple-answer', 'data-value': value, id });
  const els = {
    badge: element(), title: element(), accept: answer('accept'), reject: answer('reject'), undo: answer('', 'simple-undo'),
    accepted: element(), rejected: element(), seen: element({ 'data-action': 'simple-seen' })
  };
  const one = { '.fs-badge': els.badge, '#simple-accepted': els.accepted, '#simple-rejected': els.rejected };
  const many = { '.fs h1': [els.title], '[data-action="simple-answer"]': [els.accept, els.reject, els.undo] };
  let click;
  const window = {};
  vm.runInNewContext(script, {
    window,
    document: {
      readyState: 'complete',
      querySelector: (s) => one[s] ?? null,
      querySelectorAll: (s) => many[s] ?? [],
      addEventListener: (type, fn) => { if (type === 'click') click = fn; }
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k)
    },
    location: { hash: '' }, Intl, Date, setTimeout, clearTimeout
  });
  return { els, storage, press: (el) => click({ target: el }) };
}

test('two suggestions wait at first, and only the matching buttons show', () => {
  const { els } = load();
  assert.equal(els.badge.textContent, 2);
  assert.deepEqual([els.accept.hidden, els.reject.hidden, els.undo.hidden, els.accepted.hidden, els.rejected.hidden], [false, false, true, true, true]);
});

test('accepting or declining lowers the count, survives a reload, and can be undone', () => {
  for (const choice of ['accept', 'reject']) {
    const page = load();
    page.press(page.els[choice]);
    assert.equal(page.els.badge.textContent, 1);
    assert.equal(page.els.accept.hidden, true);
    assert.equal(page.els.undo.hidden, false);
    assert.equal(load(page.storage).els.badge.textContent, 1);
    page.press(page.els.undo);
    assert.equal(page.els.badge.textContent, 2);
    assert.equal(page.els.accept.hidden, false);
  }
});

test('opening the second suggestion clears it, and with nothing left the badge is empty', () => {
  const page = load();
  page.press(page.els.accept);
  page.press(page.els.seen);
  assert.equal(page.els.badge.textContent, '');
  assert.equal(page.els.title.textContent, 'אין הצעות שמחכות לך');
});

test('a screen with only the badge, like the home screen, is left alone', () => {
  const badge = { textContent: 'x' };
  vm.runInNewContext(script, {
    window: {},
    document: { readyState: 'complete', querySelector: (s) => (s === '.fs-badge' ? badge : null), querySelectorAll: () => [], addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { hash: '' }, Intl, Date, setTimeout, clearTimeout
  });
  assert.equal(badge.textContent, 'x');
});

test('accepting says nothing was bought, and execution stays a separate link', () => {
  const view = screen.slice(screen.indexOf('<div class="fs">'), screen.indexOf('<details class="fs-full">'));
  assert.match(view, /id="simple-accepted" hidden>[^<]*עדיין לא נקנה כלום[^<]*בדפדפן הזה בלבד/);
  assert.match(view, /<a href="04-simulated-execution\.html">מעבר לביצוע מדומה<\/a>/);
  assert.match(view, /לא הבטחה/);
  assert.doesNotMatch(view, /20%/);
});
