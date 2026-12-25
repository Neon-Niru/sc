import { createApiHandler } from './lib/handlers.js';
import { createD1Storage } from './lib/storage.js';
import { MAX_BODY_BYTES } from './lib/contracts.js';

const MAX_UPSTREAM_BYTES = 4 * 1024 * 1024;
const cache = new Map();
const recent = new Map();

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'access-control-allow-origin': '*'
  }
});

async function getText(urlString, opts = {}, timeout = 12000) {
  let u;
  try { u = new URL(urlString); } catch { throw new Error('Invalid upstream URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Unsupported upstream protocol');
  const length = Number(opts.headers?.['Content-Length'] ?? 0);
  if (length > MAX_UPSTREAM_BYTES) throw new Error('Upstream response too large');
  const r = await fetch(u.toString(), {
    method: opts.method || 'GET',
    headers: opts.headers || {},
    body: opts.body,
    signal: AbortSignal.timeout(timeout)
  });
  if (!r.ok) throw new Error(`Upstream status ${r.status}`);
  const text = await r.text();
  if (text.length > MAX_UPSTREAM_BYTES) throw new Error('Upstream response too large');
  return text;
}

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new Error('Request too large');
  return text;
}

function clientKey(req) {
  const ip = req.headers?.get?.('cf-connecting-ip') || req.headers?.get?.('x-forwarded-for') || 'local';
  let hash = 2166136261;
  for (let i = 0; i < ip.length; i++) {
    hash ^= ip.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function createWorker({
  cacheStore = cache,
  recentStore = recent,
  now = () => Date.now(),
  makeHandler
} = {}) {
  const build = makeHandler || (env => createApiHandler({
    getText, readBody, clientKey, env, cache: cacheStore, recent: recentStore, now,
    storage: createD1Storage(env?.DB)
  }));
  return {
    async fetch(request, env) {
      const u = new URL(request.url);
      // Read-only partner list so /map never gets a 404 when it checks the count.
      if (u.pathname === '/api/partners' && request.method === 'GET') {
        return json({ ok: true, items: [], partners: [], total: 0 });
      }
      if (u.pathname.startsWith('/api/')) {
        try {
          const result = await build(env)(request, u);
          if (result.status === 204) {
            return new Response(null, { status: 204, headers: result.headers });
          }
          return json(result.json, result.status);
        } catch {
          return json({ ok: false, error: 'Internal server error.' }, 500);
        }
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ ok: false, error: 'Method not allowed.' }, 405);
      }
      const assetPath = u.pathname === '/' ? '/index.html' : u.pathname === '/map' ? '/map.html' : u.pathname;
      if (env?.ASSETS?.fetch) {
        return env.ASSETS.fetch(new Request(new URL(assetPath, request.url), request));
      }
      return json({ ok: false, error: 'Not found.' }, 404);
    }
  };
}

export default createWorker();
