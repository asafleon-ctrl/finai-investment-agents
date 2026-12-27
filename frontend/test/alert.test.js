// The opportunity alert says "declined" only after the server has saved it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../public/shared/opportunity-alert.js', import.meta.url), 'utf8');

function load(post) {
  const store = new Map();
  const window = { FinAIData: { post }, addEventListener() {} };
  const document = { readyState: 'loading', querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {} };
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  vm.runInNewContext(script, { window, document, localStorage, Intl, Date, setTimeout, clearTimeout, console, location: { search: '', pathname: '' } });
  return window.FinAIAlerts;
}
const refuse = (code) => async () => { throw Object.assign(new Error('x'), { code }); };

test('a decline is sent to the server with its reason', async () => {
  const sent = [];
  const text = await load(async (...args) => { sent.push(args); }).reject({ id: 'REC-9', recommendationId: 9, version: 1 }, 'high_risk');
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['recommendations/answer', { id: 9, answer: 'נדחה', reason: 'סיכון גבוה', note: null }]]);
  assert.match(text, /^ההצעה נדחתה/);
});

test('a refused decline and a demo alert are not reported as declined', async () => {
  for (const code of ['window_closed', undefined]) assert.match(await load(refuse(code)).reject({ id: 'REC-9', recommendationId: 9 }, null), /לא נשמרה/);
  assert.match(await load(() => assert.fail('demo must not be sent')).reject({ id: 'demo', recommendationId: null }, null), /להדגמה.*לא נשמרה/);
});
