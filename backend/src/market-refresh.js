import { setTimeout as delay } from 'node:timers/promises';
import { isCurrentClose, PRICE_SOURCE, realRows, usDate } from './freshness.js';

/**
 * Reads real prices of the held US stocks and the USD rate, and saves them.
 * A stock whose last close is already saved is skipped: the free price key allows 25 requests a day.
 */
export async function refreshMarket({ query, rpc, market, now = Date.now(), pause = 1100 }) {
  const holdings = (await query('holdings', { select: 'stock_id,quantity,opened_at,stocks(ticker,market,currency)' }))
    .filter((h) => h.quantity > 0);
  const stocks = new Map();
  for (const h of holdings) {
    const known = stocks.get(h.stock_id);
    if (!known || h.opened_at < known.opened_at) stocks.set(h.stock_id, { ...h.stocks, opened_at: h.opened_at });
  }

  const result = { updated: [], current: [], failed: [], unsupported: [], fx: false, noPriceKey: !market.hasPrices };
  const prices = [];
  let asked = 0;
  for (const [id, stock] of stocks) {
    if (stock.market !== 'US' || stock.currency !== 'USD') {
      result.unsupported.push(stock.ticker);
      continue;
    }
    const saved = realRows(await query('prices', {
      select: 'as_of,source,fetched_at', stock_id: `eq.${id}`, fetched_at: 'not.is.null', order: 'as_of.desc', limit: '1'
    }), PRICE_SOURCE);
    if (saved.length && isCurrentClose(saved[0].as_of, stock.market, now)) {
      result.current.push(stock.ticker);
      continue;
    }
    if (asked++) await delay(pause);
    const closes = await market.loadCloses(stock.ticker, now);
    if (!closes) {
      result.failed.push(stock.ticker);
      continue;
    }
    // Every close since the purchase draws the history; the latest one is kept even if it is older.
    const since = usDate(Date.parse(stock.opened_at));
    prices.push(...closes.filter((c, i) => i === 0 || c.date >= since).map((c) => ({ stock_id: id, price: c.close, as_of: c.asOf })));
    result.updated.push(stock.ticker);
  }

  const fx = await market.loadFx(now);
  result.fx = Boolean(fx);
  if (prices.length || fx) await rpc('save_market_data', { p_prices: prices, p_fx: fx && { rate: fx.rate, as_of: fx.asOf } });
  return result;
}
