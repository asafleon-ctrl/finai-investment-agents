/** The user's availability as the screens show it, judged by the server's clock. */
export async function getAvailability(query, rpc, now = Date.now()) {
  const [users, operator] = await Promise.all([
    query('app_users', { select: 'availability,unavailable_until,fast_window_until', limit: '1' }),
    rpc('is_agent_operator', {})
  ]);
  const user = users[0];
  if (!user) throw new Error('no user row');
  return {
    available: user.availability === 'זמין',
    unavailableUntil: user.unavailable_until,
    // The fast window closes by itself: once its end has passed there is no window.
    fastUntil: Date.parse(user.fast_window_until) > now ? user.fast_window_until : null,
    now: new Date(now).toISOString(),
    operator: operator === true
  };
}
