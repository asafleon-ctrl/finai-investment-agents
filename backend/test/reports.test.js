import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateDetails } from '../src/reports.js';

const portfolio = { experiment_start: '2026-12-29T14:30:00Z', experiment_end: '2026-12-31T22:00:00Z' };
const rec = (id, change = {}) => ({
  id, scope: 'short', agent_d_decision: 'להמליץ', created_at: `2026-12-30T1${id}:00:00Z`, response_window_ends: `2026-12-30T1${id}:59:00Z`,
  user_status: 'ממתין', user_decided_at: null, rejection_reason: null, rejection_note: null, proposed_quantity: 5, is_synthetic: false,
  stocks: { ticker: 'NVDA' }, ...change
});
const details = (rows, extra = {}) => calculateDetails({ portfolio, recommendations: rows, executions: [], runs: [], ...extra }, Date.parse('2027-01-02T00:00:00Z'));

test('answers, response times and bought quantities', () => {
  const d = details([
    rec(0, { user_status: 'אושר', user_decided_at: '2026-12-30T10:10:00Z' }),
    rec(1, { user_status: 'נדחה', user_decided_at: '2026-12-30T11:30:00Z', rejection_reason: 'צורך בנזילות' }),
    rec(2),
    rec(3, { agent_d_decision: 'לפסול' })
  ], { executions: [{ recommendation_id: 0, side: 'buy', quantity: 2, executed_at: '2026-12-30T10:20:00Z' }] });
  assert.deepEqual(d.summary, { recommendations: 4, recommended: 3, approved: 1, rejected: 1, expired: 1, replaced: 0, answered: 2, medianResponseMinutes: 20 });
  assert.deepEqual(d.recommendations.map((r) => r.answer), ['אושר', 'נדחה', 'לא נענתה בזמן', null]);
  assert.deepEqual([d.recommendations[0].boughtQuantity, d.recommendations[1].boughtQuantity], [2, null]);
});

test('invented rows, rows outside the experiment and answers after the cutoff do not count', () => {
  const d = details([
    rec(0, { is_synthetic: true }),
    rec(1, { created_at: '2026-12-01T10:00:00Z' }),
    rec(2, { created_at: '2026-12-31T21:30:00Z', response_window_ends: '2026-12-31T22:30:00Z', user_status: 'אושר', user_decided_at: '2026-12-31T22:10:00Z' })
  ]);
  assert.deepEqual([d.summary.recommendations, d.summary.approved, d.summary.medianResponseMinutes], [1, 0, null]);
  assert.equal(d.recommendations[0].answer, 'ממתין');
});

test('only failed runs of the experiment are faults', () => {
  const runs = [{ status: 'failed', error: 'timeout', started_at: '2026-12-30T10:00:00Z' }, { status: 'done', started_at: '2026-12-30T11:00:00Z' },
    { status: 'failed', error: 'internal', started_at: '2026-12-01T10:00:00Z' }];
  assert.deepEqual(details([], { runs }).failures, [{ startedAt: '2026-12-30T10:00:00Z', error: 'timeout' }]);
});

test('a recommendation replaced inside its window is not counted as ignored', () => {
  const d = details([
    rec(0, { user_status: 'פג תוקף' }),
    rec(1, { replaces_id: 0, created_at: '2026-12-30T10:30:00Z', user_status: 'פג תוקף' }),
    // Created after the window of the one it replaces, so that one was left unanswered.
    rec(3, { replaces_id: 1 })
  ]);
  assert.deepEqual(d.recommendations.map((r) => r.answer), ['הוחלפה', 'לא נענתה בזמן', 'לא נענתה בזמן']);
  assert.deepEqual([d.summary.replaced, d.summary.expired], [1, 2]);
});
