// Runs the home screen's real scripts against both servers and a (fake) Neon, with a minimal stand-in for the page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { lastUsSession, usClose } from '../backend/src/freshness.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/02-home-v2.html', import.meta.url), 'utf8');
let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
// The screen judges by today's date, so here the prices and the rate are read today.
const freshTables = () => {
  const tables = structuredClone(TABLES);
  const now = new Date().toISOString();
  for (const row of [...tables.prices, ...tables.fx_rates]) Object.assign(row, { as_of: now, fetched_at: now });
  return tables;
};
beforeEach(() => Object.assign(neon.state, { tables: freshTables(), failTable: null, rpc: {} }));
after(() => { frontend.close(); backend.close(); neon.close(); });

async function openHome(origin = base) {
  const elements = {};
  for (const [, attrs, id] of page.matchAll(/<\w+\b([^>]*\bid="(home-[\w-]+)"[^>]*)>/g)) {
    const classes = new Set((/class="([^"]*)"/.exec(attrs)?.[1] ?? '').split(' '));
    elements[id] = { textContent: '', innerHTML: '', classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) }, addEventListener: (_, fn) => { elements[id].click = fn; } };
  }
  let start;
  const document = { getElementById: (id) => elements[id] ?? null, addEventListener: (_, fn) => { start = fn; } };
  const token = await neon.token();
  const window = { FinAIAuth: { getJwt: async () => token, clearTokens() {} } };
  const context = vm.createContext({ window, document, Intl, console: { error() {} }, fetch: (path, opts) => fetch(origin + path, opts) });
  for (const file of ['finai-data.js', 'home-live.js']) vm.runInContext(await (await fetch(`${origin}/shared/${file}`)).text(), context);
  const settled = async () => { while (elements['home-status'].textContent.startsWith('טוען')) await new Promise((r) => setTimeout(r, 5)); };
  start();
  await settled();
  return { elements, settled };
}

test('the page loads the scripts and has no sample numbers of its own', () => {
  assert.match(page, /finai-data\.js" defer[\s\S]*home-live\.js" defer/);
  for (const sample of ['31,420', '20,890', '10,530', '88/100', '42 מניות', 'ריכוז 20%']) assert.ok(!page.includes(sample), sample);
});

test('a signed-in user sees the portfolio from the database', async () => {
  const { elements: el } = await openHome();
  assert.match(el['home-status'].textContent, /נתונים חיים/);
  assert.ok(!el['home-content'].classList.contains('hidden'));
  assert.match(el['home-headline'].textContent, /30,360/);
  assert.match(el['home-units'].innerHTML, /20,370/);
  assert.equal(el['home-lines'].innerHTML.match(/class="series /g).length, 2);
  assert.match(el['home-chips'].innerHTML, /Alpha ▲/);
  assert.match(el['home-chart'].innerHTML, /<path d="M0\.00 /);
  assert.equal(el['home-risk'].innerHTML.match(/<tr>/g).length, 3);
  assert.equal(el['home-risk-summary'].textContent, 'כל התיקים במצב תקין');
  assert.equal(el['home-actions-title'].textContent, 'אין פעולות שממתינות לך');
});

test('an open risk review and an unexecuted approval ask for attention', async () => {
  neon.state.tables.scopes.find((s) => s.scope === 'short').status = 'review';
  neon.state.tables.risk_events = [{ scope_id: 2, level: 5, drawdown_ils: 1020, triggered_at: '2026-11-27T17:00:00Z', action: 'a' }];
  neon.state.tables.recommendations[0] = { ...TABLES.recommendations[0], agent_d_decision: 'להמליץ', user_status: 'אושר' };
  const { elements: el } = await openHome();
  assert.equal(el['home-actions-title'].textContent, 'דורש את תשומת ליבך (2)');
  assert.match(el['home-risk-summary'].textContent, /טווח קצר/);
  assert.match(el['home-actions'].innerHTML, /בדיקת תוקף מחודשת/);
});

test('text from the database is never treated as HTML', async () => {
  const bad = '<img src=x onerror=alert(1)>';
  Object.assign(neon.state.tables.recommendations[0], { agent_d_decision: 'להמליץ', user_status: 'אושר', rationale: bad, agent_b_fact: bad, agent_b_interpretation: bad, stocks: { ticker: bad, name: bad } });
  Object.assign(neon.state.tables.holdings[0].stocks, { ticker: bad, name: bad });
  neon.state.tables.risk_events = [{ scope_id: 2, level: bad, drawdown_ils: bad, triggered_at: '2026-11-27T17:00:00Z', action: bad }];
  neon.state.tables.app_users[0].availability = bad;
  neon.state.tables.diversification_policies[0].status = bad;
  const { elements } = await openHome();
  assert.match(elements['home-status'].textContent, /נתונים חיים/);
  for (const [id, el] of Object.entries(elements)) assert.ok(!el.innerHTML.includes('<img'), id);
});

test('a failed load shows no numbers, and retry recovers', async () => {
  neon.state.failTable = 'scopes';
  const { elements: el, settled } = await openHome();
  assert.match(el['home-status'].textContent, /לא ניתן לטעון/);
  assert.ok(el['home-content'].classList.contains('hidden'));
  assert.ok(!el['home-retry'].classList.contains('hidden'));
  neon.state.failTable = null;
  el['home-retry'].click();
  await settled();
  assert.match(el['home-headline'].textContent, /30,360/);
  assert.ok(!el['home-content'].classList.contains('hidden'));
});

test('pressing a line or a name opens the details of that stock', async () => {
  const { elements: el } = await openHome();
  let shown = false;
  el['home-stock'].showModal = () => { shown = true; };
  el['home-lines'].querySelectorAll = () => [];
  el['home-stocks'].click({ target: { closest: () => ({ getAttribute: () => '0' }) } });
  assert.ok(shown);
  assert.equal(el['home-stock-name'].textContent, 'Alpha (AAA)');
  assert.match(el['home-stock-value'].textContent, /4,070/);
  assert.match(el['home-stock-diff'].textContent, /רווח/);
});

test('a missing price is shown as missing, on the home screen and in the stock details', async () => {
  neon.state.tables.prices = neon.state.tables.prices.filter((p) => p.stock_id !== 8);
  const { elements: el } = await openHome();
  assert.equal(el['home-headline'].textContent, 'שווי התיק: לא ניתן להערכה');
  assert.match(el['home-change'].textContent, /חסר מחיר או שער: BBB/);
  assert.match(el['home-units'].innerHTML, /חסר מחיר או שער: BBB/);
  assert.match(el['home-chips'].innerHTML, /Beta.*מחיר חסר/);
  assert.match(el['home-risk-summary'].textContent, /אי אפשר לקבוע/);
  assert.equal(el['home-risk-alert'].innerHTML, '');
});

test('old prices are shown with a reservation', async () => {
  neon.state.tables = structuredClone(TABLES);
  const { elements: el } = await openHome();
  assert.match(el['home-headline'].textContent, /30,360/);
  assert.match(el['home-change'].textContent, /אינם עדכניים/);
  assert.match(el['home-stamp'].textContent, /לא עדכני/);
});

test('only an operator sees the refresh button, and a refresh says what happened', async () => {
  assert.ok((await openHome()).elements['home-refresh'].classList.contains('hidden'));
  neon.state.rpc.is_agent_operator = true;
  const { elements: el, settled } = await openHome();
  assert.ok(!el['home-refresh'].classList.contains('hidden'));
  el['home-refresh'].click();
  // This backend has no market source, so the request is refused.
  while (!el['home-refresh-result'].textContent.includes('נכשל')) await new Promise((r) => setTimeout(r, 5));
  await settled();
  assert.equal(el['home-refresh'].disabled, false);
});

test('the refresh message gives the date of each close and says when the last one is not out yet', async (t) => {
  const session = lastUsSession(Date.now());
  const closes = (date) => [{ date, close: 100, asOf: usClose(date) }];
  const market = { hasPrices: true, loadCloses: async (ticker) => closes(ticker === 'AAA' ? session : '2026-01-05'), loadFx: async () => null };
  const api = createBackend({ ...neon, agents: { ask: null, market } });
  const site = createFrontend({ backendUrl: await listen(api) });
  t.after(() => { site.close(); api.close(); });
  neon.state.rpc.is_agent_operator = true;
  neon.state.tables.prices = [];
  neon.state.tables.holdings[1].stocks = { ...TABLES.holdings[1].stocks, currency: 'USD' };
  const { elements: el, settled } = await openHome(await listen(site));
  el['home-refresh'].click();
  while (!el['home-refresh-result'].textContent.includes('שער הדולר')) await new Promise((r) => setTimeout(r, 5));
  await settled();
  const day = (date) => date.split('-').reverse().join('.');
  assert.ok(el['home-refresh-result'].textContent.startsWith(
    `עודכנו: AAA (סגירה ${day(session)}), BBB (סגירה 05.01.2026 – מחיר הסגירה האחרון עוד לא פורסם) · `), el['home-refresh-result'].textContent);
});

test('a portfolio that starts from cash alone shows the full capital and no holdings', async () => {
  Object.assign(neon.state.tables, { holdings: [], executions: [], recommendations: [], risk_events: [] });
  const { elements: el } = await openHome();
  assert.match(el['home-status'].textContent, /נתונים חיים/);
  assert.match(el['home-headline'].textContent, /30,000/);
  assert.match(el['home-lines'].innerHTML, /אין כרגע מניות בתיק/);
  assert.equal(el['home-actions-title'].textContent, 'אין פעולות שממתינות לך');
});
