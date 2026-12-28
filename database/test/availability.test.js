// Availability and the fast window (0009). Kept apart from migrations.test.js, which other branches are changing.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const DIR = new URL('../migrations/', import.meta.url);
const OWNER = `INSERT INTO agent_operators (user_sub) VALUES ('owner'); SET LOCAL request.jwt.claims = '{"sub":"owner"}'; SET LOCAL ROLE authenticated;`;
let db;

before(async () => {
  db = new PGlite();
  await db.exec('CREATE ROLE authenticated; CREATE ROLE anonymous;');
  for (const file of (await readdir(DIR)).sort()) await db.exec(await readFile(new URL(file, DIR), 'utf8'));
  await db.exec(`INSERT INTO app_users (display_name) VALUES ('בדיקה'), ('אחר');
    INSERT INTO portfolios (user_id, experiment_start, experiment_end) VALUES (1, now() - interval '1 day', now() + interval '30 days');
    INSERT INTO stocks (ticker, name, market, exchange, currency) VALUES ('BBB', 'B', 'US', 'NASDAQ', 'USD');`);
});
after(() => db.close());
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));

const away = (minutes, until = null) => db.query('SELECT set_availability(false, $1, $2)', [minutes, until]);
const back = () => db.query('SELECT set_availability(true, NULL, NULL)');
const fast = (minutes) => db.query('SELECT set_fast_window($1)', [minutes]);
/** Minutes from the database's now; inside a transaction now() does not move. */
const state = async () => (await db.query(`SELECT availability,
    round(extract(epoch FROM unavailable_until - now()) / 60)::int AS away,
    round(extract(epoch FROM fast_window_until - now()) / 60)::int AS fast FROM app_users WHERE id = 1`)).rows[0];
const refuses = async (run, reason) => {
  await db.exec('SAVEPOINT r');
  await assert.rejects(run(), reason);
  await db.exec('ROLLBACK TO r');
};

test('an hour away, away until a time, and back', async () => {
  await db.exec(OWNER);
  await away(60);
  assert.deepEqual(await state(), { availability: 'לא זמין', away: 60, fast: null });
  await away(null, new Date(Date.now() + 5 * 3600_000).toISOString());
  assert.equal((await state()).away, 300);
  await back();
  assert.deepEqual(await state(), { availability: 'זמין', away: null, fast: null });
  assert.equal((await db.query('SELECT availability FROM app_users WHERE id = 2')).rows[0].availability, 'זמין');
});

test('an absence that has passed still waits for "חזרתי", and agents stay blocked', async () => {
  await db.exec("UPDATE app_users SET availability = 'לא זמין', unavailable_until = now() - interval '1 hour' WHERE id = 1");
  await db.exec(OWNER);
  await refuses(() => db.query("SELECT start_agent_run('BBB', 'short')"), /user_unavailable/);
  await back();
  await db.query("SELECT start_agent_run('BBB', 'short')");
});

test('a fast window has an end, can be turned off, and an absence closes it', async () => {
  await db.exec(OWNER);
  for (const minutes of [15, 30, 60, 120]) {
    await fast(minutes);
    assert.equal((await state()).fast, minutes);
  }
  await fast(null);
  assert.equal((await state()).fast, null);
  await fast(30);
  await back(); // saying "I am back" while available keeps the window
  assert.equal((await state()).fast, 30);
  await away(60);
  assert.equal((await state()).fast, null);
  await refuses(() => fast(30), /user_unavailable/);
  await fast(null);
});

test('impossible values are refused and nothing changes', async () => {
  await db.exec(OWNER);
  const soon = new Date(Date.now() + 3600_000).toISOString();
  for (const run of [
    () => away(null), () => away(60, soon), () => away(0), () => away(1441), () => away(-5),
    () => away(null, new Date(Date.now() - 60_000).toISOString()), () => away(null, new Date(Date.now() + 31 * 86400_000).toISOString()),
    () => away(null, 'infinity'), () => db.query('SELECT set_availability(true, 60, NULL)'), () => db.query('SELECT set_availability(NULL, NULL, NULL)'),
    () => fast(0), () => fast(45), () => fast(100000)
  ]) await refuses(run, /bad_availability/);
  assert.deepEqual(await state(), { availability: 'זמין', away: null, fast: null });
});

test('only an operator may change it, and nobody writes to the table', async () => {
  await db.exec("INSERT INTO agent_operators (user_sub) VALUES ('owner'); SET LOCAL ROLE authenticated");
  await db.exec(`SET LOCAL request.jwt.claims = '{"sub":"someone"}'`);
  await refuses(() => away(60), /not_operator/);
  await refuses(back, /not_operator/);
  await refuses(() => fast(30), /not_operator/);
  await refuses(() => db.exec("UPDATE app_users SET availability = 'לא זמין'"), /permission denied/);
  await db.exec('RESET ROLE; SET LOCAL ROLE anonymous');
  await refuses(() => away(60), /permission denied/);
});
