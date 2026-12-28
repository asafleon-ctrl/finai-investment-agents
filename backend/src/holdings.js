import { COSTS_QUERY, costsPaid } from './costs.js';
import { describePrice, describeRate, loadPrices, loadRates } from './market-data.js';

/**
 * Everything the holdings screen shows, read through the Neon Data API with
 * the user's own token, so the database's row-level security still applies.
 */
export async function getHoldings(query, now = Date.now()) {
  const [holdings, fx, scopes, portfolios, policies, executions] = await Promise.all([
    query('holdings', {
      select: 'id,scope,quantity,avg_cost,cost_ils,opened_at,stock_id,stocks(ticker,name,market,exchange,currency)',
      order: 'scope.asc,opened_at.asc'
    }),
    loadRates(query, 1),
    query('scopes', { select: 'scope,initial_capital,review_threshold,pause_threshold,status' }),
    query('portfolios', { select: 'initial_capital', limit: '1' }),
    query('diversification_policies', { select: 'status,policy,proposed_at', order: 'proposed_at.desc', limit: '1' }),
    query('executions', COSTS_QUERY)
  ]);

  const stockIds = [...new Set(holdings.map((h) => h.stock_id))];
  const [prices, recommendations] = await Promise.all([
    // One query per stock, so a stock with an old price is never crowded out.
    Promise.all(stockIds.map(async (id) => {
      const [row] = await loadPrices(query, id, 1);
      return describePrice(row, holdings.find((h) => h.stock_id === id).stocks.market, now);
    })).then((rows) => rows.filter(Boolean)),
    stockIds.length
      ? query('recommendations', {
        select: 'stock_id,scope,agent_d_decision,rationale,created_at',
        stock_id: `in.(${stockIds.join(',')})`,
        order: 'created_at.desc'
      })
      : []
  ]);

  return {
    holdings, scopes, prices, recommendations,
    costsPaid: costsPaid(executions),
    fx: describeRate(fx[0], now),
    portfolio: portfolios[0] ?? null,
    policy: policies[0] ?? null
  };
}
