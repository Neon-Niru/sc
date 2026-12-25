import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApiHandler } from './lib/handlers.js';
import { createJsonStorage, createUnavailableStorage } from './lib/storage.js';
import { MAX_BODY_BYTES } from './lib/contracts.js';

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve('public');
const DEV_ROOT = path.resolve('dev');
const MAX_UPSTREAM_BYTES = 4 * 1024 * 1024;

// Local-only development configuration (untracked .env.local); never used in production.
function loadLocalEnv() {
  const file = path.resolve('.env.local');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}
loadLocalEnv();

function isLocalHost(req) {
  if (process.env.NODE_ENV === 'production') return false;
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  const remote = String(req.socket?.remoteAddress || '');
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  return loopback && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1');
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function send(res, status, body, headers = { 'content-type': 'application/json; charset=utf-8' }) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    ...headers
  });
  if (body === null || body === undefined) return res.end();
  res.end(Buffer.isBuffer(body) ? body : typeof body === 'string' ? body : JSON.stringify(body));
}

function getText(urlString, opts = {}, timeout = 12000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlString); } catch { return reject(new Error('Invalid upstream URL')); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return reject(new Error('Unsupported upstream protocol'));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout
    }, r => {
      let bytes = 0;
      let data = '';
      r.setEncoding('utf8');
      r.on('data', chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_UPSTREAM_BYTES) {
          req.destroy(new Error('Upstream response too large'));
          return;
        }
        data += chunk;
      });
      r.on('end', () => {
        if (r.statusCode >= 200 && r.statusCode < 300) return resolve(data);
        reject(new Error(`Upstream status ${r.statusCode}`));
      });
      r.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Upstream timeout')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function readBody(req) {
  let raw = '';
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw new Error('Request too large');
    raw += chunk;
  }
  return raw;
}

function clientKey(req) {
  const addr = String(req.socket?.remoteAddress || 'local');
  return crypto.createHash('sha256').update(addr).digest('hex').slice(0, 12);
}

const PARTNERS = [];
let partnerSeq = 0;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function junctionSheetHtml(bbox) {
  const [south, west, north, east] = bbox;
  const rows = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8'];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Shade Commons — Junction sheet</title>
<style>
@page{size:A4 portrait;margin:12mm}
*{box-sizing:border-box}
body{font-family:Arial,sans-serif;color:#10251d;margin:0;font-size:11px;line-height:1.5}
header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #10251d;padding-bottom:8px;margin-bottom:14px}
h1{font-size:18px;margin:0}
.meta{font-size:10px;color:#445}
.bbox{font-family:monospace;font-size:10px;margin-bottom:14px}
.junctions{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.junction{border:1px solid #10251d;border-radius:4px;padding:8px;min-height:112px;page-break-inside:avoid}
.junction h2{font-size:12px;margin:0 0 6px;border-bottom:1px solid #bbb;padding-bottom:3px}
.junction p{margin:2px 0;color:#333}
.foot{margin-top:14px;font-size:9px;color:#555;border-top:1px solid #bbb;padding-top:6px}
.print-btn{margin-bottom:12px;padding:8px 14px;border:1px solid #10251d;background:#fff;border-radius:6px;font-weight:700;cursor:pointer}
@media print{.print-btn{display:none}}
</style></head><body>
<button class="print-btn" type="button" onclick="window.print()">Print this A4 sheet</button>
<header><div><h1>Shade Commons · Junction Sheet</h1><div class="meta">Field survey record — A4 portrait</div></div><div class="meta">Date: ____________ &nbsp; Surveyor: ____________</div></header>
<div class="bbox">Area (south, west, north, east): ${escapeHtml(south.toFixed(4))}, ${escapeHtml(west.toFixed(4))}, ${escapeHtml(north.toFixed(4))}, ${escapeHtml(east.toFixed(4))}</div>
<div class="junctions">${rows.map(id => `<section class="junction"><h2>${id} — junction</h2><p>Intersection / landmark: ____________________</p><p>Shade sources present: ____________________</p><p>Seating / bench: ____ &nbsp; Shelter: ____</p><p>Notes: __________________________________</p></section>`).join('')}</div>
<div class="foot">Mapped candidates are not field-verified measurements. Record what you observe on site. Shade Commons · ${escapeHtml(new Date().toISOString().slice(0, 10))}</div>
</body></html>`;
}

export function createServer({
  storage = (process.env.REPORTS_DISABLED === 'true'
    ? createUnavailableStorage('Reporting is disabled by server configuration.')
    : createJsonStorage({ file: process.env.REPORTS_FILE || path.resolve('data/reports.json') })),
  handleApi = createApiHandler({ getText, readBody, clientKey, env: process.env, storage }),
  root = ROOT
} = {}) {
  return http.createServer(async (req, res) => {
    try {
      let u;
      try { u = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, { ok: false, error: 'Invalid request URL.' }); }
      if (u.pathname === '/api/partners') {
        if (req.method === 'GET') return send(res, 200, { ok: true, partners: PARTNERS, total: PARTNERS.length });
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });
        let raw;
        try { raw = await readBody(req); } catch (e) { return send(res, 413, { ok: false, error: e.message }); }
        let body;
        try { body = JSON.parse(raw.trim() || '{}'); } catch { return send(res, 400, { ok: false, error: 'Invalid JSON body.' }); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, error: 'Invalid partner request.' });
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (name.length < 2 || name.length > 120) return send(res, 400, { ok: false, error: 'Partner name is required (2 to 120 characters).' });
        const partner = {
          id: `partner-${++partnerSeq}`,
          name,
          kind: typeof body.kind === 'string' ? body.kind.trim().slice(0, 60) : '',
          pledge: typeof body.pledge === 'string' ? body.pledge.trim().slice(0, 600) : '',
          contact: typeof body.contact === 'string' ? body.contact.trim().slice(0, 120) : '',
          createdAt: new Date().toISOString()
        };
        PARTNERS.push(partner);
        if (PARTNERS.length > 500) PARTNERS.shift();
        return send(res, 201, { ok: true, partner, total: PARTNERS.length });
      }
      if (u.pathname === '/sheet') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'Method not allowed.' });
        const nums = String(u.searchParams.get('bbox') || '').split(',').map(Number);
        const [south, west, north, east] = nums;
        const valid = nums.length === 4 && nums.every(Number.isFinite) && south < north && west < east &&
          Math.abs(south) <= 90 && Math.abs(north) <= 90 && Math.abs(west) <= 180 && Math.abs(east) <= 180;
        if (!valid) return send(res, 400, 'Invalid bbox. Use /sheet?bbox=south,west,north,east.', { 'content-type': 'text/plain; charset=utf-8' });
        const html = junctionSheetHtml([south, west, north, east]);
        return send(res, 200, req.method === 'HEAD' ? undefined : html, { 'content-type': 'text/html; charset=utf-8' });
      }
      if (u.pathname.startsWith('/api/')) {
        const result = await handleApi(req, u);
        return send(res, result.status, result.json, result.headers);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'Method not allowed.' });
      const requestPath = u.pathname.replace(/\/$/, '') || '/';
      if (requestPath.startsWith('/dev/')) {
        if (!isLocalHost(req)) return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
        if (requestPath === '/dev/shademap-key.js') {
          const key = process.env.SHADEMAP_API_KEY || '';
          // Browser-side toolkit requires the key in JS; this endpoint is localhost-only and never cached.
          const body = `window.__SHADEMAP_DEV_KEY=${JSON.stringify(key)};`;
          return send(res, 200, req.method === 'HEAD' ? undefined : body, { 'content-type': 'text/javascript; charset=utf-8' });
        }
        if (requestPath.startsWith('/dev/spike/')) {
          const rel = requestPath.replace('/dev/spike/', '');
          const fp = path.resolve(DEV_ROOT, rel);
          if (fp !== DEV_ROOT && !fp.startsWith(DEV_ROOT + path.sep)) return send(res, 403, 'Forbidden', { 'content-type': 'text/plain; charset=utf-8' });
          try {
            const st = fs.statSync(fp);
            if (!st.isFile()) throw new Error('Not a file');
            return send(res, 200, req.method === 'HEAD' ? undefined : fs.readFileSync(fp), { 'content-type': mime[path.extname(fp)] || 'application/octet-stream' });
          } catch {
            return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
          }
        }
        return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
      }
      const rel = requestPath === '/' ? 'index.html' : requestPath === '/map' ? 'map.html' : requestPath.replace(/^\/+/, '');
      const fp = path.resolve(root, rel);
      if (fp !== root && !fp.startsWith(root + path.sep)) return send(res, 403, 'Forbidden', { 'content-type': 'text/plain; charset=utf-8' });
      try {
        const st = fs.statSync(fp);
        if (!st.isFile()) throw new Error('Not a file');
        return send(res, 200, req.method === 'HEAD' ? undefined : fs.readFileSync(fp), { 'content-type': mime[path.extname(fp)] || 'application/octet-stream' });
      } catch {
        return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
      }
    } catch {
      return send(res, 500, { ok: false, error: 'Internal server error.' });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createServer().listen(PORT, () => console.log(`Shade Commons India (Stage 3.6 restored) running at http://localhost:${PORT}`));
}
