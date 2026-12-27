import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, beforeEach, afterEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const DIR = new URL('../migrations/', import.meta.url);
let db;

/** A portfolio as it was before migration 0002: one recommendation of each decision. */
const OLD_DATA = `
  INSERT INTO app_users (display_name) VALUES ('בדיקה');
  INSERT INTO portfolios (user_id, experiment_start, experiment_end) VALUES (1, now() - interval '30 days', now() + interval '30 days');
  INSERT INTO scopes (portfolio_id, scope, initial_capital, review_threshold, pause_threshold) VALUES
    (1, 'total', 30000, 1500, 3000), (1, 'short', 20000, 1000, 2000), (1, 'medium', 10000, 500, 1000);
  INSERT INTO stocks (ticker, name, market, exchange, currency) VALUES
    ('AAA', 'A', 'IL', 'TASE', 'ILS'), ('BBB', 'B', 'US', 'NASDAQ', 'USD');
  INSERT INTO fx_rates (rate, as_of) VALUES (3.5, now() - interval '20 days'), (4, now());
  INSERT INTO diversification_policies (portfolio_id, proposed_at) VALUES (1, now() - interval '30 days');
  INSERT INTO recommendations (portfolio_id, stock_id, scope, agent_d_decision, agent_b_fact, rationale, proposed_quantity,
      reference_price, created_at, response_window_ends, user_status, user_decided_at) VALUES
    (1, 2, 'short', 'להמליץ', 'אירוע', 'נימוק', 10, 100, now() - interval '10 days', now() - interval '10 days' + interval '1 hour', 'אושר', now() - interval '10 days' + interval '5 minutes'),
    (1, 1, 'medium', 'לפסול', 'אירוע', 'נימוק', NULL, NULL, now() - interval '9 days', now() - interval '9 days' + interval '1 hour', 'פג תוקף', NULL);`;

before(async () => {
  db = new PGlite();
  await db.exec('CREATE ROLE authenticated; CREATE ROLE anonymous;');
  const files = (await readdir(DIR)).sort();
  for (const [i, file] of files.entries()) {
    await db.exec(await readFile(new URL(file, DIR), 'utf8'));
    if (i === 0) await db.exec(OLD_DATA);
  }
});
after(() => db.close());
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));

const refuses = (sql, reason) => assert.rejects(db.exec(sql), reason);
const approvePolicy = () => db.exec("UPDATE diversification_policies SET status = 'אושר', decided_at = now(), policy = '{}'");
const execute = ({ rec = 1, side = 'buy', quantity = 10, price = 100, fx = 3.5, amount, result = 'תקף', at = 'now()', checked = at } = {}) =>
  `INSERT INTO executions (recommendation_id, side, quantity, price, fx_rate, amount_ils, revalidated_at, revalidation_result, confirmed_by_user_at, executed_at)
   VALUES (${rec}, '${side}', ${quantity}, ${price}, ${fx}, ${amount ?? quantity * price * fx}, ${checked}, '${result}', ${at}, ${at})`;
const recommend = async (columns = {}) => {
  const row = { portfolio_id: 1, stock_id: 2, scope: 'short', agent_d_decision: 'להמליץ', rationale: 'נימוק', action: 'buy', main_risk: 'סיכון',
    holding_period: 'כמה ימים', change_conditions: 'תנאים', proposed_quantity: 1, reference_price: 100, proposed_amount_ils: 350, user_status: 'אושר', ...columns };
  const keys = Object.keys(row);
  const { rows } = await db.query(`INSERT INTO recommendations (${keys}, created_at, response_window_ends, user_decided_at)
    VALUES (${keys.map((_, i) => `$${i + 1}`)}, now() - interval '30 minutes', now(), now() - interval '20 minutes') RETURNING id`, Object.values(row));
  return rows[0].id;
};

test('existing recommendations get details that are marked as synthetic', async () => {
  const { rows } = await db.query('SELECT action, proposed_amount_ils, main_risk, is_synthetic FROM recommendations ORDER BY id');
  assert.equal(rows[0].action, 'buy');
  assert.equal(Number(rows[0].proposed_amount_ils), 3500); // the rate of that day, not the latest one
  assert.ok(rows[0].main_risk);
  assert.equal(rows[1].action, null);
  assert.ok(rows.every((r) => r.is_synthetic));
  const sources = await db.query('SELECT recommendation_id, is_synthetic, url FROM recommendation_sources');
  assert.deepEqual(sources.rows, [{ recommendation_id: 1, is_synthetic: true, url: null }]);
});

for (const field of ['action', 'main_risk', 'holding_period', 'change_conditions', 'proposed_quantity', 'proposed_amount_ils']) {
  test(`a recommendation without ${field} is refused`, () => assert.rejects(recommend({ [field]: null }), /recommendations_complete/));
}

test('a "hold" recommendation needs no quantity or amount', () =>
  recommend({ action: 'hold', proposed_quantity: null, proposed_amount_ils: null, reference_price: null }));

test('an approval after the response window is refused', () =>
  refuses("UPDATE recommendations SET user_decided_at = response_window_ends + interval '1 minute' WHERE id = 1", /approved_in_time/));

test('feedback belongs only to a rejection', async () => {
  await db.exec("UPDATE recommendations SET user_status = 'נדחה', rejection_reason = 'סיכון גבוה' WHERE id = 1");
  await refuses("UPDATE recommendations SET user_status = 'אושר' WHERE id = 1", /rejection_feedback/);
});

test('a valid trade is recorded once, and cannot be changed', async () => {
  await approvePolicy();
  await db.exec(execute());
  await db.exec('SAVEPOINT s');
  await refuses(execute(), /executions_recommendation_id_key/);
  await db.exec('ROLLBACK TO s');
  await refuses('UPDATE executions SET quantity = 1', /execution_is_final/);
});

test('no trade before the diversification policy is approved', () => refuses(execute(), /policy_not_approved/));

test('a newer policy proposal needs its own approval', async () => {
  await approvePolicy();
  await db.exec('INSERT INTO diversification_policies (portfolio_id, proposed_at) VALUES (1, now())');
  await refuses(execute(), /policy_not_approved/);
});

const TEN_PERCENT = "INSERT INTO risk_events (scope_id, level, drawdown_ils, triggered_at, action) VALUES (2, 10, 2000, now(), 'השהיה')";
const blocked = [
  ['a failed revalidation', /revalidation_result_check/, null, { result: 'לא תקף' }],
  ['a revalidation from before the approval', /revalidation_before_approval/, null, { checked: "now() - interval '11 days'" }],
  ['a rejected recommendation', /recommendation_not_approved/, "UPDATE recommendations SET user_status = 'נדחה' WHERE id = 1"],
  ['a recommendation agent D ruled out', /recommendation_not_approved/, null, { rec: 2 }],
  ['a missing recommendation', /recommendation_not_found/, null, { rec: 99 }],
  ['a trade in the other direction', /side_differs/, null, { side: 'sell' }],
  ['a trade while the user is unavailable', /user_unavailable/, "UPDATE app_users SET availability = 'לא זמין'"],
  ['an entry into a paused scope', /entries_paused/, "UPDATE scopes SET status = 'paused' WHERE scope = 'short'"],
  ['an entry while the whole portfolio is paused', /entries_paused/, "UPDATE scopes SET status = 'paused' WHERE scope = 'total'"],
  ['a trade after the experiment', /outside_experiment/, "UPDATE portfolios SET experiment_end = now() - interval '1 minute'"],
  ['a trade in the future', /outside_experiment/, null, { at: "now() + interval '1 day'" }],
  ['spending more cash than the scope has', /not_enough_cash/, null, { quantity: 58 }],
  ['a dollar stock without an exchange rate', /fx_rate_missing/, null, { fx: 1 }],
  ['an entry while a 10% event is open, even if the scope looks active', /entries_paused/, TEN_PERCENT],
  ['an entry after a 10% event closed without a documented decision', /entries_paused/, TEN_PERCENT + '; UPDATE risk_events SET resolved_at = now()'],
  ['an amount that does not match the price', /amount_check/, null, { amount: 1 }]
];
for (const [name, reason, setup, trade] of blocked) {
  test(`blocked: ${name}`, async () => {
    await approvePolicy();
    if (setup) await db.exec(setup);
    await refuses(execute(trade), reason);
  });
}

test('a documented decision reopens entries after a 10% event', async () => {
  await approvePolicy();
  await db.exec(TEN_PERCENT + "; UPDATE risk_events SET resolved_at = now(), resolution_note = 'החלטה מתועדת'");
  await db.exec(execute());
});

test('a recorded trade cannot be deleted', async () => {
  await approvePolicy();
  await db.exec(execute());
  await refuses('DELETE FROM executions', /execution_is_final/);
});

test('an approved policy must have content', () =>
  refuses("UPDATE diversification_policies SET status = 'אושר', decided_at = now()", /approval_complete/));

test('a 5% review does not block entries', async () => {
  await approvePolicy();
  await db.exec("UPDATE scopes SET status = 'review'");
  await db.exec(execute());
});

test('cash already spent counts, separately for each scope', async () => {
  await approvePolicy();
  await db.exec(execute({ quantity: 50 })); // 17,500 of 20,000
  const short = await recommend();
  const medium = await recommend({ scope: 'medium' });
  await db.exec(execute({ rec: medium }));
  await refuses(execute({ rec: short }), /not_enough_cash/);
});

test('selling is limited to the shares held, and stays open during a pause', async () => {
  await approvePolicy();
  await db.exec(execute());
  await db.exec("UPDATE scopes SET status = 'paused'");
  const [reduce, sell] = [await recommend({ action: 'reduce' }), await recommend({ action: 'sell' })];
  await db.exec(execute({ rec: reduce, side: 'sell', quantity: 4 }));
  await refuses(execute({ rec: sell, side: 'sell', quantity: 7 }), /not_enough_shares/);
});

test('a sale at a price that is not a number is refused', async () => {
  await approvePolicy();
  await db.exec(execute());
  const sell = await recommend({ action: 'sell' });
  await refuses(execute({ rec: sell, side: 'sell', quantity: 1, price: "'NaN'", amount: "'NaN'" }), /not_nan/);
});

test('a replaced recommendation cannot be executed', async () => {
  await approvePolicy();
  await recommend({ version: 2, replaces_id: 1 });
  await refuses(execute(), /recommendation_replaced/);
});

test('signed-in users can only read, and visitors cannot even read', async () => {
  const { rows } = await db.query(`SELECT c.relname, c.relrowsecurity AS rls,
      has_table_privilege('authenticated', c.oid, 'SELECT') AS user_reads,
      has_table_privilege('authenticated', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') AS user_writes,
      has_table_privilege('anonymous', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS visitor
    FROM pg_class c WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`);
  assert.equal(rows.length, 14);
  for (const { relname, ...access } of rows) {
    assert.deepEqual(access, { rls: true, user_reads: true, user_writes: false, visitor: false }, relname);
  }
});
