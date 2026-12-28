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
