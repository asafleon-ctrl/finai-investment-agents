/** What a screen or an agent needs to know about the costs of the trades already made. */
export const COSTS_QUERY = { select: 'recommendation_id,fee_ils,fx_cost_ils,executed_at,recommendations(scope)' };

/**
 * Commission and conversion costs paid by `time`, in one scope or ('total') in all of them.
 * They are kept apart from holdings.cost_ils, which is the price of the shares alone, so each is taken from the cash once.
 */
export function costsPaid(executions, scope = 'total', time = Infinity) {
  return executions
    .filter((e) => (scope === 'total' || e.recommendations.scope === scope) && Date.parse(e.executed_at) <= time)
    .reduce((sum, e) => sum + Number(e.fee_ils) + Number(e.fx_cost_ils), 0);
}

const scaled = (n, digits) => BigInt(Math.round(Number(n) * 10 ** digits));
/** Division rounded half up, like round() on a positive numeric in PostgreSQL. */
const divide = (a, b) => (a + b / 2n) / b;

/** What a trade costs in ILS, to the same agora as check_execution: whole numbers, so no binary rounding. */
export function tradeCosts(model, { quantity, price, rate, currency }) {
  const value = divide(BigInt(quantity) * scaled(price, 4) * scaled(rate, 4), 1_000_000n);
  const share = (r) => divide(value * scaled(r, 6), 1_000_000n);
  const minimum = scaled(model.fee_min_ils, 2);
  const byRate = share(model.fee_rate);
  const fee = byRate > minimum ? byRate : minimum;
  const conversion = currency === 'ILS' ? 0n : share(model.fx_cost_rate);
  const amount = (agorot) => Number(agorot) / 100;
  return { value: amount(value), fee: amount(fee), conversion: amount(conversion), total: amount(value + fee + conversion) };
}
