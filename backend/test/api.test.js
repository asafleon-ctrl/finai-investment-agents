import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

let neon, server, base;
before(async () => {
  neon = await startFakeNeon();
  server = createApp(neon);
  base = await listen(server);
});
beforeEach(() => {
  Object.assign(neon.state, { tables: structuredClone(TABLES), requests: [], failTable: null, failKeys: false });
});
after(() => { server.close(); neon.close(); });

const get = (path, token) => fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

test('health needs no sign-in', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('unknown paths and write methods are refused', async () => {
  assert.equal((await get('/api/nope')).status, 404);
  assert.equal((await get('/constructor')).status, 404);
  assert.equal((await fetch(`${base}/api/holdings`, { method: 'POST' })).status, 405);
});

test('bad tokens get 401 and never reach the database', async () => {
  const past = Math.floor(Date.now() / 1000) - 60;
  const bad = {
    missing: undefined,
    garbage: 'not-a-token',
    unsigned: `${btoa('{"alg":"none"}').replaceAll('=', '')}.${btoa('{"role":"authenticated"}').replaceAll('=', '')}.`,
    anonymous: await neon.token({ role: 'anonymous' }),
    otherRole: await neon.token({ role: 'guest' }),
    expired: await neon.token({ exp: past }),
    wrongIssuer: await neon.token({ iss: 'https://evil.example' }),
    wrongAudience: await neon.token({ aud: 'https://evil.example' }),
    wrongKey: await neon.token({ key: neon.otherKey })
  };
  for (const [name, token] of Object.entries(bad)) {
    for (const path of ['/api/holdings', '/api/home']) assert.equal((await get(path, token)).status, 401, `${path}: ${name}`);
  }
  assert.equal(neon.state.requests.length, 0);
});

test('a signed-in user gets the holdings data, read with their own token', async () => {
  const token = await neon.token();
  const res = await get('/api/holdings', token);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const data = await res.json();
  assert.equal(data.holdings.length, 2);
  assert.deepEqual(data.fx, { ...TABLES.fx_rates[0], current: false }); // the fixture's rate is long past
  assert.equal(data.portfolio.initial_capital, 30000);
  assert.equal(data.policy.status, 'הצעה – ממתין לאישור');
  assert.deepEqual(data.prices.map((p) => p.stock_id), [7, 8]);
  assert.ok(neon.state.requests.every((r) => r.authorization === `Bearer ${token}`));
});

test('the home data is read with the user\'s own token', async () => {
  const token = await neon.token();
  const res = await get('/api/home', token);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).units.map((u) => u.scope), ['total', 'short', 'medium']);
  assert.ok(neon.state.requests.every((r) => r.authorization === `Bearer ${token}`));
});

test('an empty portfolio is a valid answer', async () => {
  neon.state.tables.holdings = [];
  neon.state.tables.fx_rates = [];
  const data = await (await get('/api/holdings', await neon.token())).json();
  assert.deepEqual([data.holdings, data.prices, data.recommendations, data.fx], [[], [], [], null]);
});

test('a database failure is a 502 without internal details', async () => {
  neon.state.failTable = 'prices';
  const res = await get('/api/holdings', await neon.token());
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'data_unavailable' });
});

test('a key server failure is a 502, not a sign-out', async () => {
  neon.state.failKeys = true;
  const fresh = createApp(neon);
  const url = await listen(fresh);
  const res = await fetch(`${url}/api/holdings`, { headers: { Authorization: `Bearer ${await neon.token()}` } });
  fresh.close();
  assert.equal(res.status, 502);
});
