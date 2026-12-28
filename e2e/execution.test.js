// Runs the execution screen's real scripts against both servers and a (fake) Neon.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/04-simulated-execution.html', import.meta.url), 'utf8');
const APPROVED = { ...TABLES.recommendations[0], id: 9, agent_d_decision: 'להמליץ', action: 'buy', user_status: 'אושר', proposed_quantity: 4, proposed_amount_ils: 1400, stocks: { ticker: 'NVDA', name: 'NVIDIA', exchange: 'NASDAQ', currency: 'USD' } };
let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => Object.assign(neon.state, { requests: [], failTable: null, tables: { ...structuredClone(TABLES), recommendations: [structuredClone(APPROVED)] } }));
after(() => { frontend.close(); backend.close(); neon.close(); });

async function open(hash = '') {
  const el = {};
  for (const [, attrs, id] of page.matchAll(/<\w+\b([^>]*\bid="(exec-[\w-]+)"[^>]*)>/g)) {
    el[id] = { textContent: '', innerHTML: '', value: '', disabled: false, hidden: /\shidden\b/.test(attrs), addEventListener: (_, fn) => { el[id].fire = fn; } };
  }
  let start;
  const token = await neon.token();
  const context = vm.createContext({
    window: { FinAIAuth: { getJwt: async () => token, clearTokens() {} }, location: { hash }, addEventListener() {} },
    document: { getElementById: (id) => el[id] ?? null, addEventListener: (_, fn) => { start = fn; } },
    Intl, console: { error() {} }, fetch: (path, opts) => fetch(base + path, opts)
  });
  for (const file of ['finai-data.js', 'execution-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  start();
  while (el['exec-status'].textContent.startsWith('טוען')) await new Promise((r) => setTimeout(r, 5));
  return el;
}

test('the page has no sample numbers of its own', () => {
  assert.match(page, /finai-data\.js" defer[\s\S]*execution-live\.js" defer/);
  for (const sample of ['31,420', '6,240', '684.50', '2,740', 'REC-26', 'NICE', 'נייס']) assert.ok(!page.includes(sample), sample);
});

test('the lists show what was approved and what is already held', async () => {
  const el = await open();
  assert.match(el['exec-approved'].innerHTML, /NVIDIA[\s\S]*href="#buy-9"/);
  assert.match(el['exec-bought'].innerHTML, /Alpha[\s\S]*Beta/);
  assert.deepEqual([el['exec-lists'].hidden, el['exec-view'].hidden], [false, true]);
});

test('the quantity can be changed, and pressing buy records nothing', async () => {
  const el = await open('#buy-9');
  assert.equal(el['exec-qty'].textContent, '4');
  // 1,400 + the minimum commission of 2 + 0.15% conversion
  assert.match(el['exec-fee'].textContent, /2\.00/);
  assert.match(el['exec-conversion'].textContent, /2\.10/);
  assert.match(el['exec-total'].textContent, /1,404\.10/);
  assert.match(el['exec-costs'].textContent, /ממתין לאישור/);
  el['exec-plus'].fire();
  assert.equal(el['exec-qty'].textContent, '5');
  el['exec-money'].value = '750';
  el['exec-money'].fire();
  assert.equal(el['exec-qty'].textContent, '2');
  el['exec-max'].fire();
  assert.ok(el['exec-plus'].disabled);
  el['exec-buy'].fire();
  assert.match(el['exec-result'].textContent, /שום דבר לא נקנה/);
  assert.ok(!neon.state.requests.some((r) => (r.rpc && r.rpc !== 'is_agent_operator') || r.table === 'executions' && r.method === 'POST'));
});

test('a stock in shekels has no conversion cost, and without a cost model nothing can be bought', async () => {
  neon.state.tables.recommendations[0].stocks.currency = 'ILS';
  let el = await open('#buy-9');
  assert.match(el['exec-total'].textContent, /1,402\.00/);
  neon.state.tables.cost_models = [];
  el = await open('#buy-9');
  assert.match(el['exec-blocked'].textContent, /מודל עלויות/);
  assert.ok(el['exec-form'].hidden);
});

test('a pause or being unavailable blocks buying', async () => {
  neon.state.tables.scopes.find((s) => s.scope === 'short').status = 'paused';
  let el = await open('#buy-9');
  assert.match(el['exec-blocked'].textContent, /מושהות/);
  assert.ok(el['exec-form'].hidden);
  neon.state.tables.scopes.find((s) => s.scope === 'short').status = 'active';
  neon.state.tables.app_users[0].availability = 'לא זמין';
  el = await open('#buy-9');
  assert.match(el['exec-blocked'].textContent, /לא זמין/);
});

test('database text is escaped, and a failed load shows no numbers', async () => {
  Object.assign(neon.state.tables.recommendations[0].stocks, { name: '<img src=x>' });
  let el = await open();
  assert.ok(!el['exec-approved'].innerHTML.includes('<img'));
  neon.state.failTable = 'scopes';
  el = await open();
  assert.match(el['exec-status'].textContent, /לא ניתן לטעון/);
  assert.deepEqual([el['exec-lists'].hidden, el['exec-view'].hidden, el['exec-retry'].hidden], [true, true, false]);
});
