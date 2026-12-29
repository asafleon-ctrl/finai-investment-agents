// Runs the reports screen's real scripts against both servers and a (fake) Neon, with a minimal stand-in for the page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon, TABLES } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

const page = await readFile(new URL('../frontend/public/screens/08-reports.html', import.meta.url), 'utf8');
let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
after(() => { frontend.close(); backend.close(); neon.close(); });

const inputs = (change = {}) => ({
  as_of: '2026-12-31T22:00:00+00:00',
  portfolio: { initial_capital: 30000, experiment_start: '2026-12-29T14:30:00+00:00', experiment_end: '2026-12-31T22:00:00+00:00' },
  scopes: TABLES.scopes,
  executions: [{ id: 1, scope: 'short', stock_id: 7, side: 'buy', quantity: 10, price: 100, fx_rate: 3.5, amount_ils: 3500, fee_ils: 2.8, fx_cost_ils: 5.25, executed_at: '2026-12-30T15:00:00+00:00' }],
  stocks: [{ id: 7, ticker: 'AAA', name: '<b>Alpha</b>', market: 'US', exchange: 'NASDAQ', currency: 'USD' }],
  prices: [{ stock_id: 7, price: 110, as_of: '2026-12-31T21:00:00Z', source: 'Alpha Vantage', fetched_at: '2026-12-31T21:30:00Z' }],
  fx_rates: [{ rate: 3.6, as_of: '2026-12-31T13:15:00Z', source: 'בנק ישראל', fetched_at: '2026-12-31T21:30:00Z' }],
  risk_events: [],
  ...change
});
const version = (data) => [{ version: 1, taken_at: '2027-01-01T08:00:00Z', inputs: data }];
beforeEach(() => Object.assign(neon.state, {
  tables: { ...structuredClone(TABLES), experiment_snapshots: [] }, requests: [], failTable: null,
  rpc: { is_agent_operator: true, experiment_inputs: inputs() }
}));

async function openReports() {
  const elements = {};
  const element = (id) => {
    const classes = new Set(id === 'snapshot-save' ? ['hidden'] : []);
    const attributes = {};
    return {
      textContent: '', innerHTML: '', disabled: false, attributes, listeners: {},
      classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
      setAttribute: (k, v) => { attributes[k] = v; }, removeAttribute: (k) => delete attributes[k],
      addEventListener(type, fn) { this.listeners[type] = fn; }
    };
  };
  for (const [, id] of page.matchAll(/\bid="(live-[\w-]+|detail-[\w-]+|snapshot-save|main-content)"/g)) elements[id] = element(id);
  let start;
  const document = { getElementById: (id) => elements[id] ?? null, addEventListener: (_, fn) => { start = fn; } };
  const token = await neon.token();
  const window = { FinAIAuth: { getJwt: async () => token, clearTokens() {} } };
  const context = vm.createContext({ window, document, Intl, console: { error() {} }, fetch: (path, opts) => fetch(base + path, opts) });
  for (const file of ['finai-data.js', 'report-live.js']) vm.runInContext(await (await fetch(`${base}/shared/${file}`)).text(), context);
  start();
  while (!elements['live-status'].textContent || !elements['detail-status'].textContent) await new Promise((r) => setTimeout(r, 5));
  return elements;
}
const canSave = (el) => !el['snapshot-save'].classList.contains('hidden');

test('the page has no sample numbers of its own', () => {
  for (const sample of ['31,420', '6,240', '3.71', '1,420', '4.73', '86.40', '12/20', 'INC-02', 'אוקטובר']) assert.ok(!page.includes(sample), sample);
});

test('a final snapshot shows its value, its sources and the profit goal', async () => {
  neon.state.tables.experiment_snapshots = version(inputs());
  const el = await openReports();
  assert.equal(el['live-badge'].textContent, 'תמונת מצב סופית');
  assert.match(el['live-value'].textContent, /30,451\.95/);
  assert.match(el['live-holdings'].innerHTML, /Alpha Vantage.*בנק ישראל/);
  assert.ok(!el['live-holdings'].innerHTML.includes('<b>'), 'names from the database are escaped');
  assert.match(el['live-profit'].textContent, /^עומד ביעד/);
  assert.equal(canSave(el), false);
});

test('a missing price is shown as missing, the profit goal is not judged, and a new version can be saved', async () => {
  // A cutoff that already passed, whenever the test runs.
  const past = '2026-12-01T22:00:00+00:00';
  neon.state.tables.experiment_snapshots = version(inputs({ prices: [], as_of: past, portfolio: { initial_capital: 30000, experiment_start: '2026-11-29T14:30:00Z', experiment_end: past } }));
  neon.state.rpc.save_experiment_snapshot = 2;
  const el = await openReports();
  assert.equal(el['live-badge'].textContent, 'נשמרה, לא סופית');
  for (const id of ['live-value', 'live-pnl', 'live-profit']) assert.equal(el[id].textContent, 'לא ניתן להערכה', id);
  assert.match(el['live-holdings'].innerHTML, />חסר</);
  assert.match(el['live-incomplete'].innerHTML, /AAA: חסר מחיר/);
  assert.equal(canSave(el), true);
  await el['snapshot-save'].listeners.click();
  assert.equal(neon.state.requests.filter((r) => r.rpc === 'save_experiment_snapshot').length, 1);
});

test('before the cutoff there is a preview without a save button', async () => {
  neon.state.rpc.experiment_inputs = inputs({
    as_of: '2099-01-01T00:00:00Z',
    portfolio: { initial_capital: 30000, experiment_start: '2026-12-29T14:30:00Z', experiment_end: '2099-06-01T00:00:00Z' }
  });
  const el = await openReports();
  assert.equal(el['live-badge'].textContent, 'תצוגה מקדימה – הניסוי טרם הסתיים');
  assert.equal(el['live-profit'].textContent, 'לא ניתן להערכה');
  assert.equal(canSave(el), false);
});

test('a failed load shows no numbers and offers no export', async () => {
  neon.state.failTable = 'experiment_snapshots';
  const el = await openReports();
  assert.match(el['live-status'].textContent, /לא ניתן לטעון/);
  assert.equal(el['live-value'].textContent, '—');
  assert.equal(el['live-units'].innerHTML, '');
  assert.equal(el['main-content'].attributes['data-loaded'], undefined);
});

test('with no trades the short report still has every number, and the drawdown is 0', async () => {
  neon.state.rpc.experiment_inputs = inputs({ executions: [], stocks: [], prices: [], fx_rates: [] });
  const el = await openReports();
  for (const id of ['live-capital', 'live-value']) assert.match(el[id].textContent, /30,000/, id);
  assert.match(el['live-pnl'].textContent, /0\.00/);
  assert.match(el['live-costs'].textContent, /0\.00/);
  assert.match(el['live-units'].innerHTML, /תיק כולל.*טווח קצר.*טווח בינוני/);
  assert.match(el['detail-drawdown'].innerHTML, /0\.00/);
  assert.match(el['detail-risks'].innerHTML, /לא מוכיח/);
});

test('the detailed report shows a rejection with its reason, and a measure without data is not judged', async () => {
  neon.state.tables.portfolios = [{ experiment_start: '2026-12-01T00:00:00Z', experiment_end: '2099-01-01T00:00:00Z' }];
  neon.state.tables.recommendations = [{
    id: 1, scope: 'short', agent_d_decision: 'להמליץ', created_at: '2026-12-02T10:00:00Z', response_window_ends: '2026-12-02T11:00:00Z',
    user_status: 'נדחה', user_decided_at: '2026-12-02T10:12:00Z', rejection_reason: 'סיכון גבוה', rejection_note: '<i>x</i>',
    proposed_quantity: 3, is_synthetic: false, stocks: { ticker: 'AAA' }
  }];
  const el = await openReports();
  assert.match(el['detail-recommendations'].innerHTML, /סיכון גבוה.*12 דקות/);
  assert.ok(!el['detail-recommendations'].innerHTML.includes('<i>'), 'the note is escaped');
  assert.match(el['detail-metrics'].innerHTML, /הבנת ההמלצה.*לא ניתן להערכה/);
});

test('a failed detailed report does not hide the short one', async () => {
  neon.state.failTable = 'agent_runs';
  const el = await openReports();
  assert.match(el['detail-status'].textContent, /לא ניתן לטעון/);
  assert.equal(el['detail-recommendations'].innerHTML, '');
  assert.match(el['live-value'].textContent, /30,451/);
});
