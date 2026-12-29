// The move of the invented data to sample_archive (0015). migrations.test.js skips that file, because it uses the invented rows.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const DIR = new URL('../migrations/', import.meta.url);
const CLEAN = '0015_clean_portfolio.sql';
const read = (file) => readFile(new URL(file, DIR), 'utf8');
let db, clean;

const recommendation = (id, stock, synthetic) => `INSERT INTO recommendations (id, portfolio_id, stock_id, scope, agent_d_decision, rationale, action, main_risk,
    holding_period, change_conditions, proposed_quantity, reference_price, proposed_amount_ils, user_status, created_at, response_window_ends, user_decided_at, is_synthetic)
  VALUES (${id}, 1, ${stock}, 'short', 'להמליץ', 'נימוק', 'buy', 'סיכון', 'ימים', 'תנאים', 1, 100, 350, 'אושר', now() - interval '2 hours', now() - interval '1 hour', now() - interval '90 minutes', ${synthetic});`;
const trade = (rec) => `INSERT INTO executions (recommendation_id, side, quantity, price, fx_rate, amount_ils, revalidated_at, revalidation_result, confirmed_by_user_at, executed_at)
  VALUES (${rec}, 'buy', 10, 100, 3.5, 3500, now(), 'תקף', now(), now());`;

before(async () => {
  db = new PGlite();
  await db.exec('CREATE ROLE authenticated; CREATE ROLE anonymous;');
  for (const file of (await readdir(DIR)).sort().filter((f) => f < CLEAN)) await db.exec(await read(file));
  clean = (await read(CLEAN)).replace(/^(BEGIN|COMMIT);$/gm, '');
  await db.exec(`INSERT INTO app_users (display_name) VALUES ('בדיקה');
    INSERT INTO portfolios (user_id, experiment_start, experiment_end) VALUES (1, now() - interval '30 days', now() + interval '30 days');
    INSERT INTO scopes (portfolio_id, scope, initial_capital, review_threshold, pause_threshold, status) VALUES
      (1, 'total', 30000, 1500, 3000, 'active'), (1, 'short', 20000, 1000, 2000, 'review'), (1, 'medium', 10000, 500, 1000, 'active');
    INSERT INTO stocks (ticker, name, market, exchange, currency, sector) VALUES ('AAA', 'A', 'US', 'NASDAQ', 'USD', 'א'), ('BBB', 'B', 'US', 'NASDAQ', 'USD', 'ב');
    INSERT INTO cost_models (portfolio_id, fee_rate, fee_min_ils, fx_cost_rate, status, decided_at) VALUES (1, 0.0008, 2, 0.0015, 'אושר', now());
    INSERT INTO diversification_policies (portfolio_id, policy, proposed_at, status, decided_at)
      VALUES (1, '{"max_stock_pct":25,"max_sector_pct":40,"min_holdings":1,"max_holdings":6,"rationale":"r"}', now(), 'אושר', now());
    ${recommendation(1, 1, true)} ${recommendation(2, 2, false)} ${trade(1)}
    INSERT INTO recommendation_sources (recommendation_id, title, publisher, kind, published_at, collected_at, is_synthetic) VALUES (1, 'ת', 'מ', 'עובדה', now(), now(), true);
    INSERT INTO holdings (portfolio_id, stock_id, scope, quantity, avg_cost, cost_ils, opened_at) VALUES (1, 1, 'short', 10, 100, 3500, now());
    INSERT INTO risk_events (scope_id, level, drawdown_ils, triggered_at, action) VALUES (2, 5, 1100, now(), 'בדיקה');
    INSERT INTO notifications (user_id, recommendation_id, kind, title, sent_at) VALUES (1, 1, 'recommendation', 'מומצאת', now()), (1, 2, 'recommendation', 'אמיתית', now());
    INSERT INTO notifications (user_id, risk_event_id, kind, title, sent_at) VALUES (1, 1, 'risk', 'סף', now());`);
});
after(() => db.close());
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));

const TABLES = ['recommendations', 'recommendation_sources', 'executions', 'holdings', 'risk_events', 'notifications', 'reports'];
const counts = async (schema) => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await db.query(`SELECT count(*)::int AS n FROM ${schema}.${t}`)).rows[0].n])));

test('everything invented moves to the archive, and what is real stays', async () => {
  const before = await counts('public');
  await db.exec(clean);
  assert.deepEqual(await counts('public'), { recommendations: 1, recommendation_sources: 0, executions: 0, holdings: 0, risk_events: 0, notifications: 1, reports: 0 });
  const archived = await counts('sample_archive');
  const kept = await counts('public');
  for (const t of TABLES) assert.equal(archived[t] + kept[t], before[t], t);
  assert.deepEqual((await db.query('SELECT id FROM recommendations')).rows, [{ id: 2 }]);
  assert.deepEqual((await db.query('SELECT title FROM notifications')).rows, [{ title: 'אמיתית' }]);
  assert.deepEqual((await db.query('SELECT status FROM scopes ORDER BY id')).rows.map((r) => r.status), ['active', 'active', 'active']);
  assert.equal((await db.query("SELECT status FROM sample_archive.scopes WHERE scope = 'short'")).rows[0].status, 'review');
});

test('trades are protected again afterwards, and a real purchase has all the cash', async () => {
  await db.exec(clean);
  await db.exec(`INSERT INTO prices (stock_id, price, as_of, source, fetched_at) VALUES (2, 100, now(), 'Alpha Vantage', now());
    INSERT INTO fx_rates (pair, rate, as_of, source, fetched_at) VALUES ('USD/ILS', 3.5, now(), 'בנק ישראל', now());
    INSERT INTO agent_operators (user_sub) VALUES ('owner'); SET LOCAL request.jwt.claims = '{"sub":"owner"}'; SET LOCAL ROLE authenticated`);
  await db.query('SELECT record_purchase(2, 10, 3508.05)');
  await db.exec('RESET ROLE');
  assert.equal((await counts('public')).holdings, 1);
  await assert.rejects(db.exec('DELETE FROM executions'), /execution_is_final/);
});

test('users and visitors cannot read the archive', async () => {
  await db.exec(clean);
  await db.exec('SAVEPOINT s');
  for (const role of ['authenticated', 'anonymous']) {
    await db.exec(`SET LOCAL ROLE ${role}`);
    await assert.rejects(db.exec('SELECT * FROM sample_archive.executions'), /permission denied/);
    await db.exec('ROLLBACK TO s');
  }
});

test('after a real trade it refuses, and nothing changes', async () => {
  await db.exec(trade(2));
  const before = await counts('public');
  await db.exec('SAVEPOINT s');
  await assert.rejects(db.exec(clean), /real_trades_exist/);
  await db.exec('ROLLBACK TO s');
  assert.deepEqual(await counts('public'), before);
});
