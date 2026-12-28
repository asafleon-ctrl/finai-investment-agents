import { COSTS_QUERY, costsPaid } from './costs.js';
import { describePrice, describeRate, loadPrices, loadRates } from './market-data.js';

const SEVERITY = { unknown: 0, active: 0, review: 1, paused: 2 };

/** The newest row at or before `time`, from rows sorted newest first. */
const at = (rows, time) => rows.find((r) => Date.parse(r.as_of) <= time);

const held = (holdings) => holdings.filter((h) => h.quantity > 0);

/** What keeps today's value from being certain: stocks without a price or rate, and prices or rates that are not current. */
function quality(holdings, prices, fx, now) {
  const missing = [];
  let stale = false;
  for (const h of held(holdings)) {
    const price = describePrice(at(prices.get(h.stock_id) ?? [], now), h.stocks.market, now);
    const rate = h.stocks.currency === 'ILS' ? { current: true } : describeRate(at(fx, now), now);
    if (!price || !rate) missing.push(h.stocks.ticker);
    else if (!price.current || !rate.current) stale = true;
  }
  return { missing: [...new Set(missing)], stale };
}

/** Market value in ILS at `time`, or null when a price or rate is missing: a gap must never count as 0. */
function marketValue(holdings, prices, fx, time) {
  let sum = 0;
  for (const h of held(holdings)) {
    const price = at(prices.get(h.stock_id) ?? [], time);
    const rate = h.stocks.currency === 'ILS' ? { rate: 1 } : at(fx, time);
    if (!price || !rate) return null;
    sum += h.quantity * Number(price.price) * Number(rate.rate);
  }
  return sum;
}

const costOf = (holdings) => holdings.reduce((sum, h) => sum + Number(h.cost_ils), 0);

export function summarizeUnit(unit, holdings, costs, prices, fx, now) {
  const capital = Number(unit.initial_capital);
  const reviewThreshold = Number(unit.review_threshold);
  const pauseThreshold = Number(unit.pause_threshold);
  const cash = capital - costOf(holdings) - costs;
  const positions = marketValue(holdings, prices, fx, now);
  const value = positions === null ? null : cash + positions;
  const drawdown = value === null ? null : Math.max(0, capital - value);
  const { missing, stale } = quality(holdings, prices, fx, now);
  // A missing or old price proves nothing, neither that a threshold was crossed nor that it was not.
  const measured = value === null || stale ? 'unknown'
    : drawdown >= pauseThreshold ? 'paused' : drawdown >= reviewThreshold ? 'review' : 'active';
  // The stored status wins when it is stricter: a price recovery does not lift a review or a pause.
  const status = SEVERITY[unit.status] > SEVERITY[measured] ? unit.status : measured;
  return { scope: unit.scope, capital, cash, costs, positions, value, drawdown, reviewThreshold, pauseThreshold, status, missing, stale };
}

/** Each held stock with its value in ILS and its change from what was paid, at every price since the purchase. */
function stockSeries(holdings, prices, fx, now) {
  return holdings.filter((h) => h.quantity > 0).map((h) => {
    const cost = Number(h.cost_ils);
    const opened = Date.parse(h.opened_at);
    const points = [{ at: h.opened_at, pct: 0 }];
    for (const row of [...(prices.get(h.stock_id) ?? [])].reverse()) {
      const time = Date.parse(row.as_of);
      if (time <= opened || time > now) continue;
      const value = marketValue([h], prices, fx, time);
      if (value !== null) points.push({ at: row.as_of, pct: value / cost - 1 });
    }
    const price = describePrice(at(prices.get(h.stock_id) ?? [], now), h.stocks.market, now);
    return {
      ticker: h.stocks.ticker, name: h.stocks.name, exchange: h.stocks.exchange, scope: h.scope,
      quantity: h.quantity, cost, value: marketValue([h], prices, fx, now),
      priceAsOf: price?.as_of ?? null, priceSource: price?.source ?? null, priceFetchedAt: price?.fetched_at ?? null,
      stale: quality([h], prices, fx, now).stale, series: points
    };
  });
}

/** Portfolio value over time. Holdings are only ever bought here, so cash is the capital minus what was bought and paid in costs by then. */
function valueHistory(portfolio, holdings, executions, prices, fx) {
  if (!portfolio) return [];
  const capital = Number(portfolio.initial_capital);
  const times = new Set([...prices.values()].flat().map((p) => Date.parse(p.as_of)));
  const points = [{ at: portfolio.experiment_start, value: capital }];
  for (const time of [...times].sort((a, b) => a - b)) {
    if (time <= Date.parse(portfolio.experiment_start)) continue;
    const owned = holdings.filter((h) => Date.parse(h.opened_at) <= time);
    const positions = marketValue(owned, prices, fx, time);
    if (positions !== null) points.push({ at: new Date(time).toISOString(), value: capital - costOf(owned) - costsPaid(executions, 'total', time) + positions });
  }
  return points;
}

/** Everything the home screen shows, calculated from the user's own view of the database. */
export async function getHome(query, now = Date.now()) {
  const [holdings, fx, scopes, portfolios, policies, recommendations, executions, riskEvents, users, stocks, costModels] = await Promise.all([
    query('holdings', { select: 'scope,quantity,cost_ils,opened_at,stock_id,stocks(ticker,name,market,exchange,currency)' }),
    loadRates(query, 400),
    query('scopes', { select: 'id,scope,initial_capital,review_threshold,pause_threshold,status' }),
    query('portfolios', { select: 'initial_capital,experiment_start,experiment_end', limit: '1' }),
    query('diversification_policies', { select: 'status', order: 'proposed_at.desc', limit: '1' }),
    query('recommendations', {
      select: 'id,scope,agent_d_decision,agent_b_fact,agent_b_interpretation,rationale,action,proposed_quantity,proposed_amount_ils,version,created_at,response_window_ends,user_status,stocks(ticker,name,exchange,currency)',
      order: 'created_at.desc'
    }),
    query('executions', COSTS_QUERY),
    query('risk_events', { select: 'scope_id,level,drawdown_ils,triggered_at,action', resolved_at: 'is.null', order: 'triggered_at.desc' }),
    query('app_users', { select: 'availability,response_window_minutes,fast_window_until', limit: '1' }),
    query('stocks', { select: 'id' }),
    query('cost_models', { select: 'fee_rate,fee_min_ils,fx_cost_rate,status', order: 'proposed_at.desc,id.desc', limit: '1' })
  ]);

  const stockIds = [...new Set(holdings.map((h) => h.stock_id))];
  const prices = new Map(await Promise.all(stockIds.map(async (id) => [id, await loadPrices(query, id, 400)])));

  const units = ['total', 'short', 'medium'].flatMap((scope) => {
    const unit = scopes.find((s) => s.scope === scope);
    const inScope = scope === 'total' ? holdings : holdings.filter((h) => h.scope === scope);
    return unit ? [summarizeUnit(unit, inScope, costsPaid(executions, scope), prices, fx, now)] : [];
  });

  const executed = new Set(executions.map((e) => e.recommendation_id));
  const recommended = recommendations.filter((r) => r.agent_d_decision === 'להמליץ');
  const waiting = recommended.filter((r) => r.user_status === 'ממתין');
  const windowOpen = (r) => Date.parse(r.response_window_ends) > now;
  const count = (decision) => recommendations.filter((r) => r.agent_d_decision === decision).length;
  // The oldest of the latest prices: the total is only as fresh as its stalest part.
  const latest = held(holdings).flatMap((h) => at(prices.get(h.stock_id) ?? [], now)?.as_of ?? []).sort((a, b) => Date.parse(a) - Date.parse(b));

  return {
    units,
    pricesAsOf: latest[0] ?? null,
    fx: describeRate(at(fx, now), now),
    holdings: stockSeries(holdings, prices, fx, now),
    history: valueHistory(portfolios[0], holdings, executions, prices, fx),
    experimentEnd: portfolios[0]?.experiment_end ?? null,
    riskReviews: riskEvents.map(({ scope_id, ...event }) => ({ ...event, scope: scopes.find((s) => s.id === scope_id)?.scope ?? null })),
    toDecide: waiting.filter(windowOpen),
    missed: waiting.filter((r) => !windowOpen(r)),
    toExecute: recommended.filter((r) => r.user_status === 'אושר' && !executed.has(r.id)),
    decisions: { recommend: recommended.length, follow: count('להמשיך לעקוב'), reject: count('לפסול') },
    latestRecommendation: recommendations[0] ?? null,
    user: users[0] ?? null,
    policyStatus: policies[0]?.status ?? null,
    costModel: costModels[0] ? {
      feeRate: Number(costModels[0].fee_rate), feeMin: Number(costModels[0].fee_min_ils),
      fxCostRate: Number(costModels[0].fx_cost_rate), status: costModels[0].status
    } : null,
    stocksTracked: stocks.length
  };
}
