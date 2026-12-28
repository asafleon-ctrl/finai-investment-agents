// Every button on every screen must do something: a named action, a submit, or a handler in the screen's own script.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const PUBLIC = new URL('../public/', import.meta.url);
const read = (path) => readFile(new URL(path, PUBLIC), 'utf8');
const script = await read('shared/screen-actions.js');
const actions = new Set([...script.matchAll(/^ {4}'([\w-]+)': /gm)].map((m) => m[1]));
const screens = await Promise.all((await readdir(new URL('screens/', PUBLIC)))
  .filter((f) => /^0[1-8]-.*\.html$/.test(f)).map(async (file) => ({ file, html: await read(`screens/${file}`) })));

// Buttons that the screens' live-data scripts handle.
const LIVE = [/\bid="exec-/, /\bid="rec-(?:run|retry|approve|reject)"/, /\bdata-filter="/, /\bid="home-(?:retry|refresh)"/, /\bid="policy-(?:propose|approve|reject)"/, /\bid="snapshot-save"/];
const LIVE_LABELS = { '05-holdings.html': ['רענן נתונים'] };
const label = (html) => html.replace(/<span[^>]*material-symbols[^>]*>[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('no button is dead', () => {
  assert.equal(screens.length, 8);
  for (const { file, html } of screens) {
    for (const [, attrs, inner] of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      const works = /data-action="/.test(attrs) || /type="submit"/.test(attrs) || LIVE.some((r) => r.test(attrs)) || LIVE_LABELS[file]?.includes(label(inner));
      assert.ok(works, `${file}: "${label(inner)}" does nothing`);
    }
    for (const [tag] of html.matchAll(/<(?!button)\w+\b[^>]*role="(?:button|switch)"[^>]*>/g)) assert.match(tag, /data-action="/, file);
  }
});

test('every action used on a screen exists, every action is used, and the script is loaded', () => {
  const used = new Set(['slot']); // added by edit-routine
  for (const { file, html } of screens) {
    assert.match(html, /screen-actions\.js" defer/, file);
    assert.match(html, /screen-actions\.css"/, file);
    for (const [, name] of html.matchAll(/data-action="([^"]*)"/g)) {
      assert.ok(actions.has(name), `${file}: unknown action "${name}"`);
      used.add(name);
    }
  }
  assert.deepEqual([...actions].filter((a) => !used.has(a)), []);
});

test('buttons that jump inside a screen, and links to a part of a screen, have a target', () => {
  const byFile = Object.fromEntries(screens.map((s) => [s.file, s.html]));
  for (const { file, html } of screens) {
    for (const [tag] of html.matchAll(/<button[^>]*data-action="(?:scroll|section-tab)"[^>]*>/g)) {
      assert.ok(html.includes(`id="${/data-value="([^"]*)"/.exec(tag)[1]}"`), `${file}: ${tag}`);
    }
    for (const [, target, id] of html.matchAll(/href="([\w-]+\.html)#([\w-]+)"/g)) {
      assert.ok(byFile[target].includes(`id="${id}"`) || script.includes(`'#${id}'`), `${file}: ${target}#${id}`);
    }
  }
});

test('the recommendation continues to the execution screen, and ids are unique', () => {
  const rec = screens.find((s) => s.file.startsWith('03')).html;
  assert.match(rec, /<a href="04-simulated-execution\.html"[^>]*>(?:(?!<\/a>)[\s\S])*התקדם לביצוע מדומה/);
  for (const { file, html } of screens) {
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], file);
  }
});

test('actions never write to the server and never build HTML from text', () => {
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\b|fetch\(|XMLHttpRequest/);
});

test('the actions script starts on a page without errors', () => {
  const document = { readyState: 'complete', querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {} };
  const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  vm.runInNewContext(script, { window: {}, document, localStorage, location: { hash: '' }, Intl, Date, setTimeout, clearTimeout });
});
