// Runs screen 01's real policy script against both servers and a (fake) Neon, with a minimal stand-in for the page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/01-onboarding-settings.html', import.meta.url), 'utf8');
const POLICY = { max_stock_pct: 25, max_sector_pct: 40, min_holdings: 3, max_holdings: 6, rationale: 'נימוק', preference: 'פיזור' };
const PENDING = { id: 5, status: 'הצעה – ממתין לאישור', policy: POLICY, proposed_at: '2026-12-28T10:00:00Z', decided_at: null };
let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
beforeEach(() => {
  Object.assign(neon.state, { tables: structuredClone(TABLES), requests: [], failTable: null, rpc: { is_agent_operator: true } });
  neon.state.tables.diversification_policies = [{ ...PENDING }];
});
after(() => { frontend.close(); backend.close(); neon.close(); });

async function openScreen() {
  const elements = {};
  for (const [, attrs, id] of page.matchAll(/<\w+\b([^>]*\bid="(policy-[\w-]+)"[^>]*)>/g)) {
    const classes = new Set((/class="([^"]*)"/.exec(attrs)?.[1] ?? '').split(' '));
    elements[id] = {
      textContent: '', value: '', checked: false, focus() {},
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      addEventListener: (_, fn) => { elements[id].click = fn; }
    };
  }
  let start;
  const document = { getElementById: (id) => elements[id] ?? null, addEventListener: (_, fn) => { start = fn; } };
  const token = await neon.token();
  const window = { FinAIAuth: { getJwt: async () => token, clearTokens() {} } };
  const context = vm.createContext({ window, document, Intl, console: { error() {} }, fetch: (path, opts) => fetch(base + path, opts) });
  for (const file of ['finai-data.js', 'policy-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  const until = async (done) => { while (!done()) await new Promise((r) => setTimeout(r, 5)); };
  start();
  await until(() => elements['policy-status'].textContent);
  return { el: elements, until };
}
const visible = (el, id) => !el[id].classList.contains('hidden');

test('the page has no policy numbers of its own', () => {
  for (const sample of ['20%', '35%', '4 – 7', '₪6,000', '₪10,500', 'הושלם (3 מגבלות)']) assert.ok(!page.includes(sample), sample);
});

test('a waiting proposal is shown with its numbers, and approval needs the checkbox', async () => {
  const { el, until } = await openScreen();
  assert.deepEqual(['policy-stock', 'policy-sector', 'policy-holdings'].map((id) => el[id].textContent), ['25%', '40%', '3–6']);
  assert.match(el['policy-status'].textContent, /ממתין לאישורך/);
  assert.ok(visible(el, 'policy-approve') && visible(el, 'policy-reject'));
  el['policy-approve'].click();
  assert.match(el['policy-result'].textContent, /לסמן קודם/);
  assert.ok(!neon.state.requests.some((r) => r.rpc === 'decide_policy'));
  el['policy-ack'].checked = true;
  neon.state.rpc.decide_policy = () => { neon.state.tables.diversification_policies = [{ ...PENDING, status: 'אושר', decided_at: '2026-12-28T11:00:00Z' }]; };
  el['policy-approve'].click();
  await until(() => el['policy-result'].textContent === 'האישור נשמר.');
  assert.match(el['policy-status'].textContent, /אושרה ב-28\.12\.2026/);
  assert.ok(!visible(el, 'policy-approve') && !visible(el, 'policy-reject'));
});

test('a rejection is saved, and a refusal is explained', async () => {
  const { el, until } = await openScreen();
  neon.state.rpc.decide_policy = new Error('policy_replaced');
  el['policy-reject'].click();
  await until(() => el['policy-result'].textContent.includes('הצעה חדשה יותר'));
  assert.deepEqual(neon.state.requests.find((r) => r.rpc === 'decide_policy').args, { p_id: 5, p_answer: 'נדחה' });
});

test('without a proposal, or for a user who may not act, there are no numbers or buttons', async () => {
  neon.state.tables.diversification_policies = [];
  let { el } = await openScreen();
  assert.equal(el['policy-stock'].textContent, '—');
  assert.ok(!visible(el, 'policy-approve') && !visible(el, 'policy-request')); // no model on this backend
  neon.state.tables.diversification_policies = [{ ...PENDING }];
  neon.state.rpc.is_agent_operator = false;
  ({ el } = await openScreen());
  assert.ok(!visible(el, 'policy-approve') && !visible(el, 'policy-reject'));
});

test('a failed load shows no numbers', async () => {
  neon.state.failTable = 'diversification_policies';
  const { el } = await openScreen();
  assert.match(el['policy-status'].textContent, /לא ניתן לטעון/);
  assert.equal(el['policy-stock'].textContent, '—');
});
