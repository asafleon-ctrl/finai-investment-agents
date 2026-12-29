// The agent cycle against a fake OpenAI, fake price sources and a fake Neon. Nothing here costs money.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { applyRules, checkFindings, loadUser } from '../src/agents.js';
import { createApp } from '../src/app.js';
import { lastUsSession } from '../src/freshness.js';
import { createMarket } from '../src/market.js';
import { createModel, emptyUsage } from '../src/openai.js';
import { listen, startFakeNeon, TABLES } from './fake-neon.js';
const finding = (n, over = {}) => ({ kind: 'עובדה', topic: `נושא ${n}`, content: `תוכן ${n}`, effect: 'חיובית', source_title: `כתבה ${n}`, source_url: `https://site${n}.example/news`, published_on: '2026-01-02', ...over });
const RESEARCH = (n) => ({ summary: 'סיכום', findings: [finding(n)], opportunity: 'הזדמנות', risk: 'סיכון', price_meaning: 'מחיר', unknown: 'פער' });
const ANSWERS = {
  market_research: RESEARCH(1), news_research: RESEARCH(2),
  personal_fit: { summary: 'התאמה', fits: ['מזומן'], conflicts: [], missing_information: ['רמת סיכון'] },
  decision: { decision: 'להמליץ', action: 'buy', amount_ils: 1500, rationale: 'נימוק', disagreements: 'אין', main_risk: 'ירידה', holding_period: 'שבועות', change_conditions: 'דוח חלש', uncertainty: 'בינונית' }
};
const outside = { calls: [], answers: {}, status: 200, price: true };

let neon, world, server, base;
before(async () => {
  neon = await startFakeNeon();
  world = createServer(async (req, res) => {
    const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.url.startsWith('/price')) return json(200, outside.price ? { 'Time Series (Daily)': { [lastUsSession(Date.now())]: { '4. close': '100.00' } } } : { Information: 'limit' });
    if (req.url.startsWith('/fx')) return json(200, { currentExchangeRate: 3.5, lastUpdate: new Date().toISOString() });
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    outside.calls.push({ body, authorization: req.headers.authorization });
    if (outside.status !== 200) return json(outside.status, { error: { code: 'invalid_api_key', message: 'Incorrect key: sk-secret' } });
    const name = body.text.format.name;
    const answer = outside.answers[name] ?? ANSWERS[name];
    json(200, {
      status: 'completed', usage: { input_tokens: 1000, output_tokens: 100 },
      output: [
        ...(body.tools ? [{ type: 'web_search_call', action: { type: 'search', sources: answer.findings.map((f) => ({ url: f.source_url + '?utm_source=openai' })) } }] : []),
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }] }
      ]
    });
  });
  const url = await listen(world);
  server = createApp({ ...neon, agents: {
    ask: createModel({ apiKey: 'sk-secret', baseUrl: url }),
    market: createMarket({ priceKey: 'k', priceUrl: `${url}/price`, fxUrl: `${url}/fx` })
  } });
  base = await listen(server);
});
beforeEach(() => {
  Object.assign(neon.state, { tables: structuredClone(TABLES), requests: [], failTable: null, rpc: { start_agent_run: 5, finish_agent_run: 9, is_agent_operator: true } });
  Object.assign(outside, { calls: [], answers: {}, status: 200, price: true });
});
after(() => { server.close(); world.close(); neon.close(); });

async function call(method, path, body, exp = '15m') {
  const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${await neon.token({ exp })}` }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
const saved = async (name) => {
  for (let i = 0; i < 400; i++) {
    const hit = neon.state.requests.find((r) => r.rpc === name);
    if (hit) return hit.args;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`${name} was not called: ${JSON.stringify(neon.state.requests.filter((r) => r.rpc))}`);
};

test('the free cash the agents see is after the costs already paid in that scope', async () => {
  const cost = (scope) => ({ fee_ils: 3, fx_cost_ils: 5.5, executed_at: '2026-12-01T10:00:00Z', recommendations: { scope } });
  const user = await loadUser(async (table) => ({ ...TABLES, executions: [cost('short'), cost('medium')] })[table]);
  assert.equal(user.free_cash_ils, 20000 - 3700 - 8.5);
});

test('a full cycle: A, B and C answer, D decides, and the result is saved', async () => {
  assert.deepEqual(await call('POST', '/api/agents'), { status: 202, data: { run: 5 } });
  const { p_run, p_findings, p_recommendation: rec, p_details: details } = await saved('finish_agent_run');
  assert.equal(p_run, 5);
  assert.deepEqual(p_findings.map((f) => [f.agent, f.kind, f.source_url]), [['א׳', 'עובדה', 'https://site1.example/news'], ['ב׳', 'עובדה', 'https://site2.example/news']]);
  assert.deepEqual([rec.decision, rec.action, rec.quantity, rec.amount_ils, rec.price], ['להמליץ', 'buy', 4, 1400, 100]);
  assert.equal(rec.b_fact, 'תוכן 2');
  assert.equal(details.usage.searches, 2);
  assert.equal(details.usage.inputTokens, 4000);
  assert.equal(details.policy_approved, false);

  assert.deepEqual(outside.calls.map((c) => c.body.text.format.name).at(-1), 'decision');
  const d = JSON.parse(outside.calls.at(-1).body.input);
  assert.equal(d.findings.length, 2);
  assert.equal(d.agent_c.summary, 'התאמה');
  assert.equal(d.user.diversification_policy, 'הצעה – ממתין לאישור');
  for (const { body } of outside.calls) assert.equal(body.store, false);
  assert.doesNotMatch(JSON.stringify(outside.calls.map((c) => c.body)), /user-1|@/); // no identity leaves the system
});

test('a passing database fault does not lose a paid result', async () => {
  let tries = 0;
  neon.state.rpc.finish_agent_run = () => (++tries === 1 ? new Error('not_operator') : 9);
  await call('POST', '/api/agents');
  await saved('finish_agent_run');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(tries, 2);
  assert.ok(!neon.state.requests.some((r) => r.rpc === 'fail_agent_run'));
});

test('without a price the agents can only keep watching', async () => {
  outside.price = false;
  await call('POST', '/api/agents');
  const { p_recommendation: rec } = await saved('finish_agent_run');
  assert.deepEqual([rec.decision, rec.action, rec.quantity, rec.price], ['להמשיך לעקוב', null, null, null]);
  assert.match(rec.reasons.join(), /אין מחיר/);
});

test('a failed agent closes the run with a code, and the key never leaks', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  outside.status = 401;
  await call('POST', '/api/agents');
  const args = await saved('fail_agent_run');
  assert.equal(args.p_error, 'openai_401_invalid_api_key');
  assert.ok(!neon.state.requests.some((r) => r.rpc === 'finish_agent_run'));
  assert.doesNotMatch(JSON.stringify([args, logged.mock.calls.map((c) => c.arguments)]), /sk-secret/);
});

test('refusals: old token, database rules, agents off', async () => {
  assert.equal((await call('POST', '/api/agents', undefined, '5m')).status, 401);
  assert.equal(neon.state.requests.length, 0);
  for (const [code, status] of [['not_operator', 403], ['already_running', 409], ['daily_limit', 429], ['user_unavailable', 409]]) {
    neon.state.rpc.start_agent_run = new Error(code);
    assert.deepEqual(await call('POST', '/api/agents'), { status, data: { error: code } });
  }
  assert.equal(outside.calls.length, 0);
  const off = createApp(neon);
  const res = await fetch(`${await listen(off)}/api/agents`, { method: 'POST', headers: { Authorization: `Bearer ${await neon.token({ exp: '15m' })}` } });
  assert.equal(res.status, 503);
  off.close();
});

test('an answer is checked and saved with the user\'s own token', async () => {
  assert.deepEqual(await call('POST', '/api/recommendations/answer', { id: 9, answer: 'נדחה', reason: 'סיכון גבוה', note: 'הערה' }), { status: 202, data: { saved: true } });
  assert.deepEqual(neon.state.requests[0].args, { p_id: 9, p_answer: 'נדחה', p_reason: 'סיכון גבוה', p_note: 'הערה' });
  const bad = [{}, { id: '9', answer: 'אושר' }, { id: 9, answer: 'בוצע' }, { id: 9, answer: 'נדחה', reason: 'x' }, { id: 9, answer: 'נדחה', note: 'א'.repeat(501) }, { id: 9, answer: 'נדחה', note: {} }];
  for (const body of bad) assert.equal((await call('POST', '/api/recommendations/answer', body)).status, 400, JSON.stringify(body).slice(0, 60));
  assert.equal((await call('POST', '/api/recommendations/answer', { note: 'א'.repeat(9000) })).status, 413);
  neon.state.rpc.decide_recommendation = new Error('window_closed');
  assert.deepEqual(await call('POST', '/api/recommendations/answer', { id: 9, answer: 'אושר' }), { status: 409, data: { error: 'window_closed' } });
});

test('the screen gets the latest finished run, and an abandoned run counts as failed', async () => {
  const done = { id: 4, status: 'done', started_at: '2026-12-20T10:00:00Z', finished_at: '2026-12-20T10:02:00Z', error: null, details: { a: 1 }, recommendation_id: 1 };
  neon.state.tables.agent_runs = [{ id: 6, status: 'running', started_at: '2026-12-20T11:00:00Z' }, done];
  const { data } = await call('GET', '/api/agents');
  assert.deepEqual([data.enabled, data.operator, data.current.status, data.current.error], [true, true, 'failed', 'interrupted']);
  assert.equal(data.latest.recommendation.id, 1);
  neon.state.tables.agent_runs = [];
  assert.deepEqual((await call('GET', '/api/agents')).data.latest, null);
});

test('a source that the search did not return is dropped, and its fact becomes a rumour', () => {
  const now = Date.parse('2026-12-27');
  const urls = ['https://www.real.example/a/?utm_source=openai', 'javascript:alert(1)', 'http://plain.example/'];
  const check = (over) => checkFindings('א׳', { answer: { findings: [finding(1, over)] }, sources: urls }, now)[0];
  assert.deepEqual([check({ source_url: 'https://real.example/a' }).kind, check({ source_url: 'https://real.example/a' }).source_url], ['עובדה', 'https://real.example/a']);
  for (const url of ['https://invented.example/', 'javascript:alert(1)', 'http://plain.example/', 'not a url', null]) {
    const f = check({ source_url: url });
    assert.deepEqual([f.kind, f.source_url, f.source_title, f.published_on], ['שמועה', null, null, null], String(url));
  }
  assert.equal(check({ source_url: null, kind: 'פרשנות' }).kind, 'פרשנות');
  for (const day of ['2027-01-01', '2026-02-31', 'אתמול']) assert.equal(check({ source_url: 'https://real.example/a', published_on: day }).published_on, null, day);
});

test('the rules can only make agent D stricter', () => {
  const base = {
    market: { price: { close: 100 }, fx: { rate: 3.5 } }, user: { free_cash_ils: 2000, held_shares: 0, entries_paused: false },
    findings: [finding(1), finding(2)]
  };
  const d = ANSWERS.decision;
  assert.equal(applyRules(d, base).decision, 'להמליץ');
  const stopped = {
    'no exchange rate': [d, { ...base, market: { ...base.market, fx: null } }],
    'one source': [d, { ...base, findings: [finding(1), finding(1)] }],
    'paused scope': [d, { ...base, user: { ...base.user, entries_paused: true } }],
    'more than the cash': [{ ...d, amount_ils: 5000 }, base],
    'less than one share': [{ ...d, amount_ils: 100 }, base],
    'negative amount': [{ ...d, amount_ils: -900 }, base],
    'selling what is not held': [{ ...d, action: 'sell' }, base],
    'no action': [{ ...d, action: null }, base]
  };
  for (const [name, [answer, context]] of Object.entries(stopped)) {
    const r = applyRules(answer, context);
    assert.deepEqual([r.decision, r.action, r.quantity], ['להמשיך לעקוב', null, null], name);
    assert.ok(r.reasons.length, name);
  }
  assert.equal(applyRules({ ...d, decision: 'לפסול' }, base).decision, 'לפסול');
  assert.equal(applyRules({ ...d, action: 'sell', amount_ils: 90000 }, { ...base, user: { ...base.user, held_shares: 3 } }).quantity, 3);
});

test('an incomplete or refused model answer is an error, and is still counted', async (t) => {
  const usage = emptyUsage();
  const reply = (body) => t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(body)));
  const ask = createModel({ apiKey: 'k' });
  const args = { name: 'x', schema: {}, instructions: '', input: {}, effort: 'low', usage };
  reply({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 1e6, output_tokens: 0 } });
  await assert.rejects(ask(args), /openai_incomplete_max_output_tokens/);
  assert.equal(usage.estimatedUsd, 2);
  reply({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ a: 'טקסט. ([x.com](https://x.com/a?b=1))', b: ['(סוגריים) נשארים'], url: 'https://x.com/a' }) }] }] });
  assert.deepEqual((await ask(args)).answer, { a: 'טקסט.', b: ['(סוגריים) נשארים'], url: 'https://x.com/a' });
  reply({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] });
  await assert.rejects(ask(args), /openai_refused/);
  reply({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{' }] }] });
  await assert.rejects(ask(args), /openai_bad_json/);
});
