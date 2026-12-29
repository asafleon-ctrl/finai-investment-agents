// Serves the static screens in public/ and proxies /api/* to the backend,
// so the browser talks to one origin and the backend needs no CORS.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./public', import.meta.url));
const HOME = '/screens/02-home-v2.html';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

const sendJson = (res, status, data) =>
  send(res, status, JSON.stringify(data), { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });

async function proxy(req, res, url, backendUrl) {
  const target = new URL(backendUrl);
  target.pathname = url.pathname;
  target.search = url.search;
  const headers = { accept: 'application/json' };
  // Only the bearer token is forwarded; cookies stay out of the backend.
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  const isPost = req.method === 'POST';
  let body;
  if (isPost) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 10_000) return sendJson(res, 413, { error: 'too_large' });
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
    headers['content-type'] = 'application/json';
  }
  try {
    const upstream = await fetch(target, { method: isPost ? 'POST' : 'GET', headers, body, redirect: 'manual',
      // A policy proposal waits for the model.
      signal: AbortSignal.timeout(url.pathname === '/api/policy/propose' ? 200_000 : 20_000) });
    const answer = Buffer.from(await upstream.arrayBuffer());
    send(res, upstream.status, answer, {
      'Content-Type': upstream.headers.get('content-type') ?? TYPES['.json'],
      'Cache-Control': 'no-store'
    });
  } catch (err) {
    console.error('backend unreachable:', err.message);
    sendJson(res, 502, { error: 'backend_unavailable' });
  }
}

async function serveFile(res, pathname) {
  const file = resolve(join(ROOT, pathname));
  if (!file.startsWith(ROOT + sep)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  try {
    const body = await readFile(file);
    send(res, 200, body, {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
  } catch {
    send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  }
}

export function createApp({ backendUrl, authUrl }) {
  // Each environment signs users in against its own Neon branch. Unset means the default in finai-auth.js.
  const config = `window.FINAI_CONFIG = ${JSON.stringify({ authUrl: authUrl ? new URL(authUrl).href : undefined })};\n`;
  return createServer(async (req, res) => {
    const isApiPost = req.method === 'POST' && req.url.startsWith('/api/');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isApiPost) {
      return send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
    }
    let url, pathname;
    try {
      url = new URL(req.url, 'http://localhost');
      pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\0')) throw new Error('null byte');
    } catch {
      return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });
    }
    if (pathname === '/shared/config.js') {
      return send(res, 200, config, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
    }
    if (pathname === '/health') return sendJson(res, 200, { status: 'ok' });
    if (pathname === '/') return send(res, 302, '', { Location: HOME });
    if (url.pathname.startsWith('/api/')) return proxy(req, res, url, backendUrl);
    return serveFile(res, pathname);
  });
}
