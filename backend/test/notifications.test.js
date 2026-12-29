import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

const row = (id, extra = {}, rec = {}) => ({
  id, kind: 'recommendation', title: `t${id}`, sent_at: '2026-12-10T10:00:00Z', opened_at: null, executed_at: null, ...extra,
  recommendations: {
    id: 100 + id, scope: 'short', action: 'buy', version: 1, proposed_amount_ils: 350, user_status: 'ממתין',
    response_window_ends: new Date(Date.now() + 600_000).toISOString(), stocks: { ticker: 'AAA', name: 'Alpha', exchange: 'NASDAQ' }, ...rec
  }
});

let neon, server, base;
before(async () => {
  neon = await startFakeNeon();
  server = createApp(neon);
  base = await listen(server);
});
beforeEach(() => {
  Object.assign(neon.state, { tables: structuredClone(TABLES), requests: [], failTable: null, rpc: { is_agent_operator: true } });
  neon.state.tables.notifications = [];
});
after(() => { server.close(); neon.close(); });

const call = async (path, body) => fetch(base + path, {
  method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
  headers: { Authorization: `Bearer ${await neon.token()}` }
});

test('the center lists what was saved, and only a waiting recommendation in its window is open', async () => {
  neon.state.tables.notifications = [
    row(1),
    row(2, {}, { response_window_ends: '2026-01-01T00:00:00Z' }),
    row(3, {}, { user_status: 'נדחה' }),
    row(4, { executed_at: '2026-12-10T10:30:00Z' }),
    { ...row(5), recommendations: null }
  ];
  const data = await (await call('/api/notifications')).json();
  assert.deepEqual(data.notifications.map((n) => n.recommendation?.open), [true, false, false, false, undefined]);
  assert.deepEqual([data.available, data.operator], [true, true]);
  assert.equal(data.notifications[0].recommendation.ticker, 'AAA');
  assert.equal(neon.state.requests.find((r) => r.table === 'notifications').params.order, 'sent_at.desc,id.desc');
});

test('a user who is away is reported as away', async () => {
  neon.state.tables.app_users = [{ availability: 'לא זמין' }];
  assert.equal((await (await call('/api/notifications')).json()).available, false);
});

test('opening is saved through the database function only', async () => {
  assert.equal((await call('/api/notifications/opened', { id: 7 })).status, 202);
  assert.deepEqual(neon.state.requests.map((r) => [r.rpc, r.args]), [['mark_notification_opened', { p_id: 7 }]]);
});

test('a bad id is refused before the database, and the database refusals are explained', async () => {
  for (const id of [undefined, 0, 1.5, '7', 2 ** 31]) assert.equal((await call('/api/notifications/opened', { id })).status, 400, String(id));
  assert.equal(neon.state.requests.length, 0);
  for (const [code, status] of [['not_operator', 403], ['unknown_notification', 404]]) {
    neon.state.rpc.mark_notification_opened = new Error(code);
    const res = await call('/api/notifications/opened', { id: 7 });
    assert.deepEqual([res.status, (await res.json()).error], [status, code]);
  }
});

test('both routes need a signed-in user', async () => {
  assert.equal((await fetch(`${base}/api/notifications`)).status, 401);
  assert.equal((await fetch(`${base}/api/notifications/opened`, { method: 'POST', body: '{"id":1}' })).status, 401);
});
