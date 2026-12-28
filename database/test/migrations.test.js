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
  // 0015 moves the invented rows that these tests use; clean-portfolio.test.js covers it.
  const files = (await readdir(DIR)).sort().filter((f) => !f.startsWith('0015'));
  for (const [i, file] of files.entries()) {
    await db.exec(await readFile(new URL(file, DIR), 'utf8'));
    if (i === 0) await db.exec(OLD_DATA);
  }
  await db.exec("UPDATE stocks SET sector = 'טכנולוגיה'");
});
after(() => db.close());
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));

const refuses = (sql, reason) => assert.rejects(db.exec(sql), reason);
const approveCosts = () => db.exec("UPDATE cost_models SET status = 'אושר', decided_at = now()");
const approvePolicy = () => db.exec("UPDATE cost_models SET status = 'אושר', decided_at = now(); UPDATE diversification_policies SET status = 'אושר', decided_at = now(), policy = '{\"max_sector_pct\": 100}'");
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

test('no trade before the diversification policy is approved', async () => {
  await approveCosts();
  await refuses(execute(), /policy_not_approved/);
});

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
  assert.equal(rows.length, 19);
  for (const { relname, ...access } of rows) {
    // The list of operators stays private.
    assert.deepEqual(access, { rls: true, user_reads: relname !== 'agent_operators', user_writes: false, visitor: false }, relname);
  }
});

// ---------- trade costs (0006) ----------
const costs = async (rec = 1) => {
  const { rows } = await db.query('SELECT fee_ils, fx_cost_ils, cost_model_id FROM executions WHERE recommendation_id = $1', [rec]);
  return [Number(rows[0].fee_ils), Number(rows[0].fx_cost_ils), rows[0].cost_model_id];
};

test('each trade keeps its commission and conversion cost, calculated by the database', async () => {
  await approvePolicy();
  await db.exec(execute({ quantity: 50 })); // 17,500
  assert.deepEqual(await costs(), [14, 26.25, 1]);
  const ils = await recommend({ stock_id: 1, scope: 'medium' });
  await db.exec(execute({ rec: ils, quantity: 1, fx: 1 })); // 100: the minimum commission, and no conversion
  assert.deepEqual(await costs(ils), [2, 0, 1]);
});

test('costs sent by the caller are ignored', async () => {
  await approvePolicy();
  await db.exec(execute().replace('amount_ils,', 'amount_ils, fee_ils, fx_cost_ils,').replace('3500,', '3500, 0, 0,'));
  assert.deepEqual(await costs(), [2.8, 5.25, 1]);
});

test('no trade before the latest cost model is approved', async () => {
  await approvePolicy();
  await db.exec('INSERT INTO cost_models (portfolio_id, fee_rate, fee_min_ils, fx_cost_rate) VALUES (1, 0, 0, 0)');
  await refuses(execute(), /cost_model_not_approved/);
});

test('a purchase that fits only without its costs is refused', async () => {
  await approvePolicy();
  await refuses(execute({ quantity: 200, fx: 1.01, price: 99 }), /not_enough_cash/); // 19,998 of 20,000
});

test('costs already paid count in the cash of the next purchase', async () => {
  await approvePolicy();
  await db.exec(execute({ quantity: 50 })); // 17,500 + 40.25, so 2,459.75 are left
  const next = await recommend({ stock_id: 1 });
  await db.exec('SAVEPOINT s');
  await refuses(execute({ rec: next, quantity: 1, price: 2458, fx: 1 }), /not_enough_cash/); // with its commission: 2,460
  await db.exec('ROLLBACK TO s');
  await db.exec(execute({ rec: next, quantity: 1, price: 2457.75, fx: 1 }));
});

test('a sale whose costs would make the cash negative is refused', async () => {
  await approvePolicy();
  await db.exec("UPDATE cost_models SET fee_min_ils = 0, fee_rate = 0, fx_cost_rate = 0");
  await db.exec(execute({ rec: 1, quantity: 200, price: 100, fx: 1.0 }).replace('100, 1,', '50, 2,')); // all of the 20,000
  await db.exec('UPDATE cost_models SET fee_min_ils = 5');
  const sell = await recommend({ action: 'sell' });
  await refuses(execute({ rec: sell, side: 'sell', quantity: 1, price: 1, fx: 2 }), /not_enough_cash/);
});

test('a cost model cannot be decided without a date, or hold a number that is not one', async () => {
  await db.exec('SAVEPOINT s');
  await refuses("UPDATE cost_models SET status = 'אושר'", /cost_models_check/);
  await db.exec('ROLLBACK TO s');
  await refuses("UPDATE cost_models SET fee_rate = 'NaN'", /fee_rate_check/);
});

// ---------- agent runs (0005) ----------
const OWNER = `INSERT INTO agent_operators (user_sub) VALUES ('owner'); SET LOCAL request.jwt.claims = '{"sub":"owner"}'; SET LOCAL ROLE authenticated;`;
const one = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];
const start = () => one("SELECT start_agent_run('BBB', 'short')");
const FINDINGS = [
  { agent: 'ב׳', kind: 'עובדה', topic: 'דוח', content: 'תוכן', effect: 'חיובית', source_title: 'כותרת', source_url: 'https://www.example.com/a', published_on: '2026-01-01' },
  { agent: 'א׳', kind: 'לא ידוע', topic: 'פער', content: 'תוכן', effect: 'לא ברורה', source_title: null, source_url: null, published_on: null }
];
const REC = { decision: 'להמליץ', rationale: 'נימוק', action: 'buy', quantity: 2, price: 100, amount_ils: 700, main_risk: 'סיכון', holding_period: 'ימים', change_conditions: 'תנאים' };
const finish = (run, rec = REC, findings = FINDINGS) =>
  one('SELECT finish_agent_run($1, $2, $3, $4)', [run, { usage: {} }, JSON.stringify(findings), rec]);
const answer = (id, value, reason = null) => db.query('SELECT decide_recommendation($1, $2, $3, NULL)', [id, value, reason]);

test('a run is saved with its findings, sources and a waiting recommendation', async () => {
  await db.exec(OWNER);
  const id = await finish(await start());
  const rec = (await db.query('SELECT * FROM recommendations WHERE id = $1', [id])).rows[0];
  assert.deepEqual([rec.user_status, rec.version, rec.is_synthetic, rec.proposed_quantity], ['ממתין', 1, false, 2]);
  assert.equal(rec.response_window_ends - rec.created_at, 3600_000);
  assert.deepEqual((await db.query('SELECT publisher, kind FROM recommendation_sources WHERE recommendation_id = $1', [id])).rows, [{ publisher: 'example.com', kind: 'עובדה' }]);
  assert.equal(await one('SELECT count(*)::int FROM agent_findings'), 2);
  assert.equal(await one('SELECT status FROM agent_runs'), 'done');
});

test('only an operator may start, save or answer, and nobody may write to the tables', async () => {
  await db.exec("INSERT INTO agent_operators (user_sub) VALUES ('owner'); SET LOCAL ROLE authenticated; SAVEPOINT s");
  for (const claims of ['{"sub":"someone"}', '{"sub":null}', '{}', '']) {
    for (const sql of ["SELECT start_agent_run('BBB', 'short')", "SELECT finish_agent_run(1, '{}', '[]', '{}')", "SELECT fail_agent_run(1, 'x', '{}')", "SELECT decide_recommendation(1, 'אושר', NULL, NULL)"]) {
      await db.exec(`SET LOCAL request.jwt.claims = '${claims}'`);
      await refuses(sql, /not_operator/);
      await db.exec('ROLLBACK TO s');
    }
  }
  for (const sql of ["INSERT INTO agent_operators VALUES ('someone')", 'SELECT * FROM agent_operators', 'DELETE FROM agent_runs', "UPDATE recommendations SET user_status = 'נדחה'", 'DELETE FROM agent_findings']) {
    await refuses(sql, /permission denied/);
    await db.exec('ROLLBACK TO s');
  }
  await db.exec('SET LOCAL ROLE anonymous');
  await refuses("SELECT start_agent_run('BBB', 'short')", /permission denied/);
});

test('one run at a time, five a day, and an interrupted run does not block', async () => {
  await db.exec(OWNER);
  await start();
  await db.exec('SAVEPOINT s');
  await refuses("SELECT start_agent_run('BBB', 'short')", /already_running/);
  await db.exec("ROLLBACK TO s; RESET ROLE; UPDATE agent_runs SET started_at = now() - interval '11 minutes'; SET LOCAL ROLE authenticated");
  for (let i = 0; i < 4; i++) await db.query("SELECT fail_agent_run($1, 'x', '{}')", [await start()]);
  assert.equal(await one("SELECT error FROM agent_runs ORDER BY id LIMIT 1"), 'interrupted');
  await refuses("SELECT start_agent_run('BBB', 'short')", /daily_limit/);
});

test('no run while the user is unavailable, or for an unknown stock', async () => {
  await db.exec(OWNER + 'SAVEPOINT s');
  await refuses("SELECT start_agent_run('ZZZ', 'short')", /unknown_stock/);
  await db.exec("ROLLBACK TO s; RESET ROLE; UPDATE app_users SET availability = 'לא זמין'; SET LOCAL ROLE authenticated");
  await refuses("SELECT start_agent_run('BBB', 'short')", /user_unavailable/);
});

test('a bad result saves nothing', async () => {
  await db.exec(OWNER);
  const run = await start();
  await db.exec('SAVEPOINT s');
  await assert.rejects(finish(run, { ...REC, main_risk: null }), /recommendations_complete/);
  await db.exec('ROLLBACK TO s');
  await assert.rejects(finish(run, REC, [{ ...FINDINGS[0], source_url: null }]), /agent_findings/);
  await db.exec('ROLLBACK TO s');
  await assert.rejects(finish(run, REC, [{ ...FINDINGS[0], source_url: 'javascript:alert(1)' }]), /source_url/);
  await db.exec('ROLLBACK TO s');
  assert.equal(await one('SELECT count(*)::int FROM agent_findings'), 0);
});

test('a second run replaces the first answer', async () => {
  await db.exec(OWNER);
  const first = await finish(await start());
  const second = await finish(await start(), { decision: 'להמשיך לעקוב', rationale: 'נימוק' });
  const { rows } = await db.query('SELECT user_status, version, replaces_id FROM recommendations WHERE id IN ($1, $2) ORDER BY id', [first, second]);
  assert.deepEqual(rows, [{ user_status: 'פג תוקף', version: 1, replaces_id: null }, { user_status: 'ממתין', version: 2, replaces_id: first }]);
});

test('an answer is recorded once, in time, and never executes', async () => {
  await db.exec(OWNER);
  const id = await finish(await start());
  await db.exec('SAVEPOINT s');
  await answer(id, 'נדחה', 'סיכון גבוה');
  assert.equal(await one('SELECT rejection_reason FROM recommendations WHERE id = $1', [id]), 'סיכון גבוה');
  await db.exec('ROLLBACK TO s');
  await answer(id, 'אושר');
  assert.equal(await one('SELECT count(*)::int FROM executions'), 0);
  await db.exec('SAVEPOINT s2');
  await assert.rejects(answer(id, 'נדחה'), /already_decided/);
  await db.exec('ROLLBACK TO s2');
  await assert.rejects(answer(1, 'נדחה'), /nothing_to_decide/); // demo data
  await db.exec(`ROLLBACK TO s; RESET ROLE; UPDATE recommendations SET created_at = now() - interval '2 hours', response_window_ends = now() - interval '1 hour' WHERE id = ${id}; SET LOCAL ROLE authenticated`);
  await assert.rejects(answer(id, 'אושר'), /window_closed/);
});

const save = (prices, fx = null) => db.query('SELECT save_market_data($1, $2)', [JSON.stringify(prices), JSON.stringify(fx)]);
const CLOSE = { stock_id: 2, price: 101.5, as_of: '2026-01-05T21:00:00Z' };
const RATE = { rate: 3.3, as_of: '2026-01-05T13:00:00Z' };

test('real market data is saved with its source and fetch time, and invented rows stay as they were', async () => {
  await db.exec(`INSERT INTO prices (stock_id, price, as_of) VALUES (2, 999, '${CLOSE.as_of}')`);
  await db.exec(OWNER);
  await save([CLOSE], RATE);
  await save([{ ...CLOSE, price: 102 }], RATE); // the source corrected itself
  const { rows } = await db.query('SELECT price::float, source, fetched_at IS NOT NULL AS fetched FROM prices WHERE stock_id = 2 AND as_of = $1 ORDER BY source', [CLOSE.as_of]);
  assert.deepEqual(rows, [{ price: 102, source: 'Alpha Vantage', fetched: true }, { price: 999, source: 'synthetic', fetched: false }]);
  const fx = await db.query('SELECT rate::float, source FROM fx_rates WHERE fetched_at IS NOT NULL');
  assert.deepEqual(fx.rows, [{ rate: 3.3, source: 'בנק ישראל' }]);
});

test('only an operator saves market data, and only possible values of US stocks', async () => {
  await db.exec("INSERT INTO agent_operators (user_sub) VALUES ('owner'); SET LOCAL ROLE authenticated; SAVEPOINT s");
  await db.exec(`SET LOCAL request.jwt.claims = '{"sub":"someone"}'`);
  await assert.rejects(save([CLOSE], RATE), /not_operator/);
  const bad = [
    [{ ...CLOSE, stock_id: 1 }], [{ ...CLOSE, stock_id: 99 }], [{ ...CLOSE, price: 0 }], [{ ...CLOSE, price: -1 }],
    [{ ...CLOSE, price: 'NaN' }], [{ ...CLOSE, price: null }], [{ ...CLOSE, as_of: '2099-01-01T00:00:00Z' }]
  ];
  const attempts = [...bad.map((p) => [p, null, /bad_price/]),
    ...[{ rate: 0 }, { rate: 'NaN' }, { rate: null }, { rate: 3.3 }, { ...RATE, as_of: '2099-01-01T00:00:00Z' }].map((fx) => [[], fx, /bad_rate/])];
  for (const [prices, fx, reason] of attempts) {
    await db.exec(`ROLLBACK TO s; SET LOCAL request.jwt.claims = '{"sub":"owner"}'`);
    await assert.rejects(save(prices, fx), reason, JSON.stringify([prices, fx]));
  }
  await db.exec('ROLLBACK TO s');
  await refuses("INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (2, 1, now(), 'Alpha Vantage', now())", /permission denied/);
});

// ---------- end of the experiment snapshot (0012) ----------
const endExperiment = () => db.exec("UPDATE portfolios SET experiment_end = now() - interval '1 minute'");
const saveSnapshot = () => one('SELECT save_experiment_snapshot()');
const inputs = () => one('SELECT experiment_inputs()');
/** A real (not demo) purchase made two days ago, with prices and rates around the cutoff. */
async function realTrade() {
  await approvePolicy();
  const rec = await recommend();
  await db.query("UPDATE recommendations SET created_at = now() - interval '3 days', response_window_ends = now() - interval '3 days' + interval '1 hour', user_decided_at = now() - interval '3 days' WHERE id = $1", [rec]);
  await db.exec(execute({ rec, at: "now() - interval '2 days'" }));
  await db.exec(`INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES
      (2, 120, now() - interval '1 day', 'Alpha Vantage', now()), (2, 130, now(), 'Alpha Vantage', now()), (2, 999, now() - interval '2 hours', 'synthetic', NULL);
    INSERT INTO fx_rates (rate, as_of, source, fetched_at) VALUES (3.6, now() - interval '1 day', 'בנק ישראל', now()), (3.9, now(), 'בנק ישראל', now())`);
  return rec;
}

test('the inputs hold real trades, and the last real price and rate up to the cutoff', async () => {
  await realTrade();
  await db.exec(execute({ at: "now() - interval '1 day'" })); // the demo recommendation of the old data
  await endExperiment();
  const data = await inputs();
  assert.deepEqual(data.executions.map((e) => [e.scope, e.stock_id, e.quantity, e.amount_ils, e.fee_ils]), [['short', 2, 10, 3500, 2.8]]);
  assert.deepEqual(data.prices.map((p) => p.price), [120]); // not the later one, not the invented one
  assert.deepEqual(data.fx_rates.map((f) => f.rate), [3.6]);
  assert.deepEqual(data.stocks.map((s) => s.ticker), ['BBB']);
  assert.equal(data.scopes.length, 3);
});

test('a trade at the cutoff or later is left out, and a price of the cutoff itself counts', async () => {
  await realTrade();
  await db.exec("UPDATE portfolios SET experiment_end = (SELECT executed_at FROM executions LIMIT 1)");
  assert.deepEqual((await inputs()).executions, []);
  await db.exec("UPDATE portfolios SET experiment_end = (SELECT as_of FROM prices WHERE price = 120)");
  const data = await inputs();
  assert.equal(data.executions.length, 1);
  assert.deepEqual(data.prices.map((p) => p.price), [120]);
});

test('only an operator saves a snapshot, only after the cutoff, and it cannot be changed', async () => {
  await realTrade();
  await db.exec(OWNER + 'SAVEPOINT s');
  await refuses('SELECT save_experiment_snapshot()', /experiment_not_over/);
  await db.exec('ROLLBACK TO s; RESET ROLE');
  await endExperiment();
  await db.exec(`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '{"sub":"someone"}'; SAVEPOINT s2`);
  await refuses('SELECT save_experiment_snapshot()', /not_operator/);
  await db.exec(`ROLLBACK TO s2; SET LOCAL request.jwt.claims = '{"sub":"owner"}'`);
  assert.deepEqual([await saveSnapshot(), await saveSnapshot()], [1, 2]);
  await db.exec('RESET ROLE; SAVEPOINT s3');
  for (const sql of ['UPDATE experiment_snapshots SET inputs = \'{}\'', 'DELETE FROM experiment_snapshots', 'TRUNCATE experiment_snapshots']) {
    await refuses(sql, /snapshot_is_final/);
    await db.exec('ROLLBACK TO s3');
  }
  await db.exec(`INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (2, 500, now() - interval '1 hour', 'Alpha Vantage', now())`);
  assert.equal(await one("SELECT inputs -> 'prices' -> 0 ->> 'price' FROM experiment_snapshots WHERE version = 1"), '120.0000');
});

test('the database keeps at most 20 versions, and a visitor cannot read the inputs', async () => {
  await endExperiment();
  await db.exec(OWNER);
  for (let i = 0; i < 20; i++) await saveSnapshot();
  await db.exec('SAVEPOINT s');
  await refuses('SELECT save_experiment_snapshot()', /too_many_snapshots/);
  await db.exec('ROLLBACK TO s; SET LOCAL ROLE anonymous; SAVEPOINT s2');
  await refuses('SELECT experiment_inputs()', /permission denied/);
  await db.exec('ROLLBACK TO s2');
  await refuses('SELECT save_experiment_snapshot()', /permission denied/);
});

// ---------- diversification policy (0008) ----------
const POLICY = { max_stock_pct: 25, max_sector_pct: 40, min_holdings: 3, max_holdings: 6, rationale: 'נימוק' };
const propose = async (policy = POLICY) => Object.values((await db.query('SELECT propose_policy($1)', [JSON.stringify(policy)])).rows[0])[0];
const decide = (id, value) => db.query('SELECT decide_policy($1, $2)', [id, value]);
const asOperator = () => db.exec(OWNER);
const asOwner = () => db.exec('RESET ROLE');
const buy = async () => {
  await asOwner();
  await db.exec('SAVEPOINT buy');
  try {
    await db.exec(execute());
    return 'bought';
  } catch (err) {
    return err.message;
  } finally {
    await db.exec('ROLLBACK TO buy; SET LOCAL ROLE authenticated');
  }
};

test('no purchase without an approved policy, and a purchase after the approval', async () => {
  await approveCosts();
  await asOperator();
  assert.equal(await buy(), 'policy_not_approved'); // only the old open proposal
  const first = await propose();
  assert.equal(await buy(), 'policy_not_approved');
  await decide(first, 'נדחה');
  assert.equal(await buy(), 'policy_not_approved');
  const second = await propose();
  await decide(second, 'אושר');
  assert.equal(await buy(), 'bought');
  await propose(); // a newer proposal needs its own approval
  assert.equal(await buy(), 'policy_not_approved');
  const { rows } = await db.query('SELECT status, decided_at IS NOT NULL AS dated FROM diversification_policies WHERE id >= $1 ORDER BY id', [first]);
  assert.deepEqual(rows.map((r) => [r.status, r.dated]), [['נדחה', true], ['אושר', true], ['הצעה – ממתין לאישור', false]]);
});

test('a saved proposal or decision cannot be changed or removed, even by the owner', async () => {
  await asOperator();
  const approved = await propose();
  await decide(approved, 'אושר');
  const open = await propose();
  await asOwner();
  await db.exec('SAVEPOINT s');
  for (const sql of [
    `DELETE FROM diversification_policies WHERE id = ${open}`, 'TRUNCATE diversification_policies CASCADE',
    `UPDATE diversification_policies SET status = 'נדחה' WHERE id = ${approved}`,
    `UPDATE diversification_policies SET policy = '{}' WHERE id = ${open}`,
    `UPDATE diversification_policies SET proposed_at = now() - interval '1 year' WHERE id = ${open}`
  ]) {
    await db.exec('ROLLBACK TO s');
    await refuses(sql, /policy_is_final/);
  }
  await db.exec('ROLLBACK TO s');
  await refuses("INSERT INTO diversification_policies (portfolio_id, status, proposed_at) VALUES (1, 'נדחה', now())", /decision_dated/);
});

test('only an operator proposes or decides, once, and only the latest proposal', async () => {
  await asOperator();
  const first = await propose();
  const second = await propose();
  await db.exec('SAVEPOINT s');
  await assert.rejects(decide(first, 'אושר'), /policy_replaced/);
  await db.exec('ROLLBACK TO s');
  await assert.rejects(decide(second, 'אולי'), /bad_answer/);
  await db.exec('ROLLBACK TO s');
  await decide(second, 'אושר');
  await db.exec('SAVEPOINT s2');
  await assert.rejects(decide(second, 'נדחה'), /already_decided/);
  await db.exec(`ROLLBACK TO s2; SET LOCAL request.jwt.claims = '{"sub":"someone"}'`);
  await assert.rejects(propose(), /not_operator/);
  await db.exec('ROLLBACK TO s2; SET LOCAL request.jwt.claims = \'{"sub":"someone"}\'');
  await assert.rejects(decide(second, 'נדחה'), /not_operator/);
  await db.exec('ROLLBACK TO s2');
  await refuses("INSERT INTO diversification_policies (portfolio_id, proposed_at) VALUES (1, now())", /permission denied/);
});

test('an impossible policy is not saved, and at most five are proposed a day', async () => {
  await asOperator();
  await db.exec('SAVEPOINT s');
  const bad = [null, [], {}, { ...POLICY, max_stock_pct: 100 }, { ...POLICY, max_stock_pct: 0 }, { ...POLICY, max_stock_pct: '25' },
    { ...POLICY, max_sector_pct: 10 }, { ...POLICY, max_sector_pct: 120 }, { ...POLICY, min_holdings: 0 }, { ...POLICY, min_holdings: 2.5 },
    { ...POLICY, max_holdings: 2 }, { ...POLICY, max_holdings: 99 }, { ...POLICY, rationale: ' ' }, { ...POLICY, max_holdings: undefined }];
  for (const policy of bad) {
    await db.exec('ROLLBACK TO s');
    await assert.rejects(propose(policy), /bad_policy/, JSON.stringify(policy));
  }
  await db.exec('ROLLBACK TO s');
  for (let i = 0; i < 5; i++) await propose();
  await assert.rejects(propose(), /daily_limit/);
});

// ---------- recording a purchase (0013) ----------
const record = async (id, quantity, total) => Object.values((await db.query('SELECT record_purchase($1, $2, $3)', [id, quantity, total])).rows[0])[0];
/** A portfolio that may buy at a real price of 100 and a rate of 3.5; returns an approved recommendation. */
const readyToBuy = async (policy = POLICY) => {
  await db.exec('DELETE FROM fx_rates; DELETE FROM prices');
  await db.query("UPDATE cost_models SET status = 'אושר', decided_at = now()");
  await db.query("INSERT INTO diversification_policies (portfolio_id, policy, proposed_at, status, decided_at) VALUES (1, $1, now(), 'אושר', now())", [JSON.stringify(policy)]);
  await db.exec(`INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (2, 90, now() - interval '3 days', 'Alpha Vantage', now()), (2, 100, now() - interval '1 day', 'Alpha Vantage', now());
    INSERT INTO prices (stock_id, price, as_of) VALUES (2, 1, now() - interval '1 hour');
    INSERT INTO fx_rates (pair, rate, as_of, source, fetched_at) VALUES ('USD/ILS', 3.5, now() - interval '1 day', 'בנק ישראל', now())`);
  return recommend({ is_synthetic: false, proposed_quantity: 10, proposed_amount_ils: 3500 });
};
const TOTAL = 3508.05; // 3,500 + 2.80 + 5.25

test('a purchase saves the trade and the holding together, at the newest real price', async () => {
  const rec = await readyToBuy();
  await asOperator();
  const id = await record(rec, 10, TOTAL);
  const [trade] = (await db.query('SELECT *, price_as_of < now() AND fx_as_of < now() AS dated FROM executions WHERE id = $1', [id])).rows;
  assert.deepEqual([trade.recommendation_id, trade.side, trade.quantity, Number(trade.price), Number(trade.fx_rate), Number(trade.amount_ils), Number(trade.fee_ils), Number(trade.fx_cost_ils), trade.dated],
    [rec, 'buy', 10, 100, 3.5, 3500, 2.8, 5.25, true]);
  const { rows } = await db.query('SELECT stock_id, scope, quantity, avg_cost::float, cost_ils::float FROM holdings');
  assert.deepEqual(rows, [{ stock_id: 2, scope: 'short', quantity: 10, avg_cost: 100, cost_ils: 3500 }]);
});

test('a second purchase of the same stock joins the holding, and a recommendation is bought once', async () => {
  const rec = await readyToBuy();
  const more = await recommend({ is_synthetic: false });
  await asOperator();
  await record(rec, 10, TOTAL);
  await db.exec("SAVEPOINT s");
  await assert.rejects(record(rec, 10, TOTAL), /already_bought/);
  await db.exec("ROLLBACK TO s; RESET ROLE; INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (2, 120, now() - interval '1 hour', 'Alpha Vantage', now()); SET LOCAL ROLE authenticated");
  await record(more, 1, 422.63); // 420 + the minimum of 2 + 0.63
  const { rows } = await db.query('SELECT quantity, avg_cost::float, cost_ils::float FROM holdings');
  assert.deepEqual(rows, [{ quantity: 11, avg_cost: 101.8182, cost_ils: 3920 }]);
});

test('a purchase is refused, and saves nothing, when it breaks a rule of its own', async () => {
  const rec = await readyToBuy();
  const sample = await recommend({ is_synthetic: true });
  const sale = await recommend({ is_synthetic: false, action: 'sell' });
  await db.exec("INSERT INTO agent_operators (user_sub) VALUES ('owner'); SAVEPOINT s");
  const cases = [
    ['not_operator', '', [rec, 10, TOTAL], '{"sub":"someone"}'],
    ['bad_purchase', '', [rec, 0, TOTAL]], ['bad_purchase', '', [rec, 10, null]], ['bad_purchase', '', [rec, 1000001, TOTAL]],
    ['nothing_to_buy', '', [sample, 10, TOTAL]], ['nothing_to_buy', '', [sale, 10, TOTAL]], ['nothing_to_buy', '', [9999, 10, TOTAL]],
    ['total_changed', '', [rec, 10, TOTAL - 0.01]], ['total_changed', '', [rec, 10, 'NaN']],
    ['total_changed', "INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (2, 101, now() - interval '1 hour', 'Alpha Vantage', now())", [rec, 10, TOTAL]],
    ['no_current_price', "DELETE FROM prices WHERE fetched_at IS NOT NULL", [rec, 10, TOTAL]],
    ['no_current_price', "UPDATE prices SET as_of = as_of - interval '5 days'", [rec, 10, TOTAL]],
    ['no_current_price', "UPDATE fx_rates SET as_of = as_of - interval '5 days'", [rec, 10, TOTAL]],
    ['policy_not_approved', "INSERT INTO diversification_policies (portfolio_id, proposed_at) VALUES (1, now() + interval '1 second')", [rec, 10, TOTAL]],
    ['over_policy', '', [rec, 15, 5264.08]], // 26.25% of 20,000, and the limit is 25%
    ['over_policy', "INSERT INTO holdings (portfolio_id, stock_id, scope, quantity, avg_cost, cost_ils, opened_at) VALUES (1, 2, 'short', 5, 100, 1750, now())", [rec, 10, TOTAL]],
    ['entries_paused', "UPDATE scopes SET status = 'paused' WHERE scope = 'short'", [rec, 10, TOTAL]]
  ];
  for (const [reason, sql, args, claims = '{"sub":"owner"}'] of cases) {
    await db.exec(`${sql}; SET LOCAL request.jwt.claims = '${claims}'; SET LOCAL ROLE authenticated`);
    await assert.rejects(record(...args), new RegExp(reason), JSON.stringify([reason, sql, args]));
    await db.exec('ROLLBACK TO s');
  }
  assert.deepEqual((await db.query('SELECT (SELECT count(*)::int FROM executions) AS trades, (SELECT count(*)::int FROM holdings) AS held')).rows, [{ trades: 0, held: 0 }]);
});

test('the number of stocks is limited by the policy, and a stock already held is not counted twice', async () => {
  const rec = await readyToBuy({ ...POLICY, min_holdings: 1, max_holdings: 1 });
  await db.exec("INSERT INTO holdings (portfolio_id, stock_id, scope, quantity, avg_cost, cost_ils, opened_at) VALUES (1, 1, 'medium', 1, 10, 10, now())");
  await asOperator();
  await db.exec('SAVEPOINT s');
  await assert.rejects(record(rec, 10, TOTAL), /over_policy/);
  await db.exec("ROLLBACK TO s; RESET ROLE; UPDATE holdings SET stock_id = 2; SET LOCAL ROLE authenticated");
  await record(rec, 10, TOTAL);
});

test('visitors cannot record, and users cannot write to the tables themselves', async () => {
  const rec = await readyToBuy();
  await asOperator();
  await db.exec('SAVEPOINT s');
  for (const sql of ['UPDATE holdings SET quantity = 1', "INSERT INTO holdings (portfolio_id, stock_id, scope, quantity, avg_cost, cost_ils, opened_at) VALUES (1, 2, 'short', 1, 1, 1, now())", execute({ rec })]) {
    await refuses(sql, /permission denied/);
    await db.exec('ROLLBACK TO s');
  }
  await db.exec('SET LOCAL ROLE anonymous');
  await assert.rejects(record(rec, 10, TOTAL), /permission denied/);
});

// ---------- the sector limit (0014) ----------
// The short scope holds 20,000, so 40% of it is 8,000. The purchase itself is 3,500.
const SECTOR = { ...POLICY, max_stock_pct: 20, max_sector_pct: 40 };
/** A real trade in another stock of the same sector, bought at 50 and worth 100 now. */
const holdOther = async (quantity, { side = 'buy', ...columns } = {}) => {
  await db.exec("INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (1, 100, now() - interval '1 day', 'בדיקה', now()) ON CONFLICT DO NOTHING");
  const rec = await recommend({ stock_id: 1, is_synthetic: false, ...columns });
  await db.exec(execute({ rec, side, quantity, price: 50, fx: 1 }));
};
const allowed = async (rec) => {
  await asOperator();
  await record(rec, 10, TOTAL);
};
const blockedBy = async (rec, reason) => {
  await asOperator();
  await assert.rejects(record(rec, 10, TOTAL), reason);
};

test('a sector exactly at the limit is allowed, by the current price of what is held', async () => {
  const rec = await readyToBuy(SECTOR);
  await holdOther(45);
  await allowed(rec);
});

test('a sector above the limit is refused', async () => {
  const rec = await readyToBuy(SECTOR);
  await holdOther(46);
  await blockedBy(rec, /over_sector/);
});

test('another sector, another scope, an invented trade and a sold share do not count', async () => {
  const rec = await readyToBuy(SECTOR);
  await db.exec("UPDATE stocks SET sector = 'אנרגיה' WHERE id = 1");
  await holdOther(100);
  await db.exec("UPDATE stocks SET sector = 'טכנולוגיה' WHERE id = 1");
  await db.exec("UPDATE recommendations SET is_synthetic = true WHERE stock_id = 1");
  await holdOther(20, { scope: 'medium' });
  await allowed(rec);
});

test('a sale frees room in the sector', async () => {
  const rec = await readyToBuy(SECTOR);
  await holdOther(45);
  await holdOther(1, { action: 'sell', side: 'sell' });
  await db.exec("UPDATE prices SET price = 102 WHERE stock_id = 1"); // 44 shares are 4,488: 7,988 together
  await allowed(rec);
});

test('a missing sector or price blocks, because the limit cannot be verified', async () => {
  const rec = await readyToBuy(SECTOR);
  await holdOther(1);
  await asOperator();
  await db.exec('SAVEPOINT s');
  for (const [sql, reason] of [
    ['UPDATE stocks SET sector = NULL WHERE id = 2', /no_sector/],
    ['UPDATE stocks SET sector = NULL WHERE id = 1', /no_sector/],
    ["UPDATE prices SET as_of = now() - interval '6 days' WHERE stock_id = 1", /no_current_price/],
    ['UPDATE prices SET fetched_at = NULL, source = DEFAULT WHERE stock_id = 1', /no_current_price/]
  ]) {
    await db.exec(`RESET ROLE; ${sql}; SET LOCAL ROLE authenticated`);
    await assert.rejects(record(rec, 10, TOTAL), reason, sql);
    await db.exec('ROLLBACK TO s');
  }
});
