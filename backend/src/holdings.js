import { COSTS_QUERY, costsPaid } from './costs.js';

/**
 * Everything the holdings screen shows, read through the Neon Data API with
 * the user's own token, so the database's row-level security still applies.
 */
export async function getHoldings(query) {
  const [holdings, fx, scopes, portfolios, policies, executions] = await Promise.all([
    query('holdings', {
      select: 'id,scope,quantity,avg_cost,cost_ils,opened_at,stock_id,stocks(ticker,name,exchange,currency)',
      order: 'scope.asc,opened_at.asc'
    }),
    query('fx_rates', { select: 'rate,as_of', pair: 'eq.USD/ILS', order: 'as_of.desc', limit: '1' }),
    query('scopes', { select: 'scope,initial_capital,review_threshold,pause_threshold,status' }),
    query('portfolios', { select: 'initial_capital', limit: '1' }),
    query('diversification_policies', { select: 'status,policy,proposed_at', order: 'proposed_at.desc', limit: '1' }),
    query('executions', COSTS_QUERY)
  ]);

  const stockIds = [...new Set(holdings.map((h) => h.stock_id))];
  const [prices, recommendations] = await Promise.all([
    // One query per stock, so a stock with an old price is never crowded out.
    Promise.all(stockIds.map((id) =>
      query('prices', { select: 'stock_id,price,as_of', stock_id: `eq.${id}`, order: 'as_of.desc', limit: '1' })
    )).then((rows) => rows.flat()),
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
    fx: fx[0] ?? null,
    portfolio: portfolios[0] ?? null,
    policy: policies[0] ?? null
  };
}
