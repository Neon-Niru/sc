import {
  APP_NAME, FEATURES, HttpError, ROUTE_CACHE_TTL,
  SHADE_COMPARISON, SHADOW_QUERY_VERSION, CACHE_TTL, WEATHER_CACHE_TTL,
  endpoints, cleanBbox, bboxCacheKey, weatherCacheKey, routeCacheKey,
  parseRouteRequest, valhallaRoutePayload, normalizeRouteResponse,
  openMeteoUrl, normalizeWeather, overpassQuery, normalizeShadeResponse,
  searchQueryUrl, nominatimSearchUrl, rankSearchItems,
  normalizePhotonFeatures, normalizeNominatimItems, validCoord, MODE_LABELS,
  parseReportInput, parseVerificationInput, parseModeratorPatch
} from './contracts.js';

const UNAVAILABLE_STORAGE = {
  available: false,
  reason: 'Reporting is disabled: durable storage is not configured on this server.'
};

function headerValue(req, name) {
  const h = req?.headers;
  if (!h) return '';
  if (typeof h.get === 'function') return h.get(name) || '';
  const value = h[name.toLowerCase()] ?? h[name];
  return Array.isArray(value) ? value[0] || '' : (value || '');
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'access-control-allow-origin': '*'
};

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'Content-Type'
};

const ok = (value, status = 200) => ({ status, json: value, headers: JSON_HEADERS });
const err = (status, error) => ok({ ok: false, error }, status);

export function createApiHandler({
  getText,
  readBody,
  env = {},
  cache = new Map(),
  recent = new Map(),
  now = () => Date.now(),
  clientKey = () => 'local',
  storage = UNAVAILABLE_STORAGE,
  log = () => {}
}) {
  const overpassEndpoints = endpoints(env, 'OVERPASS_URL', [
    'https://ovp.dresel.systems/api-as/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ]);
  const valhallaEndpoints = endpoints(env, 'VALHALLA_URL', [
    'https://valhalla1.openstreetmap.de/route',
    'https://valhalla.openstreetmap.de/route'
  ]);

  function cachedGet(key) {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return { ...hit.value, cached: true };
    return null;
  }

  function cachedSet(key, ttl, value) {
    if (cache.size > 200) {
      for (const [k, v] of cache) if (v.expires <= now()) cache.delete(k);
    }
    cache.set(key, { expires: now() + ttl, value });
  }

  function rate(key, ms) {
    if (recent.size > 500) {
      for (const [k, v] of recent) if (now() - v > 60000) recent.delete(k);
    }
    const current = now();
    const last = recent.get(key) || 0;
    if (current - last < ms) return false;
    recent.set(key, current);
    return true;
  }

  async function getJson(url, opts, timeout) {
    return JSON.parse(await getText(url, opts, timeout));
  }

  async function tryProviders(list, attempt) {
    let last;
    for (const endpoint of list) {
      try {
        return { ...(await attempt(endpoint)), endpoint };
      } catch (e) {
        last = e;
      }
    }
    throw last || new Error('No upstream provider available');
  }

  function methodNotAllowed(req, allowed) {
    if (allowed.includes(req.method)) return null;
    return ok({ ok: false, error: 'Method not allowed.' }, 405);
  }

  return async function handleApi(req, u) {
    const p = u.pathname;
    const m = req.method || 'GET';
    const client = clientKey(req);

    if (m === 'OPTIONS') return { status: 204, headers: CORS_HEADERS, json: null };

    if (p === '/api/health') {
      const bad = methodNotAllowed(req, ['GET']);
      if (bad) return bad;
      return ok({
        ok: true,
        project: 'Shade Commons India',
        features: FEATURES,
        shadeComparison: SHADE_COMPARISON,
        overpassCount: overpassEndpoints.length,
        valhallaCount: valhallaEndpoints.length,
        cacheVersion: SHADOW_QUERY_VERSION,
        time: new Date().toISOString()
      });
    }

    if (p === '/api/weather') {
      const bad = methodNotAllowed(req, ['GET']);
      if (bad) return bad;
      const lat = Number(u.searchParams.get('lat'));
      const lon = Number(u.searchParams.get('lon'));
      if (!validCoord(lat, lon)) return err(400, 'Valid coordinates are required.');
      const key = weatherCacheKey(lat, lon);
      const hit = cachedGet(key);
      if (hit) return ok(hit);
      if (!rate(`weather:${client}`, 400)) return err(429, 'Weather service is rate-limited. Please wait a moment.');
      try {
        const d = await getJson(openMeteoUrl(lat, lon), { headers: { 'User-Agent': APP_NAME } }, 10000);
        const value = normalizeWeather(d, { lat, lon });
        if (!value) return err(503, 'Weather service is temporarily unavailable.');
        cachedSet(key, WEATHER_CACHE_TTL, value);
        return ok(value);
      } catch {
        log('weather provider unavailable');
        return err(503, 'Weather service is temporarily unavailable.');
      }
    }

    if (p === '/api/route') {
      const bad = methodNotAllowed(req, ['POST']);
      if (bad) return bad;
      let parsed;
      try {
        parsed = parseRouteRequest(JSON.parse((await readBody(req)).trim() || '{}'));
      } catch (e) {
        return err(e instanceof HttpError ? e.status : 400, e instanceof HttpError ? e.message : 'Invalid route request.');
      }
      const key = routeCacheKey(parsed);
      const hit = cachedGet(key);
      if (hit) return ok(hit);
      if (!rate(`route:${client}`, 700)) return err(429, 'Route service is rate-limited. Please wait a moment.');
      const payload = valhallaRoutePayload(parsed);
      try {
        const { value, endpoint } = await tryProviders(valhallaEndpoints, async ep => {
          const d = await getJson(ep, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': APP_NAME },
            body: JSON.stringify(payload)
          }, 18000);
          const normalized = normalizeRouteResponse(d, { mode: parsed.mode, endpoint: ep });
          if (!normalized) throw new Error('Incomplete route response');
          return { value: normalized };
        });
        cachedSet(key, ROUTE_CACHE_TTL, value);
        return ok(value);
      } catch {
        log('route provider unavailable');
        return err(503, `${MODE_LABELS[parsed.mode]} route service is temporarily unavailable. Your selected places are still saved; retry later.`);
      }
    }

    if (p === '/api/shade') {
      const bad = methodNotAllowed(req, ['GET']);
      if (bad) return bad;
      const b = cleanBbox(u.searchParams);
      if (!b) return err(400, 'Invalid or oversized map area. Zoom in slightly and retry.');
      const key = bboxCacheKey(b);
      const hit = cachedGet(key);
      if (hit) return ok(hit);
      if (!rate(`shade:${client}:${key}`, 900)) return err(429, 'This area was just scanned. Wait a moment before trying again.');
      const query = overpassQuery(b);
      try {
        const { value } = await tryProviders(overpassEndpoints, async ep => {
          const d = await getJson(ep, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': APP_NAME },
            body: 'data=' + encodeURIComponent(query)
          }, 26000);
          if (!d || typeof d !== 'object' || !Array.isArray(d.elements)) throw new Error('Invalid Overpass response');
          return { value: normalizeShadeResponse(d, { bbox: b, endpoint: ep }) };
        });
        cachedSet(key, CACHE_TTL, value);
        return ok(value);
      } catch {
        log('shade provider unavailable');
        return err(503, 'Shade discovery service is temporarily unavailable. No conclusion about shade availability was made.');
      }
    }

    if (p === '/api/search') {
      const bad = methodNotAllowed(req, ['GET']);
      if (bad) return bad;
      const q = (u.searchParams.get('q') || '').trim();
      const rawKind = u.searchParams.get('kind') || 'location';
      const kind = ['location', 'region', 'poi'].includes(rawKind) ? rawKind : 'location';
      if (q.length < 2) return ok({ ok: true, items: [], kind });
      if (!rate(`search:${client}`, 350)) return err(429, 'Search is catching up. Please wait a moment.');
      const nearLat = Number(u.searchParams.get('lat'));
      const nearLon = Number(u.searchParams.get('lon'));
      const near = validCoord(nearLat, nearLon) ? { lat: nearLat, lon: nearLon } : null;
      const headers = { 'User-Agent': APP_NAME };
      try {
        const d = await getJson(searchQueryUrl(q, kind, near), { headers }, 10000);
        let items = normalizePhotonFeatures(d?.features, q, kind);
        if (!items.length && kind === 'region') {
          const nd = await getJson(nominatimSearchUrl(q, kind), { headers: { ...headers, Accept: 'application/json' } }, 10000);
          items = normalizeNominatimItems(nd, q, kind);
        }
        return ok({ ok: true, items: rankSearchItems(items, q, near).slice(0, 10), kind });
      } catch {
        try {
          const nd = await getJson(nominatimSearchUrl(q, kind), { headers: { ...headers, Accept: 'application/json' } }, 10000);
          const items = normalizeNominatimItems(nd, q, kind);
          return ok({ ok: true, items: rankSearchItems(items, q, near).slice(0, 10), kind });
        } catch {
          log('search provider unavailable');
          return err(503, 'Place search is temporarily unavailable. Try again in a few seconds.');
        }
      }
    }

    if (p === '/api/reports' || p.startsWith('/api/reports/') || p === '/api/verifications') {
      const unavailable = () => err(503, storage?.reason || 'Reporting is disabled: durable storage is not configured.');
      const moderator = () => {
        const expected = env?.MODERATOR_TOKEN;
        if (!expected) return err(503, 'Moderator actions are not configured.');
        const token = headerValue(req, 'x-moderator-token');
        if (!token || token !== expected) return err(403, 'Moderator token is required.');
        return null;
      };
      const readJson = async () => {
        const raw = (await readBody(req)).trim() || '{}';
        return JSON.parse(raw);
      };

      if (p === '/api/reports') {
        if (m === 'GET') {
          if (!storage?.available) return unavailable();
          const expected = env?.MODERATOR_TOKEN;
          const isMod = Boolean(expected && headerValue(req, 'x-moderator-token') === expected);
          const status = isMod ? (u.searchParams.get('status') || undefined) : 'approved';
          try {
            const reports = await storage.listReports({ status });
            return ok({ ok: true, reports, total: reports.length, durableStorage: true });
          } catch {
            log('report storage read failed');
            return err(503, 'Reporting storage is temporarily unavailable. Try again later.');
          }
        }
        if (m === 'POST') {
          if (!storage?.available) return unavailable();
          let input;
          try {
            input = parseReportInput(await readJson());
          } catch (e) {
            return err(e instanceof HttpError ? e.status : 400, e instanceof HttpError ? e.message : 'Invalid report request.');
          }
          if (!rate(`reports:${client}`, 1500)) return err(429, 'Reports are being sent too quickly. Please wait a moment.');
          try {
            const report = await storage.createReport(input);
            return ok({ ok: true, report }, 201);
          } catch {
            log('report storage write failed');
            return err(503, 'Reporting storage is temporarily unavailable. The report was not saved.');
          }
        }
        return methodNotAllowed(req, ['GET', 'POST']);
      }

      if (p.startsWith('/api/reports/')) {
        if (m !== 'PATCH') return methodNotAllowed(req, ['PATCH']);
        const denied = moderator();
        if (denied) return denied;
        if (!storage?.available) return unavailable();
        let patch;
        try {
          patch = parseModeratorPatch(await readJson());
        } catch (e) {
          return err(e instanceof HttpError ? e.status : 400, e instanceof HttpError ? e.message : 'Invalid moderation request.');
        }
        const id = decodeURIComponent(p.slice('/api/reports/'.length));
        if (!id) return err(400, 'Report id is required.');
        try {
          const report = await storage.updateReport(id, patch);
          if (!report) return err(404, 'Report not found.');
          return ok({ ok: true, report });
        } catch {
          log('report storage update failed');
          return err(503, 'Reporting storage is temporarily unavailable. The update was not saved.');
        }
      }

      if (p === '/api/verifications') {
        if (m === 'GET') {
          if (!storage?.available) return unavailable();
          const reportId = u.searchParams.get('reportId') || undefined;
          try {
            const verifications = await storage.listVerifications({ reportId });
            return ok({ ok: true, verifications, total: verifications.length });
          } catch {
            log('verification storage read failed');
            return err(503, 'Verification storage is temporarily unavailable. Try again later.');
          }
        }
        if (m === 'POST') {
          const denied = moderator();
          if (denied) return denied;
          if (!storage?.available) return unavailable();
          let input;
          try {
            input = parseVerificationInput(await readJson());
          } catch (e) {
            return err(e instanceof HttpError ? e.status : 400, e instanceof HttpError ? e.message : 'Invalid verification request.');
          }
          try {
            const verification = await storage.createVerification(input);
            return ok({ ok: true, verification }, 201);
          } catch {
            log('verification storage write failed');
            return err(503, 'Verification storage is temporarily unavailable. The verification was not saved.');
          }
        }
        return methodNotAllowed(req, ['GET', 'POST']);
      }
    }

    if (p === '/api/reverse') {
      const bad = methodNotAllowed(req, ['GET']);
      if (bad) return bad;
      const lat = Number(u.searchParams.get('lat'));
      const lon = Number(u.searchParams.get('lon'));
      if (!validCoord(lat, lon)) return err(400, 'Invalid coordinates.');
      try {
        const url = new URL('https://nominatim.openstreetmap.org/reverse');
        url.searchParams.set('lat', String(lat));
        url.searchParams.set('lon', String(lon));
        url.searchParams.set('format', 'jsonv2');
        const d = await getJson(url.toString(), { headers: { 'User-Agent': APP_NAME } }, 10000);
        return ok({ ok: true, label: d?.display_name || 'Current location' });
      } catch {
        return ok({ ok: true, label: 'Current location' });
      }
    }

    return err(404, 'Not found.');
  };
}
