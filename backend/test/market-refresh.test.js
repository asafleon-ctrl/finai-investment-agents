// Reading real prices into the database, against fake price sources and a fake Neon.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { lastUsSession, usClose } from '../src/freshness.js';
import { createMarket } from '../src/market.js';
import { refreshMarket } from '../src/market-refresh.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

const NOW = Date.parse('2026-12-29T14:30:00Z');
const SERIES = { '2026-12-29': '999', '2026-12-28': '110', '2026-12-24': '108', '2026-11-30': '90' };
const outside = { calls: [], series: SERIES };
let neon, world, url, server, base;

before(async () => {
  neon = await startFakeNeon();
  world = createServer((req, res) => {
    outside.calls.push(req.url.split('?')[0]);
    const data = req.url.startsWith('/fx') ? { currentExchangeRate: 3.327, lastUpdate: '2026-12-28T13:20:00Z' }
      : outside.series ? { 'Time Series (Daily)': Object.fromEntries(Object.entries(outside.series).map(([d, c]) => [d, { '4. close': c }])) }
        : { Information: 'limit' };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  });
  url = await listen(world);
  server = createApp({ ...neon, agents: { ask: null, market: market() } });
  base = await listen(server);
});
beforeEach(() => {
  Object.assign(neon.state, { tables: structuredClone(TABLES), requests: [], rpc: { is_agent_operator: true } });
  Object.assign(outside, { calls: [], series: SERIES });
});
after(() => { server.close(); world.close(); neon.close(); });

const market = (priceKey = 'k') => createMarket({ priceKey, priceUrl: `${url}/price`, fxUrl: `${url}/fx` });
async function refresh({ tables = neon.state.tables, source = market() } = {}) {
  const saved = [];
  const result = await refreshMarket({
    query: async (table, params) => {
      const id = /^eq\.(\d+)$/.exec(params.stock_id ?? '')?.[1];
      return tables[table].filter((r) => !id || r.stock_id === Number(id));
    },
    rpc: async (name, args) => saved.push([name, args]),
    market: source, now: NOW, pause: 0
  });
  return { result, saved };
}

test('closes since the purchase and the rate are saved; a day that has not closed is left out', async () => {
  neon.state.tables.prices = [];
  neon.state.tables.holdings[1].stocks = { ...TABLES.holdings[1].stocks, ticker: 'TLV', market: 'IL' };
  const { result, saved } = await refresh();
  assert.deepEqual([result.updated, result.unsupported, result.failed, result.fx], [['AAA'], ['TLV'], [], true]);
  assert.deepEqual([result.dates, result.behind], [{ AAA: '2026-12-28' }, []]);
  assert.deepEqual(saved, [['save_market_data', {
    p_prices: [['2026-12-28', 110], ['2026-12-24', 108]].map(([day, price]) => ({ stock_id: 7, price, as_of: usClose(day) })),
    p_fx: { rate: 3.327, as_of: '2026-12-28T13:20:00.000Z' }
  }]]);
});

test('a stock whose last close is saved costs no price request', async () => {
  neon.state.tables.holdings.pop();
  neon.state.tables.prices[0].as_of = usClose(lastUsSession(NOW));
  const { result } = await refresh();
  assert.deepEqual([result.current, result.updated, outside.calls], [['AAA'], [], ['/fx']]);
  assert.deepEqual([result.dates, result.behind], [{ AAA: lastUsSession(NOW) }, []]);
});

test('a close older than the last session is saved and reported as behind', async () => {
  neon.state.tables.holdings.pop();
  neon.state.tables.prices = [];
  outside.series = { '2026-12-24': '108' };
  const { result, saved } = await refresh();
  assert.deepEqual([result.updated, result.dates, result.behind], [['AAA'], { AAA: '2026-12-24' }, ['AAA']]);
  assert.equal(saved[0][1].p_prices.length, 1);
});

test('a price that does not arrive stays missing', async () => {
  neon.state.tables.holdings.pop();
  neon.state.tables.prices = [];
  outside.series = null;
  const { result, saved } = await refresh();
  assert.deepEqual([result.failed, saved[0][1].p_prices], [['AAA'], []]);
  const none = await refresh({ source: market('') });
  assert.deepEqual([none.result.noPriceKey, none.result.failed], [true, ['AAA']]);
});

test('only an operator may spend price requests, and the home screen knows who that is', async () => {
  const call = async (method, path) => {
    const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${await neon.token()}` } });
    return { status: res.status, data: await res.json() };
  };
  neon.state.rpc.is_agent_operator = false;
  assert.deepEqual(await call('POST', '/api/market/refresh'), { status: 403, data: { error: 'not_operator' } });
  assert.deepEqual(outside.calls, []);
  assert.equal((await call('GET', '/api/home')).data.operator, false);
  neon.state.rpc.is_agent_operator = true;
  assert.equal((await call('GET', '/api/home')).data.operator, true);
  assert.equal((await call('POST', '/api/market/refresh')).status, 202);
  assert.ok(neon.state.requests.some((r) => r.rpc === 'save_market_data'));
});

test('a stock that was approved for purchase gets a price too, until it is bought', async () => {
  neon.state.tables.holdings = [];
  const approved = { id: 5, stock_id: 9, action: 'buy', user_status: 'אושר', is_synthetic: false, created_at: '2026-12-28T10:00:00Z', stocks: { ticker: 'NVDA', market: 'US', currency: 'USD' } };
  neon.state.tables.recommendations = [approved, { ...approved, id: 6, stock_id: 10, is_synthetic: true }, { ...approved, id: 7, stock_id: 11, user_status: 'נדחה' }];
  const { result, saved } = await refresh();
  assert.deepEqual(result.updated, ['NVDA']);
  assert.deepEqual(saved[0][1].p_prices, [{ stock_id: 9, price: 110, as_of: usClose('2026-12-28') }]);
  neon.state.tables.executions = [{ recommendation_id: 5 }];
  assert.deepEqual((await refresh()).result.updated, []);
});
