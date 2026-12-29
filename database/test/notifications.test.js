// The notification center (0016).
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const DIR = new URL('../migrations/', import.meta.url);
const NEW = '0016_notifications.sql';
const read = (file) => readFile(new URL(file, DIR), 'utf8');
let db;

const recommendation = ({ id, decision = 'להמליץ', synthetic = false, stock = 1 }) => `INSERT INTO recommendations (id, portfolio_id, stock_id, scope, agent_d_decision,
    rationale, action, main_risk, holding_period, change_conditions, proposed_quantity, reference_price, proposed_amount_ils, user_status,
    created_at, response_window_ends, user_decided_at, is_synthetic)
  VALUES (${id}, 1, ${stock}, 'short', '${decision}', 'נימוק', 'buy', 'סיכון', 'ימים', 'תנאים', 1, 100, 100, 'אושר',
    now() - interval '30 minutes', now(), now() - interval '20 minutes', ${synthetic})`;
const trade = (rec, at = 'now()') => `INSERT INTO executions (recommendation_id, side, quantity, price, fx_rate, amount_ils, revalidated_at,
    revalidation_result, confirmed_by_user_at, executed_at) VALUES (${rec}, 'buy', 1, 100, 1, 100, ${at}, 'תקף', ${at}, ${at})`;

before(async () => {
  db = new PGlite();
  await db.exec('CREATE ROLE authenticated; CREATE ROLE anonymous;');
  const files = (await readdir(DIR)).sort();
  for (const file of files.filter((f) => f < NEW && !f.startsWith('0015'))) await db.exec(await read(file));
  await db.exec(`INSERT INTO app_users (display_name) VALUES ('בדיקה');
    INSERT INTO portfolios (user_id, experiment_start, experiment_end) VALUES (1, now() - interval '30 days', now() + interval '30 days');
    INSERT INTO scopes (portfolio_id, scope, initial_capital, review_threshold, pause_threshold) VALUES
      (1, 'total', 30000, 1500, 3000), (1, 'short', 20000, 1000, 2000), (1, 'medium', 10000, 500, 1000);
    INSERT INTO stocks (ticker, name, market, exchange, currency, sector) VALUES ('AAA', 'Alpha', 'IL', 'TASE', 'ILS', 'א');
    INSERT INTO fx_rates (rate, as_of) VALUES (3.5, now());
    UPDATE cost_models SET status = 'אושר', decided_at = now();
    INSERT INTO cost_models (portfolio_id, fee_rate, fee_min_ils, fx_cost_rate, status, decided_at)
      SELECT 1, 0.0008, 2, 0.0015, 'אושר', now() WHERE NOT EXISTS (SELECT 1 FROM cost_models);
    INSERT INTO diversification_policies (portfolio_id, policy, proposed_at, status, decided_at)
      VALUES (1, '{"max_stock_pct":100,"max_sector_pct":100,"min_holdings":1,"max_holdings":6,"rationale":"r"}', now(), 'אושר', now());
    ${recommendation({ id: 1 })}; ${recommendation({ id: 2 })}; ${recommendation({ id: 3, synthetic: true })};
    ${recommendation({ id: 4, decision: 'להמשיך לעקוב' }).replace("'אושר',", "'ממתין',").replace("now() - interval '20 minutes'", 'NULL')};
    ${trade(2)};`);
  await db.exec(await read(NEW));
});
after(() => db.close());
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));

const rows = async (rec) => (await db.query('SELECT * FROM notifications WHERE recommendation_id = $1', [rec])).rows;
const signIn = (sub) => db.exec(`SET LOCAL request.jwt.claims = '{"sub":"${sub}"}'; SET LOCAL ROLE authenticated;`);
const refuses = async (sql, reason) => {
  await db.exec('SAVEPOINT r');
  await assert.rejects(db.exec(sql), reason);
  await db.exec('ROLLBACK TO r');
};

test('earlier real recommendations are filled in, with the execution time and no opening', async () => {
  const [waiting] = await rows(1);
  const [bought] = await rows(2);
  assert.equal(waiting.executed_at, null);
  assert.ok(bought.executed_at);
  assert.equal(bought.opened_at, null);
  assert.deepEqual([await rows(3), await rows(4)], [[], []]);
});

test('a new real recommendation gets one notification; others get none', async () => {
  await db.exec(recommendation({ id: 10 }));
  await db.exec(recommendation({ id: 11, synthetic: true }));
  const [n, ...more] = await rows(10);
  assert.equal(more.length, 0);
  assert.equal(n.title, 'המלצה חדשה: Alpha (AAA)');
  assert.equal(n.user_id, 1);
  assert.ok(n.sent_at);
  assert.equal(n.opened_at, null);
  assert.deepEqual(await rows(11), []);
  await refuses(`INSERT INTO notifications (user_id, recommendation_id, kind, title, sent_at) VALUES (1, 10, 'recommendation', 'x', now())`,
    /one_notification_per_recommendation/);
});

test('a purchase marks the notification executed, also when it was never opened', async () => {
  await db.exec(trade(1));
  const [n] = await rows(1);
  assert.ok(n.executed_at);
  assert.equal(n.opened_at, null);
});

test('an operator opens a notification once', async () => {
  const [{ id }] = await rows(1);
  await db.exec("INSERT INTO agent_operators (user_sub) VALUES ('owner')");
  await signIn('owner');
  await db.query('SELECT mark_notification_opened($1)', [id]);
  const [first] = await rows(1);
  await db.query('SELECT mark_notification_opened($1)', [id]);
  assert.deepEqual((await rows(1))[0].opened_at, first.opened_at);
  assert.ok(first.opened_at);
  await refuses('SELECT mark_notification_opened(999999)', /unknown_notification/);
});

test('others may read, but not open or write', async () => {
  const [{ id }] = await rows(1);
  await signIn('someone');
  assert.equal((await rows(1)).length, 1);
  await refuses(`SELECT mark_notification_opened(${id})`, /not_operator/);
  await refuses('UPDATE notifications SET opened_at = now()', /permission denied/);
  await refuses('DELETE FROM notifications', /permission denied/);
  await db.exec('SET LOCAL ROLE anonymous');
  await refuses(`SELECT mark_notification_opened(${id})`, /permission denied/);
});

test('an execution before the sending time is still refused', () =>
  refuses("UPDATE notifications SET executed_at = sent_at - interval '1 minute'", /notifications_executed_after_sent/));
