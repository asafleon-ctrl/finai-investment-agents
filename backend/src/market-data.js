/** The real prices and rates in the database. Invented rows are never read into a calculation. */
import { FX_SOURCE, isCurrentClose, isCurrentRate, PRICE_SOURCE, realRows } from './freshness.js';

const newestFirst = (a, b) => Date.parse(b.as_of) - Date.parse(a.as_of);
const SELECT = 'as_of,source,fetched_at';

async function load(query, table, params, source) {
  const rows = await query(table, { ...params, fetched_at: 'not.is.null', order: 'as_of.desc' });
  return realRows(rows, source).sort(newestFirst);
}

export const loadPrices = (query, stockId, limit) =>
  load(query, 'prices', { select: `stock_id,price,${SELECT}`, stock_id: `eq.${stockId}`, limit: String(limit) }, PRICE_SOURCE);

export const loadRates = (query, limit) =>
  load(query, 'fx_rates', { select: `rate,${SELECT}`, pair: 'eq.USD/ILS', limit: String(limit) }, FX_SOURCE);

export const describePrice = (row, market, now) => row ? { ...row, current: isCurrentClose(row.as_of, market, now) } : null;
export const describeRate = (row, now) => row ? { ...row, current: isCurrentRate(row, now) } : null;
