import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { getLatestRun, proposePolicy, runAgents, STOCK } from './agents.js';
import { createAuthenticator, tokenExpiry, Unauthorized } from './auth.js';
import { getAvailability } from './availability.js';
import { getHoldings } from './holdings.js';
import { getHome } from './home.js';
import { refreshMarket } from './market-refresh.js';
import { getNotifications } from './notifications.js';
import { emptyUsage } from './openai.js';
import { getPolicy } from './policy.js';
import { checkPurchase, MAX_QUANTITY } from './purchase.js';
import { getSnapshot, loadSaved } from './snapshot.js';

/** A refusal with a reason the screen can explain. */
class Refused extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

// The database functions of 0005, 0008, 0009, 0012, 0013, 0014 and 0016 refuse with these codes.
const DATABASE_REFUSALS = {
  not_operator: 403, already_running: 409, daily_limit: 429, user_unavailable: 409,
  nothing_to_decide: 409, already_decided: 409, window_closed: 409, policy_replaced: 409, bad_policy: 409,
  experiment_not_over: 409, too_many_snapshots: 429, bad_availability: 400, unknown_notification: 404,
  // A purchase that stopped being possible between the check and the recording.
  ...Object.fromEntries(['total_changed', 'already_bought', 'nothing_to_buy', 'no_current_price', 'over_policy', 'over_sector', 'no_sector', 'policy_not_approved', 'cost_model_not_approved',
    'not_enough_cash', 'entries_paused', 'outside_experiment', 'recommendation_not_approved', 'recommendation_replaced'].map((code) => [code, 409]))
};
const whole = (n, max) => Number.isInteger(n) && n >= 1 && n <= max;
const REASONS = ['סיכון גבוה', 'צורך בנזילות', 'טווח לא מתאים', 'סיבה אחרת'];

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10_000) throw new Refused(413, 'too_large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {};
  } catch {
    throw new Refused(400, 'bad_request');
  }
}

/** Neon Data API client that acts as the token's user. */
function createDatabase(dataApiUrl, token) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  return {
    async query(table, params) {
      const res = await fetch(`${dataApiUrl}/${table}?${new URLSearchParams(params)}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Neon Data API: ${table} returned ${res.status}`);
      return res.json();
    },
    async rpc(name, args) {
      const res = await fetch(`${dataApiUrl}/rpc/${name}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(10_000)
      });
      const body = await res.json().catch(() => null);
      if (res.ok) return body;
      if (Object.hasOwn(DATABASE_REFUSALS, body?.message)) throw new Refused(DATABASE_REFUSALS[body.message], body.message);
      throw new Error(`Neon Data API: ${name} returned ${res.status}`);
    }
  };
}

export function createApp({ authUrl, dataApiUrl, agents = { ask: null, market: null } }) {
  const authenticate = createAuthenticator(authUrl);
  let refreshing = false;
  let proposing = false;

  /** Runs after the answer was sent: a cycle takes minutes, and the screen checks for the result. */
  async function work(run, { query, rpc }) {
    const usage = emptyUsage();
    try {
      const { details, findings, recommendation } = await runAgents({ ...agents, query, usage });
      const save = () => rpc('finish_agent_run', { p_run: run, p_details: details, p_findings: findings, p_recommendation: recommendation });
      // The run is already paid for, so a passing database fault gets more tries. A repeat cannot save twice: the run must still be open.
      await save().catch(() => delay(1000).then(save)).catch(() => delay(3000).then(save));
    } catch (err) {
      const code = err.name === 'TimeoutError' ? 'timeout' : /^openai_\w+$/.test(err.message) ? err.message : 'internal';
      // Node can quote the request's headers in an error, and they hold the key, so an unknown message is not logged.
      console.error(`agent run ${run} failed:`, code, err.message.startsWith('Neon Data API') ? err.message : err.name);
      await rpc('fail_agent_run', { p_run: run, p_error: code, p_details: { usage } })
        .catch((e) => console.error(`agent run ${run} could not be closed:`, e.message));
    }
  }

  const ROUTES = {
    'GET /api/holdings': ({ query }) => getHoldings(query),
    // Only an operator is offered the price refresh button.
    'GET /api/home': async ({ query, rpc }) => {
      const [home, operator] = await Promise.all([getHome(query), rpc('is_agent_operator', {}).catch(() => false)]);
      return { ...home, operator: operator === true };
    },
    'POST /api/market/refresh': async ({ query, rpc }) => {
      if (!agents.market) throw new Refused(503, 'market_off');
      // Price requests are limited per day, so only an operator may spend them, one refresh at a time.
      if (await rpc('is_agent_operator', {}) !== true) throw new Refused(403, 'not_operator');
      if (refreshing) throw new Refused(409, 'already_running');
      refreshing = true;
      try {
        return await refreshMarket({ query, rpc, market: agents.market });
      } finally {
        refreshing = false;
      }
    },
    'GET /api/snapshot': ({ query, rpc }) => getSnapshot(query, rpc),
    // Takes nothing from the request: the database copies the rows by itself.
    'POST /api/snapshot': async ({ query, rpc }) => {
      if (await rpc('is_agent_operator', {}) !== true) throw new Refused(403, 'not_operator');
      if ((await loadSaved(query))?.final) throw new Refused(409, 'already_final');
      return { version: await rpc('save_experiment_snapshot', {}) };
    },
    'GET /api/agents': ({ query, rpc }) => getLatestRun(query, rpc, { enabled: Boolean(agents.ask), hasPrices: Boolean(agents.market?.hasPrices) }),
    'POST /api/agents': async (db, req, token) => {
      if (!agents.ask) throw new Refused(503, 'agents_off');
      // The result is saved with this token, so it must outlive the run. The screen then retries with a new one.
      if (tokenExpiry(token) - Date.now() < 8 * 60_000) throw new Unauthorized('token too old for a run');
      const run = await db.rpc('start_agent_run', { p_ticker: STOCK.ticker, p_scope: STOCK.scope });
      work(run, db);
      return { run };
    },
    'GET /api/notifications': ({ query, rpc }) => getNotifications(query, rpc),
    'POST /api/notifications/opened': async ({ rpc }, req) => {
      const { id } = await readJson(req);
      if (!whole(id, 2 ** 31 - 1)) throw new Refused(400, 'bad_request');
      await rpc('mark_notification_opened', { p_id: id });
      return { saved: true };
    },
    'GET /api/availability': ({ query, rpc }) => getAvailability(query, rpc),
    // {available: true}, or {available: false} with either minutes or until.
    'POST /api/availability': async ({ rpc }, req) => {
      const { available, minutes = null, until = null } = await readJson(req);
      const valid = typeof available === 'boolean' && (minutes === null || Number.isInteger(minutes)) &&
        (until === null || (typeof until === 'string' && !Number.isNaN(Date.parse(until))));
      if (!valid) throw new Refused(400, 'bad_request');
      await rpc('set_availability', { p_available: available, p_minutes: minutes, p_until: until });
      return { saved: true };
    },
    // {minutes: null} turns the fast window off.
    'POST /api/availability/fast-window': async ({ rpc }, req) => {
      const { minutes } = await readJson(req);
      if (minutes !== null && !Number.isInteger(minutes)) throw new Refused(400, 'bad_request');
      await rpc('set_fast_window', { p_minutes: minutes });
      return { saved: true };
    },
    'GET /api/policy': ({ query, rpc }) => getPolicy(query, rpc, { enabled: Boolean(agents.ask) }),
    'POST /api/policy/propose': async ({ query, rpc }, req, token) => {
      if (!agents.ask) throw new Refused(503, 'agents_off');
      const { preference } = await readJson(req);
      if (preference !== undefined && (typeof preference !== 'string' || preference.length > 500)) throw new Refused(400, 'bad_request');
      // The proposal is saved with this token, after the model answered.
      if (tokenExpiry(token) - Date.now() < 4 * 60_000) throw new Unauthorized('token too old for a proposal');
      // Asking the model costs money, so the refusals come before it.
      if (await rpc('is_agent_operator', {}) !== true) throw new Refused(403, 'not_operator');
      const recent = await query('diversification_policies', { select: 'proposed_at', order: 'proposed_at.desc', limit: '5' });
      if (recent.length === 5 && Date.now() - Date.parse(recent[4].proposed_at) < 86_400_000) throw new Refused(429, 'daily_limit');
      if (proposing) throw new Refused(409, 'already_running');
      proposing = true;
      try {
        const policy = await proposePolicy({ ask: agents.ask, query, preference: preference?.trim() || undefined }).catch((err) => {
          // As in work(): an unknown message can quote the request's headers, which hold the key.
          console.error('policy proposal failed:', /^openai_\w+$/.test(err.message) || err.message.startsWith('Neon Data API') ? err.message : err.name);
          throw new Refused(502, 'agent_failed');
        });
        return { id: await rpc('propose_policy', { p_policy: policy }) };
      } finally {
        proposing = false;
      }
    },
    'POST /api/policy/answer': async ({ rpc }, req) => {
      const { id, answer } = await readJson(req);
      if (!Number.isInteger(id) || !['אושר', 'נדחה'].includes(answer)) throw new Refused(400, 'bad_request');
      await rpc('decide_policy', { p_id: id, p_answer: answer });
      return { saved: true };
    },
    // Reads only. Every change of the quantity is checked again.
    'POST /api/purchase/check': async ({ query }, req) => {
      const { recommendation, quantity } = await readJson(req);
      if (!whole(recommendation, 2 ** 31 - 1) || !whole(quantity, MAX_QUANTITY)) throw new Refused(400, 'bad_request');
      const check = await checkPurchase(query, { recommendation, quantity });
      if (!check) throw new Refused(404, 'recommendation_not_found');
      return check;
    },
    // Runs only when the user presses the buy button. `total` is the amount that the button showed.
    'POST /api/purchase': async ({ query, rpc }, req) => {
      const { recommendation, quantity, total } = await readJson(req);
      if (!whole(recommendation, 2 ** 31 - 1) || !whole(quantity, MAX_QUANTITY) || !Number.isFinite(total) || total <= 0) throw new Refused(400, 'bad_request');
      const check = await checkPurchase(query, { recommendation, quantity });
      if (!check) throw new Refused(404, 'recommendation_not_found');
      // The screen shows the new check: what blocks the purchase, or the new amounts to confirm.
      if (!check.valid || check.amounts.total !== total) return { recorded: false, check };
      // The database reads the price and the rate itself, and refuses if the total is no longer the confirmed one.
      await rpc('record_purchase', { p_recommendation: recommendation, p_quantity: quantity, p_total: total });
      return { recorded: true, quantity, total };
    },
    'POST /api/recommendations/answer': async ({ rpc }, req) => {
      const { id, answer, reason = null, note = null } = await readJson(req);
      const valid = Number.isInteger(id) && ['אושר', 'נדחה'].includes(answer) && (reason === null || REASONS.includes(reason)) &&
        (note === null || (typeof note === 'string' && note.length <= 500));
      if (!valid) throw new Refused(400, 'bad_request');
      await rpc('decide_recommendation', { p_id: id, p_answer: answer, p_reason: reason, p_note: note });
      return { saved: true };
    }
  };
  const PATHS = new Set(Object.keys(ROUTES).map((r) => r.split(' ')[1]));

  return createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    const route = `${req.method} ${path}`;
    if (route === 'GET /health') return sendJson(res, 200, { status: 'ok' });
    if (!Object.hasOwn(ROUTES, route)) {
      if (PATHS.has(path) || !['GET', 'POST'].includes(req.method)) return sendJson(res, 405, { error: 'method_not_allowed' });
      return sendJson(res, 404, { error: 'not_found' });
    }

    try {
      const token = await authenticate(req);
      sendJson(res, req.method === 'POST' ? 202 : 200, await ROUTES[route](createDatabase(dataApiUrl, token), req, token));
    } catch (err) {
      if (err instanceof Unauthorized) return sendJson(res, 401, { error: 'unauthorized' });
      if (err instanceof Refused) return sendJson(res, err.status, { error: err.message });
      // Details go to the log only.
      console.error(`${path} failed:`, err.message);
      sendJson(res, 502, { error: 'data_unavailable' });
    }
  });
}
