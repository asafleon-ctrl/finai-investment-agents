import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

let neon, backend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createApp(neon);
  base = await listen(backend);
});
beforeEach(() => Object.assign(neon.state, { requests: [], failTable: null, rpc: { is_agent_operator: true }, tables: structuredClone(TABLES) }));
after(() => { backend.close(); neon.close(); });

async function call(path, body, token) {
  const headers = { Authorization: `Bearer ${token ?? await neon.token()}` };
  const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  return [res.status, await res.json()];
}
const writes = () => neon.state.requests.filter((r) => r.rpc && r.rpc !== 'is_agent_operator').map((r) => [r.rpc, r.args]);
const row = (values) => { neon.state.tables.app_users = [{ availability: 'זמין', unavailable_until: null, fast_window_until: null, ...values }]; };

test('a fast window is reported only until it ends', async () => {
  row({ fast_window_until: new Date(Date.now() + 60_000).toISOString() });
  let [status, body] = await call('/api/availability');
  assert.equal(status, 200);
  assert.deepEqual([body.available, body.operator, body.fastUntil], [true, true, neon.state.tables.app_users[0].fast_window_until]);
  row({ fast_window_until: new Date(Date.now() - 1000).toISOString() });
  [, body] = await call('/api/availability');
  assert.equal(body.fastUntil, null);
});

test('an absence whose time passed is still an absence', async () => {
  const until = new Date(Date.now() - 3600_000).toISOString();
  row({ availability: 'לא זמין', unavailable_until: until });
  const [, body] = await call('/api/availability');
  assert.deepEqual([body.available, body.unavailableUntil], [false, until]);
});

test('each button reaches its database function with the user\'s token', async () => {
  const until = new Date(Date.now() + 3600_000).toISOString();
  const token = await neon.token();
  for (const [path, body] of [['/api/availability', { available: false, minutes: 60 }], ['/api/availability', { available: false, until }],
    ['/api/availability', { available: true }], ['/api/availability/fast-window', { minutes: 30 }], ['/api/availability/fast-window', { minutes: null }]]) {
    assert.deepEqual(await call(path, body, token), [202, { saved: true }]);
  }
  assert.deepEqual(writes(), [
    ['set_availability', { p_available: false, p_minutes: 60, p_until: null }],
    ['set_availability', { p_available: false, p_minutes: null, p_until: until }],
    ['set_availability', { p_available: true, p_minutes: null, p_until: null }],
    ['set_fast_window', { p_minutes: 30 }],
    ['set_fast_window', { p_minutes: null }]
  ]);
  assert.ok(neon.state.requests.every((r) => r.authorization === `Bearer ${token}`));
});

test('bad bodies never reach the database, and its refusals are passed on', async () => {
  for (const [path, body] of [['/api/availability', {}], ['/api/availability', { available: 'false' }], ['/api/availability', { available: false, minutes: '60' }],
    ['/api/availability', { available: false, until: 'מחר' }], ['/api/availability', { available: false, until: 5 }],
    ['/api/availability/fast-window', {}], ['/api/availability/fast-window', { minutes: 1.5 }]]) {
    assert.deepEqual(await call(path, body), [400, { error: 'bad_request' }]);
  }
  assert.deepEqual(writes(), []);
  for (const [code, status] of [['not_operator', 403], ['bad_availability', 400], ['user_unavailable', 409]]) {
    neon.state.rpc.set_fast_window = new Error(code);
    assert.deepEqual(await call('/api/availability/fast-window', { minutes: 30 }), [status, { error: code }]);
  }
});

test('nobody reads or writes without signing in, and a failed load shows no state', async () => {
  for (const [method, path] of [['GET', '/api/availability'], ['POST', '/api/availability'], ['POST', '/api/availability/fast-window']]) {
    assert.equal((await fetch(base + path, { method })).status, 401);
  }
  neon.state.failTable = 'app_users';
  assert.deepEqual(await call('/api/availability'), [502, { error: 'data_unavailable' }]);
});
