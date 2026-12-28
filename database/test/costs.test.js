// The backend shows a cost before the purchase, and the database saves one: they must be the same to the agora.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { tradeCosts } from '../../backend/src/costs.js';

test('the backend rounds the costs of a trade exactly like check_execution', async () => {
  const db = new PGlite();
  const model = { fee_rate: '0.000800', fee_min_ils: '2.00', fx_cost_rate: '0.001500' };
  const trades = [[1, '1.0050', '1.0000'], [3, '345.6700', '3.3270'], [7, '0.0050', '1.0000'], [1, '1250.0000', '2.5500']];
  for (let i = 1; i <= 400; i++) trades.push([i % 37 + 1, ((i * 7919) % 9_000_000 / 10_000 + 0.0001).toFixed(4), (3 + (i * 31) % 9999 / 10_000).toFixed(4)]);
  const { rows } = await db.query(`
    SELECT value::text, fee::text, conversion::text, (value + fee + conversion)::text AS total FROM (
      SELECT n, value, round(greatest(2.00, value * 0.000800), 2) AS fee, round(value * 0.001500, 2) AS conversion FROM (
        SELECT n, round((t ->> 0)::integer * (t ->> 1)::numeric(12,4) * (t ->> 2)::numeric(10,4), 2) AS value
        FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x (t, n)) v) c ORDER BY n`, [JSON.stringify(trades)]);
  rows.forEach((row, i) => {
    const [quantity, price, rate] = trades[i];
    const costs = tradeCosts(model, { quantity, price, rate, currency: 'USD' });
    assert.deepEqual(costs, { value: Number(row.value), fee: Number(row.fee), conversion: Number(row.conversion), total: Number(row.total) }, String(trades[i]));
  });
  assert.equal(rows.length, trades.length);
  await db.close();
});
