// Stand-in for Neon Auth (key server) and the Neon Data API.
import { createServer } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

/** A rate or price that was read from its real source. Rows without these fields are invented ones. */
const FX = { source: 'בנק ישראל', fetched_at: '2026-12-10T10:05:00Z' };
const PRICE = { source: 'Alpha Vantage', fetched_at: '2026-12-10T10:05:00Z' };

export const TABLES = {
  holdings: [
    { id: 1, scope: 'short', quantity: 10, avg_cost: 100, cost_ils: 3700, opened_at: '2026-12-01T10:00:00Z', stock_id: 7, stocks: { ticker: 'AAA', name: 'Alpha', market: 'US', exchange: 'NASDAQ', currency: 'USD' } },
    { id: 2, scope: 'medium', quantity: 5, avg_cost: 50, cost_ils: 250, opened_at: '2026-12-02T10:00:00Z', stock_id: 8, stocks: { ticker: 'BBB', name: 'Beta', market: 'US', exchange: 'NYSE', currency: 'ILS' } }
  ],
  fx_rates: [{ rate: 3.7, as_of: '2026-12-10T10:00:00Z', ...FX }],
  scopes: [
    { id: 1, scope: 'total', initial_capital: 30000, review_threshold: 1500, pause_threshold: 3000, status: 'active' },
    { id: 2, scope: 'short', initial_capital: 20000, review_threshold: 1000, pause_threshold: 2000, status: 'active' },
    { id: 3, scope: 'medium', initial_capital: 10000, review_threshold: 500, pause_threshold: 1000, status: 'active' }
  ],
  portfolios: [{ initial_capital: 30000, experiment_start: '2026-10-01T07:00:00Z', experiment_end: '2026-12-31T22:00:00Z' }],
  diversification_policies: [{ status: 'הצעה – ממתין לאישור', policy: {}, proposed_at: '2026-12-01T10:00:00Z' }],
  prices: [
    { stock_id: 7, price: 110, as_of: '2026-12-10T10:00:00Z', ...PRICE },
    { stock_id: 8, price: 48, as_of: '2026-11-01T10:00:00Z', ...PRICE }
  ],
  recommendations: [{ id: 1, stock_id: 7, scope: 'short', agent_d_decision: 'להמשיך לעקוב', agent_b_fact: 'f', agent_b_interpretation: 'i', rationale: 'r', proposed_quantity: null, created_at: '2026-12-09T10:00:00Z', response_window_ends: '2026-12-09T11:00:00Z', user_status: 'פג תוקף', stocks: { ticker: 'AAA', name: 'Alpha', exchange: 'NASDAQ' } }],
  executions: [],
  cost_models: [{ fee_rate: 0.0008, fee_min_ils: 2, fx_cost_rate: 0.0015, status: 'הצעה – ממתין לאישור' }],
  risk_events: [],
  app_users: [{ availability: 'זמין', response_window_minutes: 60, fast_window_until: null }],
  stocks: [{ id: 7 }, { id: 8 }],
  agent_runs: [],
  agent_findings: []
};

export const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});

export async function startFakeNeon() {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const otherKey = (await generateKeyPair('EdDSA')).privateKey;
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
  const state = { tables: structuredClone(TABLES), requests: [], failTable: null, failKeys: false, rpc: {} };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (url.pathname === '/auth/.well-known/jwks.json') return state.failKeys ? json(500, {}) : json(200, { keys: [jwk] });
    if (url.pathname.startsWith('/rest/rpc/')) {
      const name = url.pathname.slice('/rest/rpc/'.length);
      let text = '';
      for await (const chunk of req) text += chunk;
      const args = JSON.parse(text);
      state.requests.push({ rpc: name, authorization: req.headers.authorization, args });
      // state.rpc[name] is the answer, a function of the arguments, or an Error like the database's own refusals.
      const answer = typeof state.rpc[name] === 'function' ? state.rpc[name](args) : state.rpc[name];
      return answer instanceof Error ? json(400, { code: '23514', message: answer.message }) : json(200, answer ?? null);
    }
    const table = url.pathname.replace('/rest/', '');
    state.requests.push({ table, authorization: req.headers.authorization, params: Object.fromEntries(url.searchParams) });
    if (table === state.failTable) return json(500, { message: 'secret database detail' });
    let rows = state.tables[table];
    if (!rows) return json(404, {});
    const id = /^eq\.(\d+)$/.exec(url.searchParams.get('stock_id') ?? '')?.[1];
    if (id) rows = rows.filter((r) => r.stock_id === Number(id));
    json(200, rows);
  });
  const base = await listen(server);
  const authUrl = `${base}/auth`;

  // Like the real Neon Auth: user tokens are issued by the origin, anonymous ones by the full auth URL.
  const token = ({ role = 'authenticated', iss = role === 'anonymous' ? authUrl : base, aud = base, exp = '5m', key = privateKey } = {}) =>
    new SignJWT({ role }).setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setSubject('user-1').setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(key);

  return { authUrl, dataApiUrl: `${base}/rest`, state, token, otherKey, close: () => server.close() };
}
