import { setTimeout as delay } from 'node:timers/promises';
import { isCurrentClose, PRICE_SOURCE, realRows, usDate } from './freshness.js';

/**
 * Reads real prices of the US stocks that are held or approved for purchase, and the USD rate, and saves them.
 * A stock whose last close is already saved is skipped: the free price key allows 25 requests a day.
 * `dates` holds the date of the close that each stock has, and `behind` the stocks whose date is before the last session.
 */
export async function refreshMarket({ query, rpc, market, now = Date.now(), pause = 1100 }) {
  const [held, approved, executions] = await Promise.all([
    query('holdings', { select: 'stock_id,quantity,opened_at,stocks(ticker,market,currency)' }),
    query('recommendations', {
      select: 'id,stock_id,action,user_status,is_synthetic,created_at,stocks(ticker,market,currency)',
      user_status: 'eq.אושר', action: 'eq.buy', is_synthetic: 'is.false'
    }),
    query('executions', { select: 'recommendation_id' })
  ]);
  const executed = new Set(executions.map((e) => e.recommendation_id));
  // Without a price of its own, an approved stock could never pass the check before the purchase.
  const waiting = approved.filter((r) => r.user_status === 'אושר' && r.action === 'buy' && !r.is_synthetic && !executed.has(r.id))
    .map((r) => ({ stock_id: r.stock_id, opened_at: r.created_at, stocks: r.stocks }));
  const stocks = new Map();
  for (const h of [...held.filter((x) => x.quantity > 0), ...waiting]) {
    const known = stocks.get(h.stock_id);
    if (!known || h.opened_at < known.opened_at) stocks.set(h.stock_id, { ...h.stocks, opened_at: h.opened_at });
  }

  const result = { updated: [], current: [], failed: [], unsupported: [], fx: false, noPriceKey: !market.hasPrices, dates: {}, behind: [] };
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
      result.dates[stock.ticker] = usDate(Date.parse(saved[0].as_of));
      continue;
    }
    if (asked++) await delay(pause);
    const closes = await market.loadCloses(stock.ticker, now);
    if (!closes) {
      result.failed.push(stock.ticker);
      continue;
    }
    // Every close since the purchase or the recommendation draws the history; the latest one is kept even if it is older.
    const since = usDate(Date.parse(stock.opened_at));
    prices.push(...closes.filter((c, i) => i === 0 || c.date >= since).map((c) => ({ stock_id: id, price: c.close, as_of: c.asOf })));
    result.updated.push(stock.ticker);
    result.dates[stock.ticker] = closes[0].date;
    if (!isCurrentClose(closes[0].asOf, stock.market, now)) result.behind.push(stock.ticker);
  }

  const fx = await market.loadFx(now);
  result.fx = Boolean(fx);
  if (prices.length || fx) await rpc('save_market_data', { p_prices: prices, p_fx: fx && { rate: fx.rate, as_of: fx.asOf } });
  return result;
}
