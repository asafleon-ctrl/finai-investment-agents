/**
 * The snapshot of the experiment's end (docs/spec.md, "סיום הניסוי"). Everything is calculated from the rows
 * that the database selected (experiment_inputs, migration 0012): holdings come from the trades themselves,
 * only real prices and rates count, and a missing one is never counted as 0.
 */
import { FX_SOURCE, isCurrentClose, isCurrentRate, PRICE_SOURCE, realRows } from './freshness.js';

const SCOPES = ['total', 'short', 'medium'];
const SEVERITY = { unknown: 0, active: 0, review: 1, paused: 2 };

const round = (n, digits = 2) => n === null ? null : Math.round(n * 10 ** digits) / 10 ** digits || 0;
const sum = (rows, of) => rows.reduce((total, row) => total + of(row), 0);
const newest = (rows) => [...rows].sort((a, b) => Date.parse(b.as_of) - Date.parse(a.as_of))[0];

/** What is held in each stock and scope, and what each sale earned, by average cost. */
function positions(executions) {
  const held = new Map();
  for (const e of [...executions].sort((a, b) => Date.parse(a.executed_at) - Date.parse(b.executed_at) || a.id - b.id)) {
    const key = `${e.stock_id}:${e.scope}`;
    const p = held.get(key) ?? { stockId: e.stock_id, scope: e.scope, quantity: 0, cost: 0, local: 0, realized: 0 };
    held.set(key, p);
    if (e.side === 'buy') {
      p.quantity += e.quantity;
      p.cost += Number(e.amount_ils);
      p.local += e.quantity * Number(e.price);
    } else {
      const part = e.quantity / p.quantity;
      p.realized += Number(e.amount_ils) - p.cost * part;
      p.cost -= p.cost * part;
      p.local -= p.local * part;
      p.quantity -= e.quantity;
    }
  }
  return [...held.values()];
}

function describeHolding(p, stock, inputs, time) {
  const price = newest(realRows(inputs.prices, PRICE_SOURCE).filter((r) => r.stock_id === p.stockId));
  const shekels = stock.currency === 'ILS';
  const fx = shekels ? null : newest(realRows(inputs.fx_rates, FX_SOURCE));
  const rate = shekels ? 1 : fx ? Number(fx.rate) : null;
  const value = price && rate !== null ? p.quantity * Number(price.price) * rate : null;
  const problems = [
    !price ? 'missing_price' : !isCurrentClose(price.as_of, stock.market, time) && 'stale_price',
    !shekels && (!fx ? 'missing_rate' : !isCurrentRate(fx, time) && 'stale_rate')
  ].filter(Boolean);
  return {
    ticker: stock.ticker, name: stock.name, market: stock.market, exchange: stock.exchange, currency: stock.currency,
    scope: p.scope, quantity: p.quantity, avgCost: round(p.local / p.quantity, 4), cost: p.cost,
    price: price ? Number(price.price) : null, priceAsOf: price?.as_of ?? null, priceSource: price?.source ?? null,
    priceFetchedAt: price?.fetched_at ?? null,
    rate: shekels ? null : rate, rateAsOf: fx?.as_of ?? null, rateSource: fx?.source ?? null, rateFetchedAt: fx?.fetched_at ?? null,
    value, pnl: value === null ? null : value - p.cost, pnlPct: value === null ? null : value / p.cost - 1,
    problems
  };
}

function summarizeUnit(unit, executions, held, holdings) {
  const inScope = (row) => unit.scope === 'total' || row.scope === unit.scope;
  const trades = executions.filter(inScope);
  const open = holdings.filter(inScope);
  const capital = Number(unit.initial_capital);
  const fees = sum(trades, (e) => Number(e.fee_ils));
  const fxCosts = sum(trades, (e) => Number(e.fx_cost_ils));
  const cash = capital - sum(trades, (e) => (e.side === 'buy' ? 1 : -1) * Number(e.amount_ils)) - fees - fxCosts;
  const positionsCost = sum(open, (h) => h.cost);
  const positionsValue = open.some((h) => h.value === null) ? null : sum(open, (h) => h.value);
  const value = positionsValue === null ? null : cash + positionsValue;
  const drawdown = value === null ? null : Math.max(0, capital - value);
  const reviewThreshold = Number(unit.review_threshold);
  const pauseThreshold = Number(unit.pause_threshold);
  // A missing or old price proves nothing about a threshold, and a stored review or pause is not lifted.
  const measured = value === null || open.some((h) => h.problems.length) ? 'unknown'
    : drawdown >= pauseThreshold ? 'paused' : drawdown >= reviewThreshold ? 'review' : 'active';
  return {
    scope: unit.scope, capital, cash: round(cash), positionsCost: round(positionsCost), positionsValue: round(positionsValue),
    value: round(value), pnl: value === null ? null : round(value - capital), pnlPct: value === null ? null : value / capital - 1,
    realized: round(sum(held.filter(inScope), (p) => p.realized)),
    unrealized: positionsValue === null ? null : round(positionsValue - positionsCost),
    fees: round(fees), fxCosts: round(fxCosts), drawdown: round(drawdown), reviewThreshold, pauseThreshold,
    status: SEVERITY[unit.status] > SEVERITY[measured] ? unit.status : measured
  };
}

/** The report for one set of rows. Final means the experiment is over and every holding has its value at the cutoff. */
export function calculateSnapshot(inputs) {
  const time = Date.parse(inputs.as_of);
  const stocks = new Map(inputs.stocks.map((s) => [s.id, s]));
  const held = positions(inputs.executions);
  const holdings = held.filter((p) => p.quantity > 0).map((p) => describeHolding(p, stocks.get(p.stockId), inputs, time));
  const units = SCOPES.flatMap((scope) => {
    const unit = inputs.scopes.find((s) => s.scope === scope);
    return unit ? [summarizeUnit(unit, inputs.executions, held, holdings)] : [];
  });
  const incomplete = [...new Set(holdings.flatMap((h) => h.problems.map((reason) => `${h.ticker}:${reason}`)))]
    .map((key) => ({ ticker: key.split(':')[0], reason: key.split(':')[1] }));
  return {
    asOf: inputs.as_of,
    cutoff: inputs.portfolio.experiment_end,
    final: time >= Date.parse(inputs.portfolio.experiment_end) && incomplete.length === 0,
    incomplete,
    units,
    holdings: holdings.map(({ problems, ...h }) => ({
      ...h, cost: round(h.cost), value: round(h.value), pnl: round(h.pnl), current: h.value !== null && problems.length === 0
    })),
    executions: inputs.executions.map((e) => ({ ...e, ticker: stocks.get(e.stock_id)?.ticker ?? null, currency: stocks.get(e.stock_id)?.currency ?? null })),
    riskEvents: inputs.risk_events
  };
}

/** The saved versions with their reports. The first final one is the snapshot; without one, the latest. */
export async function loadSaved(query) {
  const rows = await query('experiment_snapshots', { select: 'version,taken_at,inputs', order: 'version.asc' });
  const versions = rows.map((r) => ({ version: r.version, takenAt: r.taken_at, ...calculateSnapshot(r.inputs) }));
  return versions.find((v) => v.final) ?? versions.at(-1) ?? null;
}

/** What the reports screen shows: the saved snapshot, or a preview of the same calculation that is not saved. */
export async function getSnapshot(query, rpc, now = Date.now()) {
  const [saved, operator] = await Promise.all([loadSaved(query), rpc('is_agent_operator', {}).catch(() => false)]);
  const report = saved ?? { version: null, takenAt: null, ...calculateSnapshot(await rpc('experiment_inputs', {})) };
  const over = now >= Date.parse(report.cutoff);
  return {
    ...report,
    state: saved ? 'saved' : over ? 'preview' : 'before',
    canSave: operator === true && over && !saved?.final
  };
}
