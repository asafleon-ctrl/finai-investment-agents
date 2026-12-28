// Runs the execution screen's real scripts against both servers and a (fake) Neon.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { lastUsSession, usClose } from '../backend/src/freshness.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/04-simulated-execution.html', import.meta.url), 'utf8');
const APPROVED = { ...TABLES.recommendations[0], id: 9, stock_id: 9, replaces_id: null, is_synthetic: false, reference_price: 80, agent_d_decision: 'להמליץ', action: 'buy', user_status: 'אושר', proposed_quantity: 4, proposed_amount_ils: 1400, stocks: { ticker: 'NVDA', name: 'NVIDIA', exchange: 'NASDAQ', market: 'US', currency: 'USD' } };
const POLICY = { max_stock_pct: 50, max_sector_pct: 60, min_holdings: 1, max_holdings: 5, rationale: 'r' };
const DAY = 86_400_000;

/** A portfolio that may buy: everything is approved, and the prices are the latest there are. */
function ready() {
  const now = Date.now();
  const tables = { ...structuredClone(TABLES), recommendations: [structuredClone(APPROVED)] };
  tables.portfolios[0].experiment_end = new Date(now + DAY).toISOString();
  tables.diversification_policies = [{ status: 'אושר', policy: POLICY }];
  tables.cost_models[0].status = 'אושר';
  tables.fx_rates[0] = { ...tables.fx_rates[0], rate: 4, as_of: new Date(now).toISOString(), fetched_at: new Date(now).toISOString() };
  tables.prices = [7, 8, 9].map((id) => ({ ...tables.prices[0], stock_id: id, price: 100, as_of: usClose(lastUsSession(now)) }));
  tables.executions = [{ recommendation_id: 1, side: 'buy', amount_ils: 3700, fee_ils: 0, fx_cost_ils: 0, executed_at: '2026-12-01T10:00:00Z', recommendations: { scope: 'short' } }];
  return tables;
}
let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => Object.assign(neon.state, { requests: [], failTable: null, tables: ready() }));
after(() => { frontend.close(); backend.close(); neon.close(); });

async function until(done) {
  for (let i = 0; !done(); i++) {
    if (i > 400) throw new Error('the screen did not finish');
    await new Promise((r) => setTimeout(r, 5));
  }
}
const settle = (el) => until(() => !/^בודק/.test(el['exec-blocked'].textContent) && !/^בודק/.test(el['exec-check'].textContent));
const checks = () => neon.state.requests.filter((r) => r.table === 'cost_models' && r.params.select.startsWith('fee_rate')).length;

async function open(hash = '', clock = {}) {
  const el = {};
  for (const [, attrs, id] of page.matchAll(/<\w+\b([^>]*\bid="(exec-[\w-]+)"[^>]*)>/g)) {
    el[id] = { textContent: '', innerHTML: '', value: '', disabled: false, hidden: /\shidden\b/.test(attrs), addEventListener: (_, fn) => { el[id].fire = fn; } };
  }
  let start;
  const token = await neon.token();
  const context = vm.createContext({
    window: { FinAIAuth: { getJwt: async () => token, clearTokens() {} }, location: { hash }, addEventListener() {} },
    document: { getElementById: (id) => el[id] ?? null, addEventListener: (_, fn) => { start = fn; } },
    // The 15 minutes of a check are not waited for: the test fires them itself.
    setTimeout: (fn, ms) => { if (ms > 60_000) { clock.expire = fn; clock.ms = ms; return 0; } return setTimeout(fn, 0); }, clearTimeout,
    Intl, console: { error() {} }, fetch: (path, opts) => fetch(base + path, opts)
  });
  for (const file of ['finai-data.js', 'execution-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  start();
  while (el['exec-status'].textContent.startsWith('טוען')) await new Promise((r) => setTimeout(r, 5));
  await settle(el);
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

test('the amounts come from the server\'s check, a new quantity is checked again, and pressing buy records nothing', async () => {
  const el = await open('#buy-9');
  // 4 shares * $100 * 4 = 1,600, + the minimum commission of 2 + 0.15% conversion
  assert.equal(el['exec-qty'].textContent, '4');
  assert.match(el['exec-fee'].textContent, /2\.00/);
  assert.match(el['exec-conversion'].textContent, /2\.40/);
  assert.match(el['exec-total'].textContent, /1,604\.40/);
  assert.match(el['exec-left'].textContent, /14,695\.60/);
  assert.equal(el['exec-share'].textContent, '8.0%');
  assert.match(el['exec-price-date'].textContent, /\$100\.00.*Alpha Vantage.*4\.0000.*בנק ישראל/);
  assert.match(el['exec-change'].textContent, /25\.00%/);
  assert.match(el['exec-check'].textContent, /הבדיקה תקינה/);
  assert.match(el['exec-warnings'].textContent, /הענף/);
  assert.equal(el['exec-buy'].disabled, false);

  const before = checks();
  el['exec-plus'].fire();
  assert.deepEqual([el['exec-qty'].textContent, el['exec-buy'].disabled], ['5', true]);
  await settle(el);
  assert.deepEqual([checks() - before, el['exec-buy'].disabled], [1, false]);
  assert.match(el['exec-total'].textContent, /2,005\.00/);

  el['exec-money'].value = '1000';
  el['exec-money'].fire();
  await settle(el);
  assert.equal(el['exec-qty'].textContent, '2');
  el['exec-max'].fire();
  await settle(el);
  // 50% of 20,000 at 400 a share
  assert.deepEqual([el['exec-qty'].textContent, el['exec-plus'].disabled, el['exec-buy'].disabled], ['25', true, false]);
  el['exec-buy'].fire();
  assert.match(el['exec-result'].textContent, /שום דבר לא נקנה/);
  assert.ok(neon.state.requests.every((r) => !r.rpc || r.rpc === 'is_agent_operator'));
});

test('a check is good for 15 minutes, and then a new one is needed', async () => {
  const clock = {};
  const el = await open('#buy-9', clock);
  assert.equal(clock.ms, 15 * 60_000);
  clock.expire();
  assert.deepEqual([el['exec-buy'].disabled, el['exec-recheck'].hidden], [true, false]);
  assert.match(el['exec-check'].textContent, /לא תקפה/);
  el['exec-buy'].fire();
  assert.equal(el['exec-result'].textContent, '');
  await el['exec-recheck'].fire();
  assert.deepEqual([el['exec-buy'].disabled, el['exec-recheck'].hidden], [false, true]);
});

test('a recommended quantity that is too large is lowered and checked again', async () => {
  neon.state.tables.recommendations[0].proposed_quantity = 400;
  const el = await open('#buy-9');
  assert.deepEqual([el['exec-qty'].textContent, el['exec-buy'].disabled], ['25', false]);
  assert.match(el['exec-hint'].textContent, /הוקטנה/);
});

test('every reason that blocks buying is explained, with no form and no numbers to act on', async () => {
  neon.state.tables.scopes.find((s) => s.scope === 'short').status = 'paused';
  neon.state.tables.app_users[0].availability = 'לא זמין';
  neon.state.tables.diversification_policies[0].status = 'הצעה – ממתין לאישור';
  neon.state.tables.prices = neon.state.tables.prices.filter((p) => p.stock_id !== 9);
  const el = await open('#buy-9');
  for (const reason of [/מושהות/, /זמינות/, /מדיניות הפיזור עדיין לא אושרה/, /אין מחיר ל-NVDA/]) assert.match(el['exec-blocked'].textContent, reason);
  assert.deepEqual([el['exec-form'].hidden, el['exec-buy'].disabled, el['exec-recheck'].hidden], [true, true, false]);
});

test('a check that fails blocks buying and says so', async () => {
  const el = await open('#buy-9');
  neon.state.failTable = 'risk_events';
  el['exec-plus'].fire();
  await settle(el);
  while (!el['exec-form'].hidden) await new Promise((r) => setTimeout(r, 5));
  assert.match(el['exec-blocked'].textContent, /הבדיקה לא הצליחה/);
  assert.equal(el['exec-buy'].disabled, true);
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
