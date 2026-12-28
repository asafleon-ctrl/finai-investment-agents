// Presses the personal assistant's availability buttons: the real scripts, both servers and a fake Neon.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/06-personal-assistant.html', import.meta.url), 'utf8');

let neon, backend, frontend, base, user;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => {
  user = { availability: 'זמין', unavailable_until: null, fast_window_until: null };
  const later = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
  // What the database functions of 0009 do; the functions themselves are tested in database/test.
  Object.assign(neon.state, {
    requests: [], failTable: null, tables: { ...structuredClone(TABLES), app_users: [user] },
    rpc: {
      is_agent_operator: true,
      set_availability: ({ p_available, p_minutes, p_until }) => {
        Object.assign(user, { availability: p_available ? 'זמין' : 'לא זמין', unavailable_until: p_available ? null : p_until ?? later(p_minutes) });
        if (!p_available) user.fast_window_until = null;
      },
      set_fast_window: ({ p_minutes }) => { user.fast_window_until = p_minutes === null ? null : later(p_minutes); }
    }
  });
});
after(() => { frontend.close(); backend.close(); neon.close(); });

function element(attrs = {}) {
  const listeners = {};
  const node = {
    attrs, textContent: '', className: '', value: '', disabled: false, children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k] ?? null, hasAttribute: (k) => k in attrs,
    appendChild: (child) => { node.children.push(child); return child; },
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    emit: (type, event) => (listeners[type] ?? []).forEach((fn) => fn(event)),
    closest: () => node, focus() {}, remove() {}, showModal() {}, close() {}
  };
  return node;
}

/** The screen's buttons and status texts, taken from its HTML. */
async function open() {
  const all = [...page.matchAll(/<\w+\b[^>]*\bdata-(?:action|avail|fast-label)\b[^>]*>/g)]
    .map(([tag]) => element(Object.fromEntries([...tag.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] ?? '']))));
  const matches = (node, selector) => [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)]
    .every(([, name, value]) => name in node.attrs && (value === undefined || node.attrs[name] === value));
  const body = element();
  const document = Object.assign(element(), {
    body, readyState: 'loading', visibilityState: 'visible', createElement: () => element(), getElementById: () => null,
    querySelectorAll: (s) => s.startsWith('[data-') && !s.includes(' ') ? all.filter((n) => matches(n, s)) : [],
    querySelector: (s) => s === '.finai-toast' ? body.children.find((c) => c.attrs.class === 'finai-toast') ?? null
      : s.startsWith('[data-action') ? all.find((n) => matches(n, s)) ?? null : null
  });
  const timers = [];
  let pending = 0;
  const token = await neon.token({ exp: '15m' });
  const stored = new Map();
  const context = vm.createContext({
    window: { FinAIAuth: { getJwt: async () => token, clearTokens() {} } }, document, location: { hash: '' }, Intl,
    localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: (k) => stored.delete(k) },
    console: { error() {} }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].off = true; },
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    fetch: async (path, opts) => { pending++; try { return await fetch(base + path, opts); } finally { setTimeout(() => pending--, 15); } }
  });
  for (const file of ['finai-data.js', 'availability-live.js', 'screen-actions.js']) {
    vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  }
  const settled = async () => { do await new Promise((r) => setTimeout(r, 10)); while (pending); };
  document.emit('DOMContentLoaded');
  await settled();
  const find = (selector) => all.find((n) => matches(n, selector));
  return {
    body, timers, find,
    text: (name) => find(`[data-avail="${name}"]`).textContent,
    toast: () => body.children.find((c) => c.attrs.class === 'finai-toast')?.textContent ?? '',
    press: async (selector) => { document.emit('click', { target: find(selector) }); await settled(); },
    settled
  };
}

test('"not available for an hour" and "I am back" are saved on the server and survive a reload', async () => {
  const screen = await open();
  assert.equal(screen.text('heading'), 'סטטוס נוכחי: זמין כעת');
  await screen.press('[data-action="absent-hour"]');
  assert.equal(user.availability, 'לא זמין');
  assert.match(screen.toast(), /^נשמר: לא זמין עד /);

  const reloaded = await open(); // a new browser with nothing stored
  assert.equal(reloaded.text('heading'), 'סטטוס נוכחי: לא זמין');
  assert.match(reloaded.text('detail'), /^עד .*״חזרתי״/);
  await reloaded.press('[data-action="back"]');
  assert.deepEqual([user.availability, user.unavailable_until], ['זמין', null]);
  assert.equal(reloaded.text('heading'), 'סטטוס נוכחי: זמין כעת');
});

test('"not available until" saves the chosen time', async () => {
  const screen = await open();
  await screen.press('[data-action="absent-until"]');
  const dialog = screen.body.children.find((c) => c.attrs.class === 'finai-dialog');
  const input = dialog.children.flatMap((c) => c.children).find((c) => c.attrs.type === 'time');
  input.value = '23:59';
  dialog.children.flatMap((c) => c.children).find((c) => c.textContent === 'אישור').emit('click');
  await screen.settled();
  const saved = new Date(user.unavailable_until);
  assert.deepEqual([user.availability, saved.getHours(), saved.getMinutes()], ['לא זמין', 23, 59]);
});

test('the fast window closes by itself', async () => {
  const screen = await open();
  await screen.press('[data-action="fast-duration"][data-value="30"]');
  assert.ok(Date.parse(user.fast_window_until) > Date.now());
  assert.match(screen.text('detail'), /^חלון מהיר פעיל עד /);
  assert.equal(screen.find('[data-action="fast-toggle"]').attrs['aria-checked'], 'true');

  const timer = screen.timers.filter((t) => !t.off && t.ms > 29 * 60_000).at(-1);
  assert.ok(timer.ms <= 30 * 60_000 + 50);
  timer.fn();
  assert.equal(screen.find('[data-action="fast-toggle"]').attrs['aria-checked'], 'false');
  assert.equal(screen.text('detail'), 'חלון תגובה נוכחי: עד 60 דק׳');
  assert.match(screen.toast(), /החלון המהיר הסתיים/);

  user.fast_window_until = new Date(Date.now() - 1000).toISOString(); // and after a reload it is not there
  assert.equal((await open()).find('[data-action="fast-toggle"]').attrs['aria-checked'], 'false');
});

test('the switch turns an open window off', async () => {
  user.fast_window_until = new Date(Date.now() + 600_000).toISOString();
  const screen = await open();
  await screen.press('[data-action="fast-toggle"]');
  assert.equal(user.fast_window_until, null);
  assert.match(screen.toast(), /כובה/);
});

test('a refused save is never reported as saved, and a failed load never shows "available"', async () => {
  neon.state.rpc.set_availability = new Error('not_operator');
  const screen = await open();
  await screen.press('[data-action="absent-hour"]');
  assert.equal(user.availability, 'זמין');
  assert.match(screen.toast(), /לא מורשה.*לא נשמר דבר/);
  assert.equal(screen.text('heading'), 'סטטוס נוכחי: זמין כעת');

  neon.state.failTable = 'app_users';
  assert.equal((await open()).text('heading'), 'סטטוס נוכחי: לא ידוע');
});
