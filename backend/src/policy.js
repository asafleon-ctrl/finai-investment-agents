/** The latest diversification policy, which is the one that counts, and whether the user may act on it. */
export async function getPolicy(query, rpc, { enabled }) {
  const [rows, operator] = await Promise.all([
    query('diversification_policies', { select: 'id,status,policy,proposed_at,decided_at', order: 'proposed_at.desc,id.desc', limit: '1' }),
    rpc('is_agent_operator', {}).catch(() => false)
  ]);
  return { enabled, operator: operator === true, latest: rows[0] ?? null };
}
