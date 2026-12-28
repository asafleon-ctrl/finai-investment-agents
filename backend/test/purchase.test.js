// The check before a purchase: each product rule, on fixed data and a fixed clock.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { usClose } from '../src/freshness.js';
import { checkPurchase } from '../src/purchase.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

const NOW = Date.parse('2026-12-29T15:00:00Z');
const CLOSE = usClose('2026-12-28');
const POLICY = { max_stock_pct: 50, max_sector_pct: 60, min_holdings: 1, max_holdings: 5, rationale: 'r' };
let tables;
beforeEach(() => {
  tables = structuredClone(TABLES);
  tables.recommendations = [{
    id: 5, stock_id: 9, scope: 'short', agent_d_decision: 'להמליץ', action: 'buy', user_status: 'אושר', replaces_id: null, is_synthetic: false,
    reference_price: '80.0000', proposed_quantity: 4, stocks: { ticker: 'NVDA', name: 'NVIDIA', market: 'US', currency: 'USD', sector: 'טכנולוגיה' }
  }];
  tables.diversification_policies = [{ status: 'אושר', policy: { ...POLICY } }];
  tables.cost_models[0].status = 'אושר';
  tables.fx_rates = [{ ...tables.fx_rates[0], rate: '4.0000', as_of: '2026-12-29T13:20:00Z' }];
  tables.prices = [7, 8, 9].map((id) => ({ ...tables.prices[0], stock_id: id, price: '100.0000', as_of: CLOSE }));
  tables.executions = [trade({})];
});
const trade = (over) => ({ recommendation_id: 1, side: 'buy', amount_ils: '3700.00', fee_ils: '2.96', fx_cost_ils: '5.55', executed_at: '2026-12-01T10:00:00Z', recommendations: { scope: 'short' }, ...over });
const query = async (table, params) => {
  const id = /^eq\.(\d+)$/.exec(params.stock_id ?? '')?.[1];
  return structuredClone(tables[table]).filter((r) => !id || r.stock_id === Number(id));
};
const check = (quantity = 4, now = NOW) => checkPurchase(query, { recommendation: 5, quantity }, now);
const codes = async (...args) => (await check(...args)).reasons.map((r) => r.code);

test('a purchase that breaks no rule is valid for 15 minutes', async () => {
  const c = await check();
  assert.deepEqual([c.valid, c.reasons], [true, []]);
  assert.deepEqual([c.checkedAt, c.validUntil], ['2026-12-29T15:00:00.000Z', '2026-12-29T15:15:00.000Z']);
  assert.deepEqual(c.amounts, { share: 400, value: 1600, fee: 2, conversion: 2.4, total: 1604.4, cashLeft: 14687.09, percent: 8 });
  assert.equal(c.cash, 16291.49);
  assert.deepEqual(c.price, { value: 100, currency: 'USD', asOf: CLOSE, source: 'Alpha Vantage', current: true });
  assert.equal(c.reference.changePct, 25);
  assert.deepEqual(c.warnings, []);
});

test('every blocking rule has its own reason, in Hebrew', async () => {
  const rec = (over) => () => Object.assign(tables.recommendations[0], over);
  const cases = {
    not_approved: rec({ user_status: 'ממתין' }),
    not_a_purchase: rec({ action: 'sell' }),
    sample: rec({ is_synthetic: true }),
    replaced: () => tables.recommendations.push({ ...tables.recommendations[0], id: 6, replaces_id: 5 }),
    already_bought: () => tables.executions.push(trade({ recommendation_id: 5 })),
    before_experiment: () => { tables.portfolios[0].experiment_start = '2026-12-29T15:00:01Z'; },
    after_experiment: () => { tables.portfolios[0].experiment_end = '2026-12-29T15:00:00Z'; },
    unavailable: () => { tables.app_users[0].availability = 'לא זמין'; },
    paused: () => { tables.scopes[0].status = 'paused'; },
    no_price: () => { tables.prices = tables.prices.filter((p) => p.stock_id !== 9); },
    old_price: () => { tables.prices[2].as_of = usClose('2026-12-24'); },
    no_rate: () => { tables.fx_rates = []; },
    old_rate: () => { tables.fx_rates[0].as_of = '2026-12-28T13:20:00Z'; },
    no_cost_model: () => { tables.cost_models = []; },
    cost_model_not_approved: () => { tables.cost_models[0].status = 'הצעה – ממתין לאישור'; },
    policy_not_approved: () => { tables.diversification_policies[0].status = 'נדחה'; },
    policy_unreadable: () => { tables.diversification_policies[0].policy = {}; },
    too_many_holdings: () => { tables.diversification_policies[0].policy.max_holdings = 2; }
  };
  const base = structuredClone(tables);
  for (const [code, change] of Object.entries(cases)) {
    tables = structuredClone(base);
    change();
    const c = await check();
    assert.equal(c.valid, false, code);
    assert.deepEqual(c.reasons.map((r) => r.code), [code]);
    assert.match(c.reasons[0].text, /[א-ת]/);
    assert.equal(c.reasons[0].quantity, false);
  }
});

test('invented prices and rates are never used', async () => {
  for (const row of [tables.prices[2], tables.fx_rates[0]]) Object.assign(row, { source: 'synthetic', fetched_at: null });
  const c = await check();
  assert.deepEqual([c.reasons.map((r) => r.code), c.price, c.amounts, c.maxQuantity], [['no_price', 'no_rate'], null, null, 0]);
});

test('cash and the stock limit depend on the quantity, and the largest allowed one is given', async () => {
  // 50% of 20,000 is 10,000: 25 shares of 400
  assert.deepEqual(await codes(25), []);
  assert.deepEqual(await codes(26), ['over_stock_limit']);
  assert.equal((await check()).maxQuantity, 25);
  assert.equal((await check(26)).reasons[0].quantity, true);
  // Shares that are already held count, in the same scope only.
  tables.holdings.push({ ...tables.holdings[0], stock_id: 9, quantity: 5 }, { ...tables.holdings[0], stock_id: 9, scope: 'medium', quantity: 7 });
  assert.equal((await check()).maxQuantity, 20);
  // 16,291.49 are free. 40 shares are 16,000 + 12.80 + 24.00.
  tables.holdings.splice(2);
  Object.assign(tables.diversification_policies[0].policy, { max_stock_pct: 99, max_sector_pct: 100 });
  assert.deepEqual([(await check()).maxQuantity, await codes(40), await codes(41)], [40, [], ['not_enough_cash']]);
  // The costs alone can be what does not fit.
  tables.executions = [trade({ amount_ils: '4000.00', fee_ils: 0, fx_cost_ils: 0 })];
  assert.deepEqual([(await check()).maxQuantity, await codes(40)], [39, ['not_enough_cash']]);
  // A sale returns cash, and a trade in the other scope takes none.
  tables.executions.push(trade({ side: 'sell', amount_ils: '100.00', fee_ils: 0, fx_cost_ils: 0 }), trade({ recommendations: { scope: 'medium' } }));
  assert.equal((await check()).cash, 16100);
  // Not even one share fits, so no other quantity can help.
  tables.executions = [trade({ amount_ils: '19700.00' })];
  const c = await check(1);
  assert.deepEqual([c.maxQuantity, c.reasons[0].code, c.reasons[0].quantity], [0, 'not_enough_cash', false]);
});

test('a 10% drop pauses purchases until a documented decision, and a 5% drop only warns', async () => {
  const event = { scope_id: 2, level: 10, resolved_at: null, resolution_note: null };
  tables.risk_events = [event];
  assert.deepEqual(await codes(), ['paused']);
  Object.assign(event, { resolved_at: '2026-12-20T10:00:00Z', resolution_note: ' ' });
  assert.deepEqual(await codes(), ['paused']);
  event.resolution_note = 'נבדק';
  assert.deepEqual(await codes(), []);
  Object.assign(event, { scope_id: 3, resolved_at: null }); // the other scope
  assert.deepEqual(await codes(), []);
  tables.risk_events = [];
  // Not stored anywhere yet, but today's prices show it: 10 * 100 * 4 = 4,000 against what was paid.
  tables.holdings[0].cost_ils = 6100;
  assert.deepEqual(await codes(), ['paused']);
  tables.holdings[0].cost_ils = 5100;
  const c = await check();
  assert.deepEqual([c.valid, c.warnings.some((w) => w.code === 'review')], [true, true]);
});

test('a holding without a current price leaves the risk unverified, and that is said even next to a stored status', async () => {
  tables.prices = tables.prices.filter((p) => p.stock_id !== 7);
  tables.scopes[1].status = 'review';
  const c = await check();
  assert.deepEqual([c.valid, c.warnings.map((w) => w.code)], [true, ['review', 'risk_unknown']]);
});

test('a stock in shekels needs no rate and pays no conversion', async () => {
  Object.assign(tables.recommendations[0].stocks, { ticker: 'TLV', market: 'IL', currency: 'ILS' });
  tables.fx_rates = [];
  const c = await check();
  // There is no price source for Israel yet, so no Israeli price counts as current.
  assert.deepEqual(c.reasons.map((r) => r.code), ['old_price']);
  assert.deepEqual([c.rate, c.amounts.conversion, c.amounts.total], [null, 0, 402]);
});

let neon, server, base;
before(async () => { neon = await startFakeNeon(); server = createApp(neon); base = await listen(server); });
after(() => { server.close(); neon.close(); });

test('the endpoint needs a user, refuses impossible input, and only reads', async () => {
  neon.state.tables = tables;
  neon.state.requests = [];
  const token = await neon.token();
  const post = async (body, headers = { Authorization: `Bearer ${token}` }) => {
    const res = await fetch(`${base}/api/purchase/check`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await post({ recommendation: 5, quantity: 1 }, {})).status, 401);
  for (const body of [{}, null, { recommendation: '5', quantity: 1 }, { recommendation: 5, quantity: 0 }, { recommendation: 5, quantity: 1.5 },
    { recommendation: 5, quantity: 1e9 }, { recommendation: '5,id.gt.0', quantity: 1 }]) {
    assert.deepEqual(await post(body), { status: 400, data: { error: 'bad_request' } });
  }
  assert.equal(neon.state.requests.length, 0);
  assert.deepEqual(await post({ recommendation: 77, quantity: 1 }), { status: 404, data: { error: 'recommendation_not_found' } });
  assert.equal((await post({ recommendation: 5, quantity: 4 })).data.recommendation, 5);
  assert.ok(neon.state.requests.every((r) => r.table && r.authorization === `Bearer ${token}`));
});

test('recording needs a user and a possible total, checks again, and never records what the check refuses', async () => {
  // The endpoint uses the real clock, so on this fixed data the check always finds a reason to refuse.
  neon.state.tables = { ...tables, app_users: [{ availability: 'לא זמין' }] };
  neon.state.requests = [];
  const token = await neon.token();
  const post = async (body, headers = { Authorization: `Bearer ${token}` }) => {
    const res = await fetch(`${base}/api/purchase`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const good = { recommendation: 5, quantity: 4, total: 1604.4 };
  assert.equal((await post(good, {})).status, 401);
  for (const over of [{ total: undefined }, { total: '1604.4' }, { total: 0 }, { total: -1 }, { total: null }, { quantity: 0 }, { recommendation: '5' }]) {
    assert.deepEqual(await post({ ...good, ...over }), { status: 400, data: { error: 'bad_request' } });
  }
  assert.equal(neon.state.requests.length, 0);
  assert.equal((await post({ ...good, recommendation: 77 })).status, 404);
  const { data } = await post(good);
  assert.deepEqual([data.recorded, data.check.valid], [false, false]);
  assert.ok(neon.state.requests.every((r) => r.table));
});

// 60% of the short capital of 20,000 is 12,000. A share of the bought stock is 400.
const other = (quantity, over = {}) => trade({ quantity, amount_ils: '100.00', fee_ils: '0', fx_cost_ils: '0',
  recommendations: { scope: 'short', stock_id: 7, is_synthetic: false, stocks: { ticker: 'AAA', market: 'US', currency: 'USD', sector: 'טכנולוגיה', ...over } } });

test('the sector limit counts the current value of the real trades of the sector', async () => {
  tables.executions = [other(26)]; // 10,400, and 1,600 more: exactly 12,000
  assert.deepEqual([(await check()).valid, (await check()).maxQuantity], [true, 4]);
  const c = await check(5);
  assert.deepEqual(c.reasons.map((r) => [r.code, r.quantity]), [['over_sector_limit', true]]);
  assert.match(c.reasons[0].text, /62\.0%/);

  tables.executions = [other(30, { sector: 'אנרגיה' })];
  assert.equal((await check()).valid, true);
  tables.executions = [{ ...other(30), recommendations: { ...other(30).recommendations, is_synthetic: true } }];
  assert.equal((await check()).valid, true);
});

test('a missing sector or price of a held stock blocks, because the limit cannot be verified', async () => {
  tables.executions = [other(1, { sector: null })];
  assert.deepEqual(await codes(), ['no_sector']);
  tables.executions = [other(1)];
  tables.prices[0].as_of = usClose('2026-12-24');
  assert.ok((await codes()).includes('no_sector_price'));
  tables.executions = [];
  tables.recommendations[0].stocks.sector = null;
  assert.deepEqual(await codes(), ['no_sector']);
});
