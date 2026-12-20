// Runs the real browser scripts' data path: FinAIData -> frontend -> backend -> (fake) Neon.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import vm from 'node:vm';
import { createApp as createBackend } from '../backend/src/app.js';
import { listen, startFakeNeon } from '../backend/test/fake-neon.js';
import { createApp as createFrontend } from '../frontend/app.js';

let neon, backend, frontend, base;
before(async () => {
  neon = await startFakeNeon();
  backend = createBackend(neon);
  frontend = createFrontend({ backendUrl: await listen(backend) });
  base = await listen(frontend);
});
after(() => { frontend.close(); backend.close(); neon.close(); });

/** Loads finai-data.js as the server serves it, with a stubbed sign-in that hands out `tokens` in turn. */
async function loadClient(tokens) {
  const auth = { cleared: 0, getJwt: async () => tokens[Math.min(auth.cleared, tokens.length - 1)], clearTokens: () => { auth.cleared++; } };
  const window = { FinAIAuth: auth };
  const code = await (await fetch(`${base}/shared/finai-data.js`)).text();
  vm.runInNewContext(code, { window, Intl, fetch: (path, opts) => fetch(base + path, opts) });
  return { data: window.FinAIData, auth };
}

test('a signed-in user loads the holdings through both servers', async () => {
  const { data } = await loadClient([await neon.token()]);
  const result = await data.get('holdings');
  assert.equal(result.holdings.length, 2);
  assert.equal(result.prices.length, 2);
});

test('a rejected token is replaced once and the request succeeds', async () => {
  const expired = await neon.token({ exp: Math.floor(Date.now() / 1000) - 60 });
  const { data, auth } = await loadClient([expired, await neon.token()]);
  assert.equal((await data.get('holdings')).holdings.length, 2);
  assert.equal(auth.cleared, 1);
});

test('without a valid user the data stays closed', async () => {
  const anonymous = await loadClient([await neon.token({ role: 'anonymous' })]);
  await assert.rejects(anonymous.data.get('holdings'), /holdings 401/);
  const signedOut = await loadClient([null]);
  await assert.rejects(signedOut.data.get('holdings'), /not signed in/);
});
