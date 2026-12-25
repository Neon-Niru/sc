import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApiHandler } from '../lib/handlers.js';
import { createServer } from '../server.js';
import { createWorker } from '../worker.js';
import { createMemoryStorage, createJsonStorage } from '../lib/storage.js';

const req = (method, path, body) => ({
  method,
  url: path,
  body: body === undefined ? undefined : JSON.stringify(body),
  headers: { get: () => null }
});
const apiUrl = path => new URL(path, 'http://localhost:3000');

const sampleShape = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const sampleTrip = (length, time, shape) => ({ summary: { length, time }, legs: [{ shape, maneuvers: [{ instruction: 'Turn left' }] }] });

function makeHandler({ calls = [], now = () => Date.now(), clientKey = () => 'test-client', respond } = {}) {
  const cache = new Map();
  const recent = new Map();
  const getText = async (url, opts, timeout) => {
    calls.push({ url, opts, timeout });
    const result = respond(url, opts);
    if (result instanceof Error) throw result;
    return typeof result === 'string' ? result : JSON.stringify(result);
  };
  return {
    handler: createApiHandler({ getText, readBody: async r => r.body || '', cache, recent, now, clientKey }),
    calls,
    cache
  };
}

test('health, removed endpoints, method guards and mode restrictions', async () => {
  const { handler } = makeHandler();
  const health = await handler(req('GET', '/api/health'), apiUrl('/api/health'));
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.shadeComparison.available, false);
  assert.ok(health.json.features.includes('route-alternates'));

  for (const path of ['/api/contributions', '/api/tree-report', '/api/community']) {
    const r = await handler(req('GET', path), apiUrl(path));
    assert.equal(r.status, 404, path);
  }
  assert.ok(health.json.features.includes('comfort-reporting'));
  assert.ok(health.json.features.includes('outdoor-heat-context'));
  const wrongMethod = await handler(req('GET', '/api/route'), apiUrl('/api/route'));
  assert.equal(wrongMethod.status, 405);
  const badCoords = await handler(req('POST', '/api/route', { from: { lat: 200, lon: 0 }, to: { lat: 13, lon: 80 } }), apiUrl('/api/route'));
  assert.equal(badCoords.status, 400);
  for (const mode of ['auto', 'multimodal']) {
    const r = await handler(req('POST', '/api/route', { from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 }, mode }), apiUrl('/api/route'));
    assert.equal(r.status, 400);
  }
});

test('route forwards alternates only for direct 2-point requests, normalizes and caches', async () => {
  const body = { from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 }, mode: 'pedestrian' };
  const { handler, calls } = makeHandler({
    respond: () => ({ trip: sampleTrip(3.4, 2500, sampleShape), alternates: [{ trip: sampleTrip(3.8, 2300, sampleShape + 'A') }] })
  });
  const first = await handler(req('POST', '/api/route', body), apiUrl('/api/route'));
  assert.equal(first.status, 200);
  assert.equal(first.json.distanceKm, 3.4);
  assert.equal(first.json.shape, sampleShape);
  assert.equal(first.json.routes.length, 2);
  assert.equal(first.json.alternatesAvailable, true);
  assert.equal(first.json.shadeComparison.available, false);
  const sent = JSON.parse(calls[0].opts.body);
  assert.equal(sent.alternates, 2);
  assert.equal(sent.directions_type, 'instructions');
  assert.equal(calls[0].timeout, 18000);

  const second = await handler(req('POST', '/api/route', body), apiUrl('/api/route'));
  assert.equal(second.json.cached, true);
  assert.equal(calls.length, 1);
});

test('multipoint routes omit alternates and rapid distinct requests are rate-limited', async () => {
  let clock = 1000000;
  const clockNow = () => clock;
  const body = {
    from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 },
    via: [{ lat: 13.09, lon: 80.28 }], mode: 'bicycle'
  };
  const { handler, calls } = makeHandler({
    now: clockNow,
    respond: () => ({ trip: sampleTrip(5, 1200, sampleShape) })
  });
  const first = await handler(req('POST', '/api/route', body), apiUrl('/api/route'));
  assert.equal(first.status, 200);
  assert.equal('alternates' in JSON.parse(calls[0].opts.body), false);
  assert.equal(first.json.routes.length, 1);

  const limited = await handler(req('POST', '/api/route', { ...body, to: { lat: 13.11, lon: 80.31 } }), apiUrl('/api/route'));
  assert.equal(limited.status, 429);
  assert.equal(limited.json.ok, false);
  assert.ok(limited.json.error.includes('rate-limited'));
  clock += 800;
  const ok = await handler(req('POST', '/api/route', { ...body, to: { lat: 13.11, lon: 80.31 } }), apiUrl('/api/route'));
  assert.equal(ok.status, 200);
});

test('upstream failures never leak status bodies or details', async () => {
  const body = { from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 } };
  const { handler } = makeHandler({
    respond: () => new Error('upstream 429: secret-token=abc body=internal diagnostic')
  });
  const r = await handler(req('POST', '/api/route', body), apiUrl('/api/route'));
  assert.equal(r.status, 503);
  assert.equal(r.json.detail, undefined);
  assert.ok(!JSON.stringify(r.json).includes('secret-token'));
  assert.ok(r.json.error.includes('temporarily unavailable'));
});

test('weather requests expanded hourly + 7-day daily in local timezone and caches by dimensions', async () => {
  const { handler, calls } = makeHandler({
    respond: () => ({
      timezone: 'Asia/Kolkata', utc_offset_seconds: 19800,
      current: { time: '2026-12-25T14:15', temperature_2m: 31, apparent_temperature: 35, relative_humidity_2m: 60, wind_speed_10m: 8, precipitation: 0, weather_code: 0, is_day: 1 },
      hourly: { time: ['2026-12-25T14:00', '2026-12-25T15:00'], temperature_2m: [31, 30], uv_index: [7, 6] },
      daily: { time: Array.from({ length: 7 }, (_, i) => `2026-12-${25 + i}`), temperature_2m_max: [32, 33, 31, 30, 32, 33, 34], temperature_2m_min: [24, 24, 23, 23, 24, 25, 25] }
    })
  });
  const r = await handler(req('GET', '/api/weather?lat=13.08&lon=80.27'), apiUrl('/api/weather?lat=13.08&lon=80.27'));
  assert.equal(r.status, 200);
  assert.equal(r.json.hourly.length, 2);
  assert.equal(r.json.daily.length, 7);
  assert.equal(r.json.timezone, 'Asia/Kolkata');
  assert.equal(r.json.current.uvIndex, 7);
  assert.equal(r.json.heatContext.level, 'high');
  assert.ok(r.json.heatContext.advice.length > 0);
  assert.ok(r.json.heatContext.note.includes('not an on-site measurement'));
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('forecast_days'), '7');
  assert.equal(u.searchParams.get('timezone'), 'auto');
  assert.ok(u.searchParams.get('hourly').includes('precipitation_probability'));
  const again = await handler(req('GET', '/api/weather?lat=13.08&lon=80.27'), apiUrl('/api/weather?lat=13.08&lon=80.27'));
  assert.equal(again.json.cached, true);
  assert.equal(calls.length, 1);
});

test('shade and search endpoints use shared contract and cache by bbox', async () => {
  let clock = 1000000;
  const { handler, calls } = makeHandler({
    now: () => clock,
    respond: (url) => {
      if (url.includes('overpass')) return { elements: [{ type: 'node', id: 1, lat: 13.01, lon: 80.01, tags: { natural: 'tree' } }] };
      if (url.includes('photon')) return { features: [{ geometry: { coordinates: [80.27, 13.08] }, properties: { name: 'Chennai', osm_key: 'place', osm_value: 'city' } }] };
      return { display_name: 'Chennai, India' };
    }
  });
  const shadePath = '/api/shade?south=13.0&west=80.0&north=13.1&east=80.1';
  const s1 = await handler(req('GET', shadePath), apiUrl(shadePath));
  assert.equal(s1.status, 200);
  assert.equal(s1.json.items.length, 1);
  assert.equal(s1.json.shadeComparison.available, false);
  assert.ok(decodeURIComponent(calls[0].opts.body).includes('"natural"="wood"'));
  clock += 1000;
  const s2 = await handler(req('GET', shadePath), apiUrl(shadePath));
  assert.equal(s2.json.cached, true);
  const badBbox = await handler(req('GET', '/api/shade?south=13&west=80&north=14&east=81'), apiUrl('/api/shade?south=13&west=80&north=14&east=81'));
  assert.equal(badBbox.status, 400);

  const searchPath = '/api/search?q=Chennai&kind=location';
  const f = await handler(req('GET', searchPath), apiUrl(searchPath));
  assert.equal(f.status, 200);
  assert.equal(f.json.items[0].name, 'Chennai');
  const revPath = '/api/reverse?lat=13.08&lon=80.27';
  const rev = await handler(req('GET', revPath), apiUrl(revPath));
  assert.equal(rev.json.label, 'Chennai, India');
});


test('reports and verifications require durable storage, validate input and enforce moderator token', async () => {
  const storage = createMemoryStorage();
  const cache = new Map();
  const recent = new Map();
  const handler = createApiHandler({
    getText: async () => '{}',
    readBody: async r => r.body || '',
    cache, recent, clientKey: () => 'test-client',
    env: { MODERATOR_TOKEN: 'mod-secret' },
    storage
  });
  const get = path => handler(req('GET', path), apiUrl(path));
  const post = (path, body, headers) => handler({ ...req('POST', path, body), headers: { get: n => (headers || {})[n.toLowerCase()] || null } }, apiUrl(path));
  const patch = (path, body, headers) => handler({ ...req('PATCH', path, body), headers: { get: n => (headers || {})[n.toLowerCase()] || null } }, apiUrl(path));

  const empty = await get('/api/reports');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json.reports, []);

  const bad = await post('/api/reports', { category: 'water', access: 'public', lat: 13.08, lon: 80.27 });
  assert.equal(bad.status, 400);

  const created = await post('/api/reports', {
    category: 'seating', access: 'public', lat: 13.08, lon: 80.27, name: 'Shaded bench',
    notes: 'Under a neem tree', source: 'walk survey', confirmedDate: '2026-12-20', fieldVerifiedDate: '2026-12-22'
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.report.status, 'pending');
  assert.equal(created.json.report.confirmedDate, '2026-12-20');
  assert.equal(created.json.report.fieldVerifiedDate, '2026-12-22');
  const id = created.json.report.id;

  // Pending reports are not public until a moderator approves them.
  assert.equal((await get('/api/reports')).json.total, 0);

  const noToken = await patch(`/api/reports/${id}`, { status: 'approved' });
  assert.equal(noToken.status, 403);
  const wrongToken = await patch(`/api/reports/${id}`, { status: 'approved' }, { 'x-moderator-token': 'wrong' });
  assert.equal(wrongToken.status, 403);
  const approved = await patch(`/api/reports/${id}`, { status: 'approved' }, { 'x-moderator-token': 'mod-secret' });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.report.status, 'approved');
  const publicList = await get('/api/reports');
  assert.equal(publicList.json.total, 1);
  assert.equal(publicList.json.reports[0].id, id);
  assert.equal((await patch('/api/reports/missing', { status: 'rejected' }, { 'x-moderator-token': 'mod-secret' })).status, 404);

  const verificationDenied = await post('/api/verifications', { category: 'seating', access: 'public', lat: 13.08, lon: 80.27, verifiedDate: '2026-12-23' });
  assert.equal(verificationDenied.status, 403);
  const verification = await post('/api/verifications', { reportId: id, category: 'seating', access: 'public', lat: 13.08, lon: 80.27, notes: 'Confirmed on site', verifiedDate: '2026-12-23' }, { 'x-moderator-token': 'mod-secret' });
  assert.equal(verification.status, 201);
  const listV = await get('/api/verifications');
  assert.equal(listV.status, 200);
  assert.equal(listV.json.total, 1);
  assert.equal(listV.json.verifications[0].reportId, id);
});

test('reporting fails cleanly with a clear message when durable storage is unavailable', async () => {
  const { handler } = makeHandler();
  const list = await handler(req('GET', '/api/reports'), apiUrl('/api/reports'));
  assert.equal(list.status, 503);
  assert.equal(list.json.ok, false);
  assert.ok(list.json.error.includes('durable storage is not configured'));
  const create = await handler(req('POST', '/api/reports', { category: 'tree', access: 'unknown', lat: 13.08, lon: 80.27 }), apiUrl('/api/reports'));
  assert.equal(create.status, 503);
  assert.ok(create.json.error.includes('durable storage is not configured'));
  const verifications = await handler(req('GET', '/api/verifications'), apiUrl('/api/verifications'));
  assert.equal(verifications.status, 503);
});

test('report storage errors are sanitized and never leak internals', async () => {
  const storage = { available: true, reason: '', listReports: async () => { throw new Error('sqlite secret-token=abc disk path=/internal'); }, createReport: async () => { throw new Error('disk full /secret/path'); }, updateReport: async () => { throw new Error('boom'); }, listVerifications: async () => { throw new Error('boom'); }, createVerification: async () => { throw new Error('boom'); } };
  const handler = createApiHandler({ getText: async () => '{}', readBody: async r => r.body || '', storage, env: { MODERATOR_TOKEN: 't' }, clientKey: () => 'c' });
  const list = await handler(req('GET', '/api/reports'), apiUrl('/api/reports'));
  assert.equal(list.status, 503);
  assert.ok(!JSON.stringify(list.json).includes('secret-token'));
  assert.ok(!JSON.stringify(list.json).includes('/internal'));
  const create = await handler(req('POST', '/api/reports', { category: 'shelter', access: 'public', lat: 13.08, lon: 80.27 }), apiUrl('/api/reports'));
  assert.equal(create.status, 503);
  assert.ok(!JSON.stringify(create.json).includes('/secret/path'));
});

test('Node server serves static shell, network-only API contract and 404 for removed endpoints', async () => {
  const { handler } = makeHandler({ respond: () => ({ ok: true }) });
  const server = createServer({ handleApi: handler });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal((await fetch(`${base}/api/contributions`)).status, 404);
    assert.equal((await fetch(`${base}/api/partners`)).status, 200);
    const partnerRes = await fetch(`${base}/api/partners`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Test Partner', kind: 'community', pledge: 'Shade stops' }) });
    assert.equal(partnerRes.status, 201);
    assert.equal((await partnerRes.json()).ok, true);
    assert.equal((await fetch(`${base}/api/partners`, { method: 'POST', body: '{}' })).status, 400);
    const sheet = await fetch(`${base}/sheet?bbox=13.0,80.0,13.1,80.1`);
    assert.equal(sheet.status, 200);
    assert.match(await sheet.text(), /@page\{size:A4 portrait/);
    assert.equal((await fetch(`${base}/sheet?bbox=bad`)).status, 400);
    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /Shade comparison unavailable/);
    const map = await fetch(`${base}/map`);
    assert.equal(map.status, 200);
    assert.match(await map.text(), /maplibre-gl@5\.6\.1/);
    const sw = await (await fetch(`${base}/sw.js`)).text();
    assert.ok(sw.includes("if(url.pathname.startsWith('/api/'))return;"));
    assert.ok(sw.includes('shade-commons-shell-v8'));
    assert.ok(sw.includes('/shade-engine.js'));
    const traversal = await fetch(`${base}/%2e%2e/server.js`);
    assert.ok(traversal.status === 403 || traversal.status === 404);
    assert.ok(!(await traversal.text()).includes('createServer'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('dev ShadeMap key endpoint is localhost-only, uncached and disabled in production', async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, SHADEMAP_API_KEY: process.env.SHADEMAP_API_KEY };
  const getDev = (port, host, path) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path, headers: { host } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
  process.env.NODE_ENV = 'development';
  process.env.SHADEMAP_API_KEY = 'local-dev-test-token-not-a-real-key';
  const { handler } = makeHandler({ respond: () => ({ ok: true }) });
  const server = createServer({ handleApi: handler });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const local = await getDev(port, `localhost:${port}`, '/dev/shademap-key.js');
    assert.equal(local.status, 200);
    assert.equal(local.headers['cache-control'], 'no-store');
    assert.equal(local.body, 'window.__SHADEMAP_DEV_KEY="local-dev-test-token-not-a-real-key";');
    const foreignHost = await getDev(port, 'shade-commons.example', '/dev/shademap-key.js');
    assert.equal(foreignHost.status, 404);
    assert.ok(!foreignHost.body.includes('local-dev-test-token'));
    const spike = await getDev(port, `localhost:${port}`, '/dev/spike/shademap.html');
    assert.equal(spike.status, 200);
    const traversal = await getDev(port, `localhost:${port}`, '/dev/spike/../server.js');
    assert.ok(traversal.status === 403 || traversal.status === 404);
    process.env.NODE_ENV = 'production';
    const prod = await getDev(port, `localhost:${port}`, '/dev/shademap-key.js');
    assert.equal(prod.status, 404);
    assert.ok(!prod.body.includes('local-dev-test-token'));
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (saved.NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.NODE_ENV;
    if (saved.SHADEMAP_API_KEY === undefined) delete process.env.SHADEMAP_API_KEY; else process.env.SHADEMAP_API_KEY = saved.SHADEMAP_API_KEY;
  }
});

test('Worker routes static assets and shares the same API handler contract', async () => {
  const { handler } = makeHandler({ respond: () => ({ ok: true }) });
  const worker = createWorker({ makeHandler: () => handler });
  const env = {
    ASSETS: {
      fetch: async request => new Response(`asset:${new URL(request.url).pathname}`, { status: 200 })
    }
  };
  const health = await worker.fetch(new Request('http://localhost/api/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).shadeComparison.available, false);
  const root = await worker.fetch(new Request('http://localhost/'), env);
  assert.equal(await root.text(), 'asset:/index.html');
  const map = await worker.fetch(new Request('http://localhost/map'), env);
  assert.equal(await map.text(), 'asset:/map.html');
  const removed = await worker.fetch(new Request('http://localhost/api/tree-report', { method: 'POST', body: '{}' }), env);
  assert.equal(removed.status, 404);
  // Worker without a D1 binding must fail report access cleanly.
  const reports = await worker.fetch(new Request('http://localhost/api/reports'), env);
  assert.equal(reports.status, 503);
  assert.ok((await reports.json()).error.includes('durable storage is not configured'));
});
