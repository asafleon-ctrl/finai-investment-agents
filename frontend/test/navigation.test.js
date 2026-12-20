import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const SCREENS = new URL('../public/screens/', import.meta.url);
const MENU = [
  ['דף הבית', '02-home-v2.html'],
  ['המלצות', '03-recommendation.html'],
  ['ביצוע מדומה', '04-simulated-execution.html'],
  ['החזקות', '05-holdings.html'],
  ['עוזר אישי', '06-personal-assistant.html'],
  ['התראות והיסטוריה', '07-notifications-history.html'],
  ['דוחות', '08-reports.html'],
  ['היכרות והגדרות', '01-onboarding-settings.html']
];
const ICON = /<span[^>]*material-symbols-outlined[^>]*>\s*(\w+)\s*<\/span>/;

const all = (await readdir(SCREENS)).filter((f) => f.endsWith('.html'));
const appScreens = all.filter((f) => /^0[1-8]-/.test(f));
const read = (f) => readFile(new URL(f, SCREENS), 'utf8');
const text = (html) => html.replace(new RegExp(ICON, 'g'), '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const links = (html) => [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
  attrs, inner, href: /href="([^"]*)"/.exec(attrs)?.[1], label: text(inner).replace(/ \d+$/, '')
}));

test('every app screen has the same 8-item sidebar, with the current screen marked', async () => {
  assert.equal(appScreens.length, 8);
  for (const file of appScreens) {
    // The assistant screen wraps its whole sidebar in <nav>, so compare the first 8 links.
    const nav = /<nav\b[^>]*aria-label="(?:תפריט צד|תפריט ניווט ראשי)"[^>]*>[\s\S]*?<\/nav>/.exec(await read(file))?.[0];
    assert.ok(nav, `${file}: no sidebar`);
    const items = links(nav).slice(0, 8);
    assert.deepEqual(items.map((l) => [l.label, l.href]), MENU, file);
    assert.deepEqual(items.filter((l) => /aria-current="page"/.test(l.attrs)).map((l) => l.href), [file], file);
  }
});

test('no link is a dead placeholder, and every screen link exists', async () => {
  for (const file of all) {
    for (const { href, label } of links(await read(file))) {
      assert.ok(href && href !== '#', `${file}: "${label}" leads nowhere`);
      if (/^[\w-]+\.html$/.test(href)) await access(new URL(href, SCREENS));
    }
  }
});

test('header icons open the matching screen and have a Hebrew name', async () => {
  const targets = { notifications: '07-notifications-history.html', history: '07-notifications-history.html', tune: '01-onboarding-settings.html', shield: '01-onboarding-settings.html' };
  for (const file of appScreens) {
    const iconLinks = links(await read(file)).filter((l) => !l.label && ICON.test(l.inner));
    assert.ok(iconLinks.length >= 3, `${file}: header icons are not links`);
    for (const { inner, href, attrs } of iconLinks) {
      const icon = ICON.exec(inner)[1];
      if (targets[icon]) assert.equal(href, targets[icon], `${file}: ${icon}`);
      assert.match(attrs, /aria-label="[^"]*[א-ת]/, `${file}: ${icon}`);
    }
  }
});

test('the sidebar and the header icons are on the right, at every window width', async () => {
  for (const file of appScreens) {
    const html = await read(file);
    assert.match(html, /<html[^>]*dir="rtl"/, file);
    const body = html.slice(html.indexOf('<body'));
    // In RTL, the first item in the header row is the rightmost one.
    assert.match(body, /<(?:header|nav|div)\b[^>]*justify-between[^>]*>(?:\s|<!--.*?-->)*<div class="flex items-center gap-[^"]*">\s*<div [^>]*data-header-icons/, `${file}: header icons are not first`);
    const sidebar = [...body.matchAll(/<(?:aside|nav)\b[^>]*class="([^"]*\bw-64\b[^"]*)"/g)];
    assert.equal(sidebar.length, 1, `${file}: sidebar`);
    assert.doesNotMatch(sidebar[0][1], /(^|\s)hidden(\s|$)/, `${file}: sidebar is hidden on narrow windows`);
  }
});
