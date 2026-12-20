import { createServer } from 'node:http';
import { createAuthenticator, Unauthorized } from './auth.js';
import { getHoldings } from './holdings.js';
import { getHome } from './home.js';

const ROUTES = { '/api/holdings': getHoldings, '/api/home': (query) => getHome(query) };

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(data));
}

/** Read-only Neon Data API client that acts as the token's user. */
function createQuery(dataApiUrl, token) {
  return async (table, params) => {
    const res = await fetch(`${dataApiUrl}/${table}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) throw new Error(`Neon Data API: ${table} returned ${res.status}`);
    return res.json();
  };
}

export function createApp({ authUrl, dataApiUrl }) {
  const authenticate = createAuthenticator(authUrl);

  return createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method_not_allowed' });
    if (path === '/health') return sendJson(res, 200, { status: 'ok' });
    if (!Object.hasOwn(ROUTES, path)) return sendJson(res, 404, { error: 'not_found' });

    try {
      const token = await authenticate(req);
      sendJson(res, 200, await ROUTES[path](createQuery(dataApiUrl, token)));
    } catch (err) {
      if (err instanceof Unauthorized) return sendJson(res, 401, { error: 'unauthorized' });
      // Details go to the log only.
      console.error(`${path} failed:`, err.message);
      sendJson(res, 502, { error: 'data_unavailable' });
    }
  });
}
