import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import vm from 'node:vm';
import { createApp } from '../app.js';

const SCREENS = new URL('../public/screens/', import.meta.url);
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));

let app, base, backend, seen;
before(async () => {
  backend = createServer((req, res) => {
    seen = { url: req.url, headers: req.headers };
    res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"unauthorized"}');
  });
  app = createApp({ backendUrl: await listen(backend) });
  base = await listen(app);
});
after(() => { app.close(); backend.close(); });

/** Sends the path as is; fetch() would normalise "..". */
const rawGet = (path) => new Promise((resolve, reject) => {
  request(base + '/', { path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
});

test('/ goes to the home screen', async () => {
  const res = await fetch(base, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/screens/02-home-v2.html');
});

test('every screen is served, and every local file it links to exists', async () => {
  const screens = (await readdir(SCREENS)).filter((f) => f.endsWith('.html'));
  assert.ok(screens.length >= 11);
  for (const name of screens) {
    const url = `${base}/screens/${name}`;
    const res = await fetch(url);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const html = await res.text();
    for (const [, link] of html.matchAll(/\b(?:src|href)="([^"#]+)"/g)) {
      if (/^[a-z]+:/i.test(link)) continue;
      assert.equal((await fetch(new URL(link, url))).status, 200, `${name} -> ${link}`);
    }
  }
});

test('every app screen requires sign-in, loads accessibility and shows the simulated-money marker', async () => {
  for (const name of (await readdir(SCREENS)).filter((f) => /^0[1-8]/.test(f))) {
    const html = await readFile(new URL(name, SCREENS), 'utf8');
    assert.match(html, /shared\/finai-auth\.js/, name);
    assert.doesNotMatch(html, /name="finai-auth" content="public"/, name);
    assert.match(html, /shared\/accessibility\.js/, name);
    assert.match(html, /מדומה/, name);
  }
});

test('files outside public/ are not served', async () => {
  for (const path of ['/server.js', '/../server.js', '/%2e%2e/server.js', '/..%2fserver.js', '/..%5cserver.js', '/screens/..%2f..%2fpackage.json']) {
    assert.equal(await rawGet(path), 404, path);
  }
  assert.equal(await rawGet('/%'), 400);
  assert.equal(await rawGet('/%00'), 400);
});

test('/api is proxied with the token and query, without cookies', async () => {
  const res = await fetch(`${base}/api/holdings?a=1`, { headers: { Authorization: 'Bearer t', Cookie: 'secret=1' } });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'unauthorized' });
  assert.equal(seen.url, '/api/holdings?a=1');
  assert.equal(seen.headers.authorization, 'Bearer t');
  assert.equal(seen.headers.cookie, undefined);
});

test('a backend that is down gives 502; writes outside the API are refused', async () => {
  const lonely = createApp({ backendUrl: 'http://127.0.0.1:1' });
  const url = await listen(lonely);
  assert.equal((await fetch(`${url}/api/holdings`)).status, 502);
  assert.equal((await fetch(`${url}/health`)).status, 200);
  lonely.close();
  assert.equal((await fetch(`${base}/screens/02-home-v2.html`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/api/holdings`, { method: 'DELETE' })).status, 405);
});

test('the server tells the browser which Neon branch to sign in to', async () => {
  const configFrom = async (url) => {
    const window = {};
    vm.runInNewContext(await (await fetch(`${url}/shared/config.js`)).text(), { window });
    return window.FINAI_CONFIG.authUrl;
  };
  assert.equal(await configFrom(base), undefined); // finai-auth.js then uses its default
  const dev = createApp({ backendUrl: 'http://127.0.0.1:9', authUrl: 'https://dev.example/neondb/auth' });
  assert.equal(await configFrom(await listen(dev)), 'https://dev.example/neondb/auth');
  dev.close();
});

test('every screen that signs users in loads the environment settings first', async () => {
  for (const name of (await readdir(SCREENS)).filter((f) => f.endsWith('.html'))) {
    const html = await readFile(new URL(name, SCREENS), 'utf8');
    if (html.includes('shared/finai-auth.js')) assert.ok(html.indexOf('shared/config.js') > 0 && html.indexOf('shared/config.js') < html.indexOf('shared/finai-auth.js'), name);
  }
});
