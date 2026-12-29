const SELECT = 'id,kind,title,sent_at,opened_at,executed_at,recommendations(id,scope,action,version,proposed_amount_ils,response_window_ends,user_status,stocks(ticker,name,exchange))';

/** The notification center, newest first. "open" (still waiting for an answer) is judged by the server's clock. */
export async function getNotifications(query, rpc, now = Date.now()) {
  const [rows, users, operator] = await Promise.all([
    query('notifications', { select: SELECT, order: 'sent_at.desc,id.desc', limit: '50' }),
    query('app_users', { select: 'availability', limit: '1' }),
    rpc('is_agent_operator', {}).catch(() => false)
  ]);
  return {
    notifications: rows.map((n) => {
      const r = n.recommendations;
      return {
        id: n.id, kind: n.kind, title: n.title, sentAt: n.sent_at, openedAt: n.opened_at, executedAt: n.executed_at,
        recommendation: r ? {
          id: r.id, scope: r.scope, action: r.action, version: r.version, amount: r.proposed_amount_ils,
          ticker: r.stocks?.ticker, name: r.stocks?.name, exchange: r.stocks?.exchange, answer: r.user_status,
          windowEnds: r.response_window_ends,
          open: !n.executed_at && r.user_status === 'ממתין' && Date.parse(r.response_window_ends) > now
        } : null
      };
    }),
    // No popup for an opportunity while the user is away (PRD §3).
    available: users[0]?.availability === 'זמין',
    now: new Date(now).toISOString(),
    operator: operator === true
  };
}
