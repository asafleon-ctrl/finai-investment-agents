/**
 * The detailed report (docs/spec.md, "שני דוחות מסכמים"): the recommendations of the experiment, the user's
 * answers and the failed runs. Trades, costs and risk events come from the snapshot (snapshot.js).
 * What the rows cannot show stays empty, and is never guessed or counted as 0.
 */
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function calculateDetails({ portfolio, recommendations, executions, runs }, now = Date.now()) {
  const start = Date.parse(portfolio.experiment_start);
  const end = Date.parse(portfolio.experiment_end);
  const asOf = Math.min(now, end);
  const during = (value) => {
    const time = Date.parse(value);
    return time >= start && time < end && time <= asOf;
  };

  const rows = recommendations
    .filter((r) => r.is_synthetic === false && during(r.created_at))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((r) => {
      // An answer given after the cutoff is not part of the experiment.
      const decided = r.user_decided_at && Date.parse(r.user_decided_at) <= asOf && ['אושר', 'נדחה'].includes(r.user_status);
      const open = Date.parse(r.response_window_ends) > asOf;
      // A new run marks an unanswered recommendation as expired. If that happened inside its window, the user did not ignore it.
      const replaced = recommendations.some((n) => n.replaces_id === r.id && during(n.created_at) && Date.parse(n.created_at) < Date.parse(r.response_window_ends));
      const answer = r.agent_d_decision !== 'להמליץ' ? null : decided ? r.user_status : replaced ? 'הוחלפה' : open ? 'ממתין' : 'לא נענתה בזמן';
      const bought = executions.filter((e) => e.recommendation_id === r.id && e.side === 'buy' && during(e.executed_at));
      return {
        id: r.id, ticker: r.stocks?.ticker ?? null, scope: r.scope, decision: r.agent_d_decision, createdAt: r.created_at,
        answer,
        rejectionReason: answer === 'נדחה' ? r.rejection_reason ?? null : null,
        rejectionNote: answer === 'נדחה' ? r.rejection_note ?? null : null,
        responseMinutes: decided ? Math.round((Date.parse(r.user_decided_at) - Date.parse(r.created_at)) / 60_000) : null,
        proposedQuantity: r.proposed_quantity ?? null,
        boughtQuantity: bought.length ? bought.reduce((sum, e) => sum + e.quantity, 0) : null
      };
    });

  const count = (answer) => rows.filter((r) => r.answer === answer).length;
  const minutes = rows.flatMap((r) => (r.responseMinutes === null ? [] : [r.responseMinutes]));
  return {
    summary: {
      recommendations: rows.length,
      recommended: rows.filter((r) => r.decision === 'להמליץ').length,
      approved: count('אושר'), rejected: count('נדחה'), expired: count('לא נענתה בזמן'), replaced: count('הוחלפה'),
      answered: minutes.length, medianResponseMinutes: median(minutes)
    },
    recommendations: rows,
    failures: runs.filter((r) => r.status === 'failed' && during(r.started_at))
      .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
      .map((r) => ({ startedAt: r.started_at, error: r.error ?? null }))
  };
}

export async function getDetails(query, now = Date.now()) {
  const [portfolios, recommendations, executions, runs] = await Promise.all([
    query('portfolios', { select: 'experiment_start,experiment_end', order: 'id.asc', limit: '1' }),
    query('recommendations', { select: 'id,replaces_id,scope,agent_d_decision,created_at,response_window_ends,user_status,user_decided_at,rejection_reason,rejection_note,proposed_quantity,is_synthetic,stocks(ticker)', is_synthetic: 'is.false' }),
    query('executions', { select: 'recommendation_id,side,quantity,executed_at' }),
    query('agent_runs', { select: 'status,error,started_at', status: 'eq.failed' })
  ]);
  return calculateDetails({ portfolio: portfolios[0], recommendations, executions, runs }, now);
}
