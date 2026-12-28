import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { calculateSnapshot, getSnapshot } from '../src/snapshot.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

const CUTOFF = '2026-12-31T22:00:00+00:00';
const PRICE = { source: 'Alpha Vantage', fetched_at: '2026-12-31T21:30:00Z', as_of: '2026-12-31T21:00:00Z' };
const FX = { source: 'בנק ישראל', fetched_at: '2026-12-31T21:30:00Z', as_of: '2026-12-31T13:15:00Z' };
const trade = (id, side, quantity, price, amount_ils, extra = {}) => ({
  id, recommendation_id: id, scope: 'short', stock_id: 2, side, quantity, price, fx_rate: 3.5, amount_ils, fee_ils: 2,
  fx_cost_ils: 1, executed_at: `2026-12-30T1${id}:00:00+00:00`, ...extra
});
const UNIT = (scope, initial_capital, review_threshold, pause_threshold) => ({ scope, initial_capital, review_threshold, pause_threshold, status: 'active' });
const inputs = (change = {}) => ({
  as_of: CUTOFF,
  portfolio: { initial_capital: 30000, experiment_start: '2026-12-29T14:30:00+00:00', experiment_end: CUTOFF },
  scopes: [UNIT('total', 30000, 1500, 3000), UNIT('short', 20000, 1000, 2000), UNIT('medium', 10000, 500, 1000)],
  executions: [trade(1, 'buy', 10, 100, 3500)],
  stocks: [{ id: 2, ticker: 'BBB', name: 'Beta', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
    { id: 1, ticker: 'ILA', name: 'Aleph', market: 'IL', exchange: 'TASE', currency: 'ILS' }],
  prices: [{ stock_id: 2, price: 110, ...PRICE }],
  fx_rates: [{ rate: 3.6, ...FX }],
  risk_events: [],
  ...change
});
const unit = (report, scope) => report.units.find((u) => u.scope === scope);

test('value, cash and profit come from the trades and the closing price, without selling costs', () => {
  const report = calculateSnapshot(inputs());
  const total = unit(report, 'total');
  assert.deepEqual([total.cash, total.positionsValue, total.value, total.pnl, total.unrealized, total.realized, total.fees, total.fxCosts],
    [26497, 3960, 30457, 457, 460, 0, 2, 1]);
  assert.equal(unit(report, 'medium').value, 10000);
  assert.deepEqual([report.final, report.incomplete], [true, []]);
  assert.deepEqual([report.holdings[0].avgCost, report.holdings[0].value, report.holdings[0].current], [100, 3960, true]);
});

test('a sale is realized profit by average cost, and the parts add up to the total', () => {
  const report = calculateSnapshot(inputs({ executions: [trade(1, 'buy', 10, 100, 3500), trade(2, 'sell', 4, 120, 1680)] }));
  const total = unit(report, 'total');
  assert.deepEqual([total.realized, total.unrealized, total.fees, total.fxCosts], [280, 276, 4, 2]);
  assert.equal(total.value, 30000 - 3500 + 1680 - 6 + 2376);
  assert.equal(total.pnl, total.realized + total.unrealized - total.fees - total.fxCosts);
  assert.equal(report.holdings[0].quantity, 6);
});

test('a position that was sold in full needs no price', () => {
  const report = calculateSnapshot(inputs({ executions: [trade(1, 'buy', 10, 100, 3500), trade(2, 'sell', 10, 100, 3500)], prices: [] }));
  assert.deepEqual([report.holdings, report.final, unit(report, 'total').value], [[], true, 29994]);
});

test('a missing price is shown as missing, never as 0, and the snapshot is not final', () => {
  // A Tel Aviv stock has no price source yet, and an invented price does not count.
  const report = calculateSnapshot(inputs({
    executions: [trade(1, 'buy', 10, 100, 3500), trade(2, 'buy', 5, 80, 400, { stock_id: 1, scope: 'medium', fx_rate: 1, fx_cost_ils: 0 })],
    prices: [{ stock_id: 2, price: 110, ...PRICE }, { stock_id: 1, price: 90, source: 'synthetic', as_of: PRICE.as_of }]
  }));
  assert.equal(report.final, false);
  assert.deepEqual(report.incomplete, [{ ticker: 'ILA', reason: 'missing_price' }]);
  const tase = report.holdings.find((h) => h.ticker === 'ILA');
  assert.deepEqual([tase.price, tase.value, tase.pnl, tase.cost, tase.rate], [null, null, null, 400, null]);
  for (const scope of ['total', 'medium']) {
    const u = unit(report, scope);
    assert.deepEqual([u.value, u.pnl, u.pnlPct, u.positionsValue, u.unrealized, u.drawdown, u.status], [null, null, null, null, null, null, 'unknown'], scope);
    assert.equal(typeof u.cash, 'number');
  }
  assert.equal(unit(report, 'short').value, 20457);
});

test('a price or rate that is not of the last day is shown with a reservation, and is not final', () => {
  const oldPrice = calculateSnapshot(inputs({ prices: [{ stock_id: 2, price: 110, ...PRICE, as_of: '2026-12-30T21:00:00Z' }] }));
  assert.deepEqual(oldPrice.incomplete, [{ ticker: 'BBB', reason: 'stale_price' }]);
  assert.deepEqual([oldPrice.final, oldPrice.holdings[0].current, unit(oldPrice, 'total').value, unit(oldPrice, 'total').status], [false, false, 30457, 'unknown']);
  const oldRate = calculateSnapshot(inputs({ fx_rates: [{ rate: 3.6, ...FX, as_of: '2026-12-30T13:15:00Z', fetched_at: '2026-12-30T13:20:00Z' }] }));
  assert.deepEqual(oldRate.incomplete, [{ ticker: 'BBB', reason: 'stale_rate' }]);
  const noRate = calculateSnapshot(inputs({ fx_rates: [] }));
  assert.deepEqual([noRate.incomplete, unit(noRate, 'total').value], [[{ ticker: 'BBB', reason: 'missing_rate' }], null]);
});

test('nothing is final before the cutoff, and an experiment without trades is final after it', () => {
  assert.equal(calculateSnapshot(inputs({ as_of: '2026-12-31T21:59:59+00:00' })).final, false);
  const empty = calculateSnapshot(inputs({ executions: [], stocks: [], prices: [], fx_rates: [] }));
  assert.deepEqual([empty.final, unit(empty, 'total').value, unit(empty, 'total').pnl], [true, 30000, 0]);
});

const stale = () => inputs({ prices: [] });
const saved = (version, data) => ({ version, taken_at: '2027-01-01T08:00:00Z', inputs: data });
const read = (rows, operator = true, now = Date.parse('2027-01-02T00:00:00Z')) => {
  const rpc = async (name) => name === 'is_agent_operator' ? operator : inputs();
  return getSnapshot(async () => rows, rpc, now);
};

test('the first final version is the snapshot, and without one the latest', async () => {
  const final = await read([saved(1, stale()), saved(2, inputs()), saved(3, inputs({ prices: [{ stock_id: 2, price: 999, ...PRICE }] }))]);
  assert.deepEqual([final.state, final.version, final.final, final.canSave], ['saved', 2, true, false]);
  const open = await read([saved(1, stale()), saved(2, stale())]);
  assert.deepEqual([open.version, open.final, open.canSave], [2, false, true]);
});

test('without a saved version it is a preview, and only an operator may save after the cutoff', async () => {
  const early = await read([], true, Date.parse('2026-12-31T21:00:00Z'));
  assert.deepEqual([early.state, early.canSave], ['before', false]);
  assert.deepEqual([(await read([])).state, (await read([])).canSave, (await read([], false)).canSave], ['preview', true, false]);
});

let neon, backend, base, auth;
before(async () => {
  neon = await startFakeNeon();
  backend = createApp(neon);
  base = await listen(backend);
  auth = { Authorization: `Bearer ${await neon.token()}` };
});
beforeEach(() => Object.assign(neon.state, {
  tables: { ...structuredClone(TABLES), experiment_snapshots: [] }, requests: [], failTable: null,
  rpc: { is_agent_operator: true, experiment_inputs: inputs(), save_experiment_snapshot: 1 }
}));
after(() => { backend.close(); neon.close(); });
const call = async (method, body) => {
  const res = await fetch(`${base}/api/snapshot`, { method, headers: auth, body });
  return [res.status, await res.json()];
};
const savedCalls = () => neon.state.requests.filter((r) => r.rpc === 'save_experiment_snapshot');

test('saving sends nothing of the request to the database', async () => {
  assert.deepEqual(await call('POST', JSON.stringify({ inputs: { forged: true }, value: 1 })), [202, { version: 1 }]);
  assert.deepEqual(savedCalls().map((r) => r.args), [{}]);
});

test('saving is refused to other users, after a final version, and before the cutoff', async () => {
  neon.state.rpc.is_agent_operator = false;
  assert.deepEqual(await call('POST'), [403, { error: 'not_operator' }]);
  neon.state.rpc.is_agent_operator = true;
  neon.state.tables.experiment_snapshots = [saved(1, inputs())];
  assert.deepEqual(await call('POST'), [409, { error: 'already_final' }]);
  assert.equal(savedCalls().length, 0);
  neon.state.tables.experiment_snapshots = [];
  neon.state.rpc.save_experiment_snapshot = new Error('experiment_not_over');
  assert.deepEqual(await call('POST'), [409, { error: 'experiment_not_over' }]);
});

test('before migration 0012 the report fails, and no preview is made up', async () => {
  delete neon.state.tables.experiment_snapshots;
  assert.deepEqual(await call('GET'), [502, { error: 'data_unavailable' }]);
});
