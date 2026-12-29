// The notification center: the real screen scripts, both servers and a fake Neon.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const SCREENS = new URL('../frontend/public/screens/', import.meta.url);
const later = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();

let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => {
  const saved = {
    id: 5, kind: 'recommendation', title: 'המלצה חדשה: <img src=x> (AAA)', sent_at: '2026-12-29T15:00:00Z', opened_at: null, executed_at: null,
    recommendations: { id: 9, scope: 'short', action: 'buy', version: 1, proposed_amount_ils: 350, user_status: 'ממתין', response_window_ends: later(30),
      stocks: { ticker: 'AAA', name: 'Alpha', exchange: 'NASDAQ' } }
  };
  Object.assign(neon.state, {
    requests: [], failTable: null, tables: { ...structuredClone(TABLES), notifications: [saved] },
    rpc: {
      is_agent_operator: true,
      // What the database function of 0016 does; the function itself is tested in database/test.
      mark_notification_opened: () => { saved.opened_at ??= new Date().toISOString(); }
    }
  });
});
after(() => { frontend.close(); backend.close(); neon.close(); });

async function open({ stored = new Map(), paused = false } = {}) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      const listeners = {};
      elements.set(id, {
        textContent: '', innerHTML: '',
        addEventListener: (type, fn) => { listeners[type] = fn; },
        click: (target) => listeners.click({ target })
      });
    }
    return elements.get(id);
  };
  const started = [];
  const document = { visibilityState: 'visible', getElementById: element, addEventListener: (type, fn) => { if (type === 'DOMContentLoaded') started.push(fn); } };
  const popups = [];
  let unread = null, pending = 0;
  const location = {};
  const token = await neon.token({ exp: '15m' });
  const context = vm.createContext({
    window: {
      FinAIAuth: { getJwt: async () => token, clearTokens() {} },
      FinAIAlerts: { deliverable: () => !paused, onDeliverable() {}, setUnread: (n) => { unread = n; }, notifyNewOpportunity: (a) => popups.push(a) }
    },
    document, location, Intl, Date, console: { error() {} }, setTimeout,
    localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) },
    fetch: async (path, opts) => { pending++; try { return await fetch(base + path, opts); } finally { setTimeout(() => pending--, 15); } }
  });
  for (const file of ['finai-data.js', 'notifications-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  const settled = async () => { do await new Promise((r) => setTimeout(r, 10)); while (pending); };
  started.forEach((fn) => fn());
  await settled();
  return { element, popups, stored, location, settled, unread: () => unread, list: () => element('notification-list').innerHTML };
}

test('a saved notification is listed, counted and popped up once', async () => {
  const page = await open();
  assert.match(page.list(), /ממתינה לתשובה/);
  assert.match(page.list(), /נפתחה: <span class="font-tabular">—/);
  assert.doesNotMatch(page.list(), /<img/);
  assert.equal(page.unread(), 1);
  assert.deepEqual([page.popups.length, page.popups[0].notificationId, page.popups[0].id], [1, 5, 'REC-9']);
  assert.equal((await open({ stored: page.stored })).popups.length, 0);
});

test('opening saves it on the server and leads to the recommendation, not to a purchase', async () => {
  const page = await open();
  page.element('notification-list').click({ closest: () => ({ getAttribute: () => '5' }) });
  await page.settled();
  assert.equal(page.location.href, '03-recommendation.html');
  assert.deepEqual(neon.state.requests.filter((r) => r.rpc === 'mark_notification_opened').map((r) => r.args), [{ p_id: 5 }]);
  const again = await open();
  assert.equal(again.unread(), 0);
  assert.doesNotMatch(again.list(), /נפתחה: <span class="font-tabular">—/);
});

test('no popup while away or paused, but the list and the count stay', async () => {
  neon.state.tables.app_users = [{ availability: 'לא זמין' }];
  for (const page of [await open(), await open({ paused: true })]) {
    assert.equal(page.popups.length, 0);
    assert.equal(page.unread(), 1);
  }
});

test('when loading fails there is no list and no count', async () => {
  neon.state.failTable = 'notifications';
  const page = await open();
  assert.equal(page.list(), '');
  assert.equal(page.element('notification-count').textContent, '');
  assert.match(page.element('notification-status').textContent, /לא ניתן לטעון/);
  assert.equal(page.unread(), null);
});

test('every screen loads the script after what it needs, and screen 07 has no invented notifications', async () => {
  for (const file of (await readdir(SCREENS)).filter((f) => /^0[1-8]-.*\.html$/.test(f))) {
    const page = await readFile(new URL(file, SCREENS), 'utf8');
    assert.match(page, /finai-data\.js" defer[\s\S]*notifications-live\.js" defer/, file);
    assert.match(page, /opportunity-alert\.js" defer[\s\S]*notifications-live\.js" defer/, file);
  }
  const center = await readFile(new URL('07-notifications-history.html', SCREENS), 'utf8');
  // The history timeline below the center is still sample data, and is marked so.
  const history = center.indexOf('יומן אירועים כרונולוגי');
  assert.doesNotMatch(center.slice(0, history), /NOTIF-\d/);
  assert.match(center.slice(history), /נתוני דוגמה/);
  for (const id of ['notification-list', 'notification-status', 'notification-count', 'notification-updated']) assert.match(center, new RegExp(`id="${id}"`));
});
