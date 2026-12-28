// Agent ג׳'s proposal and the user's answer, against a fake OpenAI and a fake Neon. Nothing here costs money.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { DEFAULT_PREFERENCE } from '../src/agents.js';
import { createApp } from '../src/app.js';
import { createModel } from '../src/openai.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';

const ANSWER = { max_stock_pct: 25, max_sector_pct: 40, min_holdings: 3, max_holdings: 6, rationale: 'נימוק' };
const outside = { calls: [], status: 200, answer: ANSWER };
let neon, world, server, base;

before(async () => {
  neon = await startFakeNeon();
  world = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    outside.calls.push(JSON.parse(text));
    if (outside.status !== 200) return res.writeHead(outside.status).end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'Incorrect key: sk-secret' } }));
    res.writeHead(200).end(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(outside.answer), annotations: [] }] }] }));
  });
  server = createApp({ ...neon, agents: { ask: createModel({ apiKey: 'sk-secret', baseUrl: await listen(world) }), market: null } });
  base = await listen(server);
});
beforeEach(() => {
  Object.assign(neon.state, { tables: structuredClone(TABLES), requests: [], rpc: { is_agent_operator: true, propose_policy: 12 } });
  Object.assign(outside, { calls: [], status: 200, answer: ANSWER });
});
after(() => { server.close(); world.close(); neon.close(); });

async function call(method, path, body, exp = '15m') {
  const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${await neon.token({ exp })}` }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
const rpcs = (name) => neon.state.requests.filter((r) => r.rpc === name).map((r) => r.args);

test('agent C\'s proposal is saved as it was proposed, with the preference it translated', async () => {
  assert.deepEqual(await call('POST', '/api/policy/propose', {}), { status: 202, data: { id: 12 } });
  assert.deepEqual(rpcs('propose_policy'), [{ p_policy: { ...ANSWER, basis: 'scope_initial_capital', preference: DEFAULT_PREFERENCE, model: 'gpt-6.2-sol' } }]);
  assert.deepEqual(rpcs('decide_policy'), []); // proposing never approves
  const input = JSON.parse(outside.calls[0].input);
  assert.deepEqual(input.scopes.map((s) => s.capital_ils), [30000, 20000, 10000]);
  await call('POST', '/api/policy/propose', { preference: ' לא יותר משליש במניה ' });
  assert.equal(rpcs('propose_policy')[1].p_policy.preference, 'לא יותר משליש במניה');
});

test('refusals come before the model is asked', async () => {
  neon.state.rpc.is_agent_operator = false;
  assert.equal((await call('POST', '/api/policy/propose', {})).status, 403);
  neon.state.rpc.is_agent_operator = true;
  for (const preference of [5, {}, 'א'.repeat(501)]) assert.equal((await call('POST', '/api/policy/propose', { preference })).status, 400);
  assert.equal((await call('POST', '/api/policy/propose', {}, '3m')).status, 401);
  neon.state.tables.diversification_policies = Array(5).fill({ proposed_at: new Date().toISOString() });
  assert.deepEqual(await call('POST', '/api/policy/propose', {}), { status: 429, data: { error: 'daily_limit' } });
  const off = createApp(neon);
  const res = await fetch(`${await listen(off)}/api/policy/propose`, { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${await neon.token({ exp: '15m' })}` } });
  assert.equal(res.status, 503);
  off.close();
  assert.equal(outside.calls.length, 0);
});

test('a failed model call saves nothing, and the key never leaks', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  outside.status = 401;
  const answer = await call('POST', '/api/policy/propose', {});
  assert.deepEqual(answer, { status: 502, data: { error: 'agent_failed' } });
  assert.deepEqual(rpcs('propose_policy'), []);
  assert.doesNotMatch(JSON.stringify(logged.mock.calls.map((c) => c.arguments)), /sk-secret/);
});

test('the answer is checked and saved with the user\'s own token, and database refusals are explained', async () => {
  assert.deepEqual(await call('POST', '/api/policy/answer', { id: 3, answer: 'אושר' }), { status: 202, data: { saved: true } });
  assert.deepEqual(rpcs('decide_policy'), [{ p_id: 3, p_answer: 'אושר' }]);
  for (const body of [{}, { id: '3', answer: 'אושר' }, { id: 3, answer: 'בוצע' }]) assert.equal((await call('POST', '/api/policy/answer', body)).status, 400);
  for (const [code, status] of [['not_operator', 403], ['already_decided', 409], ['policy_replaced', 409], ['bad_policy', 409]]) {
    neon.state.rpc.decide_policy = new Error(code);
    assert.deepEqual(await call('POST', '/api/policy/answer', { id: 3, answer: 'אושר' }), { status, data: { error: code } });
  }
});

test('the screen gets the latest policy and whether this user may act', async () => {
  const { data } = await call('GET', '/api/policy');
  assert.deepEqual(data, { enabled: true, operator: true, latest: TABLES.diversification_policies[0] });
  neon.state.rpc.is_agent_operator = false;
  neon.state.tables.diversification_policies = [];
  assert.deepEqual((await call('GET', '/api/policy')).data, { enabled: true, operator: false, latest: null });
});

test('an impossible answer from the model is a failed proposal, and nothing is sent to the database', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const change of [{ max_stock_pct: 100 }, { max_sector_pct: 10 }, { max_holdings: 99 }, { min_holdings: 7 }, { rationale: ' ' }]) {
    outside.answer = { ...ANSWER, ...change };
    assert.deepEqual(await call('POST', '/api/policy/propose', {}), { status: 502, data: { error: 'agent_failed' } }, JSON.stringify(change));
  }
  assert.deepEqual(rpcs('propose_policy'), []);
});
