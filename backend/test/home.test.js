import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { getHome } from '../src/home.js';
import { getHoldings } from '../src/holdings.js';
import { TABLES } from './fake-neon.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
let tables;
beforeEach(() => { tables = structuredClone(TABLES); });

const query = async (table, params) => {
  const id = /^eq\.(\d+)$/.exec(params.stock_id ?? '')?.[1];
  return structuredClone(tables[table]).filter((r) => !id || r.stock_id === Number(id));
};
const home = () => getHome(query, NOW);
const unit = (data, scope) => data.units.find((u) => u.scope === scope);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} is not ${expected}`);
const rec = (over) => ({ ...TABLES.recommendations[0], agent_d_decision: 'להמליץ', ...over });
const trade = (over) => ({ recommendation_id: 1, fee_ils: 0, fx_cost_ils: 0, executed_at: '2026-12-01T10:00:00Z', recommendations: { scope: 'short' }, ...over });

test('trade costs leave the cash once, in their own scope, from the moment of the trade', async () => {
  tables.executions = [trade({ fee_ils: '2.96', fx_cost_ils: '5.55' })];
  const data = await home();
  near(unit(data, 'short').cash, 20000 - 3700 - 8.51);
  near(unit(data, 'short').costs, 8.51);
  near(unit(data, 'short').value, 20370 - 8.51);
  near(unit(data, 'medium').cash, 9750);
  near(unit(data, 'total').value, 30360 - 8.51);
  near(data.history.at(-1).value, 30360 - 8.51);
  near(data.history.find((p) => p.at === '2026-11-01T10:00:00.000Z').value, 30000); // before the trade
  assert.deepEqual(data.costModel, { feeRate: 0.0008, feeMin: 2, fxCostRate: 0.0015, status: 'הצעה – ממתין לאישור' });
});

test('values are cash plus positions in ILS, and the scopes add up to the total', async () => {
  const data = await home();
  // short: 20,000 - 3,700 + 10 * 110 * 3.7; medium: 10,000 - 250 + 5 * 48
  near(unit(data, 'short').value, 20370);
  near(unit(data, 'medium').value, 9990);
  near(unit(data, 'total').value, 30360);
  near(unit(data, 'medium').drawdown, 10);
  assert.equal(unit(data, 'short').drawdown, 0);
  assert.equal(data.pricesAsOf, '2026-11-01T10:00:00Z');
});

test('a missing price or exchange rate makes the value unknown, never lower', async () => {
  tables.prices = tables.prices.filter((p) => p.stock_id !== 8);
  let data = await home();
  assert.deepEqual([unit(data, 'medium').value, unit(data, 'total').value, unit(data, 'total').drawdown], [null, null, null]);
  near(unit(data, 'short').value, 20370);
  tables.fx_rates = [];
  data = await home();
  assert.equal(unit(data, 'short').value, null);
});

test('5% opens a review, 10% pauses, measured from the initial capital', async () => {
  const statusAt = async (costIls) => {
    tables.holdings[0].cost_ils = costIls; // value = 20,000 - cost + 4,070
    return unit(await home(), 'short').status;
  };
  assert.equal(await statusAt(5069), 'active');
  assert.equal(await statusAt(5071), 'review');
  assert.equal(await statusAt(6071), 'paused');
});

test('a price recovery does not lift a stored pause', async () => {
  tables.scopes.find((s) => s.scope === 'short').status = 'paused';
  const short = unit(await home(), 'short');
  assert.equal(short.drawdown, 0);
  assert.equal(short.status, 'paused');
});

test('history starts at the initial capital and counts each holding only from its purchase', async () => {
  tables.holdings[1].opened_at = '2026-10-20T10:00:00Z';
  tables.prices.push({ ...TABLES.prices[0], price: 100, as_of: '2026-11-01T10:00:00Z' });
  const { history } = await home();
  assert.deepEqual(history[0], { at: '2026-10-01T07:00:00Z', value: 30000 });
  near(history[1].value, 29990); // only the medium holding existed on 1.11
  near(history.at(-1).value, 30360);
});

test('recommendations are sorted by what the user can still do', async () => {
  const later = '2026-12-10T12:30:00Z', earlier = '2026-12-10T11:00:00Z';
  tables.recommendations = [
    rec({ id: 1, user_status: 'ממתין', response_window_ends: later }),
    rec({ id: 2, user_status: 'ממתין', response_window_ends: earlier }),
    rec({ id: 3, user_status: 'אושר' }),
    rec({ id: 4, user_status: 'אושר' }),
    rec({ id: 5, user_status: 'נדחה' }),
    rec({ id: 6, user_status: 'פג תוקף', agent_d_decision: 'לפסול' })
  ];
  tables.executions = [trade({ recommendation_id: 4 })];
  const data = await home();
  const ids = (key) => data[key].map((r) => r.id);
  assert.deepEqual([ids('toDecide'), ids('missed'), ids('toExecute')], [[1], [2], [3]]);
  assert.deepEqual(data.decisions, { recommend: 5, follow: 0, reject: 1 });
});

test('each held stock carries its change since it was bought, and a gap is never 0', async () => {
  const [alpha, beta] = (await home()).holdings;
  near(alpha.value, 4070);
  near(alpha.series.at(-1).pct, 0.1);
  assert.deepEqual(alpha.series[0], { at: '2026-12-01T10:00:00Z', pct: 0 });
  assert.equal(beta.series.length, 1); // its only price is older than the purchase
  tables.fx_rates = [];
  const [unknown] = (await home()).holdings;
  assert.deepEqual([unknown.value, unknown.series.length], [null, 1]);
});

test('open risk reviews name their scope', async () => {
  tables.risk_events = [{ scope_id: 2, level: 5, drawdown_ils: 1020, triggered_at: '2026-11-27T17:00:00Z', action: 'a' }];
  assert.deepEqual((await home()).riskReviews, [{ scope: 'short', level: 5, drawdown_ils: 1020, triggered_at: '2026-11-27T17:00:00Z', action: 'a' }]);
});

test('an empty database is a valid answer', async () => {
  for (const key of Object.keys(tables)) tables[key] = [];
  const data = await home();
  assert.deepEqual([data.units, data.history, data.fx, data.latestRecommendation, data.user, data.costModel], [[], [], null, null, null, null]);
});

const invented = { as_of: '2026-12-10T11:00:00Z', source: 'synthetic', fetched_at: null };

test('invented prices and rates are never used, even when they are newer', async () => {
  tables.prices.push({ stock_id: 7, price: 999, ...invented });
  tables.fx_rates.push({ rate: 9, ...invented });
  const data = await home();
  near(unit(data, 'short').value, 20370);
  assert.equal(data.fx.rate, 3.7);
  const holdings = await getHoldings(query, NOW);
  assert.deepEqual([holdings.prices.map((p) => p.price), holdings.fx.rate], [[110, 48], 3.7]);
});

test('with only invented data everything is missing', async () => {
  tables.prices = [{ stock_id: 7, price: 999, ...invented }, { stock_id: 8, price: 999, ...invented }];
  tables.fx_rates = [{ rate: 9, ...invented }];
  const data = await home();
  const total = unit(data, 'total');
  assert.deepEqual([total.value, total.positions, total.drawdown, total.status, total.missing], [null, null, null, 'unknown', ['AAA', 'BBB']]);
  assert.deepEqual([data.pricesAsOf, data.fx, data.holdings.map((h) => h.value)], [null, null, [null, null]]);
  const holdings = await getHoldings(query, NOW);
  assert.deepEqual([holdings.prices, holdings.fx], [[], null]);
});

test('an old price is shown with a reservation, and proves no threshold either way', async () => {
  let data = await home(); // Beta's price is from November
  assert.deepEqual([unit(data, 'medium').stale, unit(data, 'medium').status, unit(data, 'total').status], [true, 'unknown', 'unknown']);
  assert.deepEqual([unit(data, 'short').stale, unit(data, 'short').status], [false, 'active']);
  assert.deepEqual(data.holdings.map((h) => h.stale), [false, true]);
  tables.prices[1].price = 1; // a huge fall, but by an old price
  data = await home();
  assert.equal(unit(data, 'medium').status, 'unknown');
  tables.scopes.find((s) => s.scope === 'medium').status = 'paused';
  assert.equal(unit(await home(), 'medium').status, 'paused');
});

test('each price carries its source and the time it was fetched', async () => {
  const [alpha] = (await home()).holdings;
  assert.deepEqual([alpha.priceAsOf, alpha.priceSource, alpha.priceFetchedAt], ['2026-12-10T10:00:00Z', 'Alpha Vantage', '2026-12-10T10:05:00Z']);
});
