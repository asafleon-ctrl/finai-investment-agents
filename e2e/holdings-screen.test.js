// Runs the holdings screen's real scripts against both servers and a (fake) Neon, with a minimal stand-in for the page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/05-holdings.html', import.meta.url), 'utf8');
let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => Object.assign(neon.state, { tables: structuredClone(TABLES), failTable: null }));
after(() => { frontend.close(); backend.close(); neon.close(); });

async function openHoldings() {
  const elements = {};
  const element = () => ({ textContent: '', innerHTML: '', className: '', classList: { add() {}, replace() {} }, addEventListener() {}, closest: () => ({ querySelector: () => null }) });
  for (const [, id] of page.matchAll(/\bid="(live-[\w-]+)"/g)) elements[id] = element();
  let start;
  const document = {
    getElementById: (id) => elements[id] ?? null, querySelector: (s) => elements[s.slice(1)] ?? null,
    querySelectorAll: () => [], addEventListener: (_, fn) => { start = fn; }
  };
  const token = await neon.token();
  const window = { FinAIAuth: { getJwt: async () => token, clearTokens() {} } };
  const context = vm.createContext({ window, document, Intl, console: { error() {} }, fetch: (path, opts) => fetch(base + path, opts) });
  for (const file of ['finai-data.js', 'holdings-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  start();
  while (elements['live-status'].textContent.startsWith('טוען')) await new Promise((r) => setTimeout(r, 5));
  return elements;
}

test('the page has no sample prices or values of its own', () => {
  for (const sample of ['31,420', '23,500', '6,240', '3.71', '184.20', 'AUDIT-NVMI', 'מקס׳ 20%']) assert.ok(!page.includes(sample), sample);
});

test('the value comes from real prices, with their source', async () => {
  const el = await openHoldings();
  assert.match(el['live-total'].textContent, /30,360/);
  assert.match(el['live-holdings-body'].innerHTML, /Alpha Vantage/);
});

test('a missing price is shown as missing and never counted as 0', async () => {
  neon.state.tables.prices = neon.state.tables.prices.filter((p) => p.stock_id !== 8);
  const el = await openHoldings();
  for (const id of ['live-total', 'live-equity', 'live-pnl']) assert.equal(el[id].textContent, 'לא ניתן להערכה', id);
  assert.match(el['live-holdings-body'].innerHTML, /מחיר חסר/);
  assert.match(el['live-status'].textContent, /חסר מחיר או שער: BBB/);
});

test('a failed load shows no numbers', async () => {
  neon.state.failTable = 'holdings';
  const el = await openHoldings();
  assert.match(el['live-status'].textContent, /לא ניתן לטעון/);
  assert.equal(el['live-total'].textContent, '—');
  assert.equal(el['live-holdings-body'].textContent, '');
});

test('an empty portfolio is all cash, and nothing is reported as missing', async () => {
  Object.assign(neon.state.tables, { holdings: [], executions: [], recommendations: [] });
  const el = await openHoldings();
  for (const id of ['live-total', 'live-cash']) assert.match(el[id].textContent, /30,000/, id);
  assert.doesNotMatch(el['live-status'].textContent, /חסר/);
  assert.equal(el['live-positions'].textContent, '0 פוזיציות פעילות');
});
