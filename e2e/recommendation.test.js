// Runs the recommendation screen's real scripts against both servers, a fake Neon and stand-in agents.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/03-recommendation.html', import.meta.url), 'utf8');
const BAD = '<img src=x onerror=alert(1)>';
const REC = {
  id: 9, version: 1, scope: 'short', agent_d_decision: 'להמליץ', action: 'buy', proposed_quantity: 4, proposed_amount_ils: 1400, reference_price: 100,
  rationale: 'נימוק', main_risk: 'סיכון', holding_period: 'שבועות', change_conditions: 'תנאי', uncertainty: 'בינונית', user_status: 'ממתין', rejection_reason: null,
  created_at: new Date(Date.now() - 60_000).toISOString(), response_window_ends: new Date(Date.now() + 3_000_000).toISOString()
};
const DETAILS = {
  model: 'm', usage: { estimatedUsd: 0.4, searches: 3 }, policy_approved: false,
  market: { price: { close: 100, closeDate: '2026-12-24', source: 'Alpha Vantage' }, fx: { rate: 3.5, asOf: '2026-12-24T13:00:00Z', source: 'בנק ישראל' } },
  a: { summary: 'א' }, b: { summary: 'ב' }, c: { summary: 'ג', fits: [], conflicts: [], missing_information: ['רמת סיכון'] }, d: { decision: 'להמליץ', disagreements: 'אין', rule_reasons: [] }
};
const RUN = { id: 4, status: 'done', started_at: REC.created_at, finished_at: REC.created_at, error: null, details: DETAILS, recommendation_id: 9 };
const FINDING = { agent: 'א׳', kind: 'עובדה', topic: 'דוח', content: 'תוכן', effect: 'חיובית', source_title: 'כתבה', source_url: 'https://news.example/a', published_on: '2026-12-20' };

let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  // The agents themselves are tested in backend/test/agents.test.js; here a run just stays open.
  backend = createBackend({ ...neon, agents: { ask: () => new Promise(() => {}), market: { hasPrices: true, load: async () => ({ price: null, fx: null }) } } });
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => Object.assign(neon.state, {
  requests: [], failTable: null, rpc: { is_agent_operator: true, start_agent_run: 5 },
  tables: { ...structuredClone(TABLES), agent_runs: [structuredClone(RUN)], agent_findings: [structuredClone(FINDING)], recommendations: [structuredClone(REC)] }
}));
after(() => { frontend.close(); backend.close(); neon.close(); });

async function open() {
  const el = {};
  for (const [, attrs, id] of page.matchAll(/<\w+\b([^>]*\bid="(rec-[\w-]+)"[^>]*)>/g)) {
    el[id] = { textContent: '', innerHTML: '', value: '', disabled: false, hidden: /\shidden\b/.test(attrs), addEventListener: (_, fn) => { el[id].click = fn; } };
  }
  const badge = { textContent: '' };
  let start, pending = 0;
  const token = await neon.token({ exp: '15m' });
  const context = vm.createContext({
    window: { FinAIAuth: { getJwt: async () => token, clearTokens() {} } },
    document: { getElementById: (id) => el[id] ?? null, querySelector: () => badge, addEventListener: (_, fn) => { start = fn; } },
    Intl, console: { error() {} }, setTimeout: () => 0, clearTimeout() {},
    fetch: async (path, opts) => { pending++; try { return await fetch(base + path, opts); } finally { setTimeout(() => pending--, 15); } }
  });
  for (const file of ['finai-data.js', 'recommendation-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  const settled = async () => { do await new Promise((r) => setTimeout(r, 10)); while (pending); };
  start();
  await settled();
  return { el, badge, press: async (id) => { el[id].click(); await settled(); } };
}
const answers = () => neon.state.requests.filter((r) => r.rpc === 'decide_recommendation').map((r) => r.args);

test('the page has no sample content of its own', () => {
  assert.match(page, /finai-data\.js" defer[\s\S]*recommendation-live\.js" defer/);
  for (const sample of ['31,420', 'NICE', 'נייס', 'נובה', '94%', 'REC-26', '10:42', '3.71', '100% תיאום']) assert.ok(!page.includes(sample), sample);
});

test('a waiting recommendation shows its sources, dates and buttons', async () => {
  const { el, badge } = await open();
  assert.match(el['rec-title'].innerHTML, /לקנות NVIDIA \(NVDA\) בסכום של .*1,400/);
  assert.match(el['rec-agents'].innerHTML, /href="https:\/\/news\.example\/a" target="_blank" rel="noopener noreferrer">כתבה<\/a>.*20\.12\.2026/);
  assert.match(el['rec-explain'].innerHTML, /\$100\.00 · מחיר סגירה מ-24\.12\.2026 · Alpha Vantage/);
  assert.deepEqual([el['rec-actions'].hidden, el['rec-next'].hidden, el['rec-policy'].hidden, badge.textContent], [false, true, false, '1']);
  assert.match(el['rec-total'].textContent, /30,360/);
  assert.match(el['rec-money-stamp'].textContent, /מחירי סגירה \(Alpha Vantage\).*אינם עדכניים/);
});

test('approve and decline are saved, and nothing is executed', async () => {
  const saving = ({ p_answer, p_reason }) => { Object.assign(neon.state.tables.recommendations[0], { user_status: p_answer, rejection_reason: p_reason }); return null; };
  neon.state.rpc.decide_recommendation = saving;
  const first = await open();
  await first.press('rec-approve');
  assert.deepEqual(answers(), [{ p_id: 9, p_answer: 'אושר', p_reason: null, p_note: null }]);
  assert.match(first.el['rec-result'].textContent, /עדיין לא נקנה כלום/);
  assert.deepEqual([first.el['rec-actions'].hidden, first.el['rec-next'].hidden], [true, false]);

  neon.state.tables.recommendations[0].user_status = 'ממתין';
  const second = await open();
  second.el['rec-reason'].value = 'סיכון גבוה';
  second.el['rec-note'].value = ' הערה ';
  await second.press('rec-reject');
  assert.deepEqual(answers()[1], { p_id: 9, p_answer: 'נדחה', p_reason: 'סיכון גבוה', p_note: 'הערה' });
  assert.match(second.el['rec-result'].textContent, /הדחייה נשמרה \(סיכון גבוה\)/);
});

test('an answer the server refuses is never reported as saved', async () => {
  neon.state.rpc.decide_recommendation = new Error('window_closed');
  const { el, press } = await open();
  await press('rec-approve');
  assert.match(el['rec-result'].textContent, /לא נשמרה/);
});

test('watching, expired and view-only states ask for no decision', async () => {
  const rec = neon.state.tables.recommendations[0];
  rec.agent_d_decision = 'להמשיך לעקוב';
  assert.equal((await open()).el['rec-actions'].hidden, true);
  Object.assign(rec, { agent_d_decision: 'להמליץ', response_window_ends: '2026-12-01T10:00:00Z' });
  assert.equal((await open()).el['rec-actions'].hidden, true);
  rec.response_window_ends = REC.response_window_ends;
  neon.state.rpc.is_agent_operator = false;
  const { el } = await open();
  assert.deepEqual([el['rec-actions'].hidden, el['rec-run'].hidden], [true, true]);
});

test('starting a run, a refused run and a failed run', async () => {
  neon.state.rpc.start_agent_run = () => { neon.state.tables.agent_runs.unshift({ id: 5, status: 'running', started_at: new Date().toISOString() }); return 5; };
  const { el, press } = await open();
  await press('rec-run');
  assert.match(el['rec-status'].textContent, /עובדים עכשיו/);
  assert.equal(el['rec-run'].disabled, true);

  neon.state.tables.agent_runs = [];
  neon.state.rpc.start_agent_run = new Error('daily_limit');
  const refused = await open();
  assert.equal(refused.el['rec-empty'].hidden, false);
  await refused.press('rec-run');
  assert.match(refused.el['rec-status'].textContent, /מגבלה של 5/);

  neon.state.tables.agent_runs = [{ id: 6, status: 'failed', started_at: REC.created_at, error: 'openai_429_insufficient_quota' }];
  assert.match((await open()).el['rec-status'].textContent, /נגמר הקרדיט/);
});

test('text from agents and web pages is never treated as HTML or as a script link', async () => {
  const t = neon.state.tables;
  Object.assign(t.recommendations[0], { rationale: BAD, main_risk: BAD, change_conditions: BAD, holding_period: BAD, uncertainty: BAD, rejection_reason: BAD });
  t.agent_findings = [{ ...FINDING, topic: BAD, content: BAD, kind: BAD, effect: BAD, source_title: BAD, source_url: 'https://x.example/"onmouseover="alert(1)' }, { ...FINDING, source_url: 'javascript:alert(1)' }];
  const strings = { summary: BAD, opportunity: BAD, risk: BAD, price_meaning: BAD, unknown: BAD };
  t.agent_runs[0].details = { ...DETAILS, a: strings, b: strings, c: { summary: BAD, fits: [BAD], conflicts: [BAD], missing_information: [BAD] }, d: { decision: BAD, disagreements: BAD, rule_reasons: [BAD] } };
  const { el } = await open();
  assert.equal(el['rec-content'].hidden, false);
  for (const [id, e] of Object.entries(el)) assert.doesNotMatch(e.innerHTML, /<img|"onmouseover|javascript:/, id);
});

test('a failed load shows no recommendation, and retry recovers', async () => {
  neon.state.failTable = 'agent_runs';
  const { el, press } = await open();
  assert.deepEqual([el['rec-content'].hidden, el['rec-retry'].hidden], [true, false]);
  neon.state.failTable = null;
  await press('rec-retry');
  assert.deepEqual([el['rec-content'].hidden, el['rec-card'].hidden], [false, false]);
});
