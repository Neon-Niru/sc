// Shared API contracts for the local Node server and the Cloudflare Worker.
// Pure data/validation/normalization only: no runtime-specific globals.

export const APP_NAME = 'Shade Commons India/3.6 (+stage36-restored)';
export const MODES = ['pedestrian', 'bicycle'];
export const MODE_LABELS = { pedestrian: 'Walking', bicycle: 'Cycling' };
export const ROUTE_NOTES = {
  pedestrian: 'Walking route follows mapped walkable roads where available.',
  bicycle: 'Cycling route follows mapped cycle-accessible roads where available.'
};

export const OVERPASS_ENDPOINTS = [
  'https://ovp.dresel.systems/api-as/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
export const VALHALLA_ENDPOINTS = [
  'https://valhalla1.openstreetmap.de/route',
  'https://valhalla.openstreetmap.de/route'
];

export const CACHE_TTL = 300000;
export const WEATHER_CACHE_TTL = 600000;
export const ROUTE_CACHE_TTL = 180000;
export const MAX_BBOX_AREA = 0.35;
export const MAX_BODY_BYTES = 25000;
export const MAX_ALTERNATES = 2;
export const WEATHER_FORECAST_DAYS = 7;
export const WEATHER_TIMEZONE = 'auto';
export const SHADOW_QUERY_VERSION = 'v2';

// No shade-exposure scores, lower-sun route rankings, departure-time shade
// comparisons or tree-inclusive shade claims are active at this stage.
export const SHADE_COMPARISON = {
  available: false,
  reason: 'Insufficient validated shade data',
  message: 'Shade comparison unavailable — insufficient validated shade data. Routes compare distance and travel time only.'
};

export const FEATURES = [
  'shade-discovery',
  'place-search',
  'point-to-point-routing',
  'multi-stop-explore',
  'live-location-tracking',
  'seven-day-weather-forecast',
  'route-alternates',
  'outdoor-heat-context',
  'comfort-reporting',
  'area-csv-export',
  'validated-share-links'
];

export const COMFORT_CATEGORIES = ['seating', 'shelter', 'park', 'covered_walkway', 'tree'];
export const ACCESS_LEVELS = ['public', 'restricted', 'unknown'];
export const REPORT_STATUSES = ['pending', 'approved', 'rejected', 'verified'];
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors, ODbL 1.0 — https://www.openstreetmap.org/copyright';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function endpoints(env, key, defaults) {
  const override = env?.[key] ? [String(env[key]).trim()] : [];
  return [...new Set([...override, ...defaults].filter(Boolean))];
}

export function validCoord(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

export function parseCoord(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  return validCoord(lat, lon) ? { lat, lon } : null;
}

export function cleanBbox(params) {
  const a = ['south', 'west', 'north', 'east'].map(k => Number(params.get(k)));
  if (a.some(n => !Number.isFinite(n))) return null;
  const [south, west, north, east] = a;
  if (south >= north || west >= east) return null;
  if (!validCoord(south, west) || !validCoord(north, east)) return null;
  if ((north - south) * (east - west) > MAX_BBOX_AREA) return null;
  return [south, west, north, east];
}

export function bboxCacheKey(b) {
  return `shade:${SHADOW_QUERY_VERSION}:${b.map(x => x.toFixed(4)).join(',')}`;
}

export function weatherCacheKey(lat, lon) {
  return `weather:v2:${WEATHER_FORECAST_DAYS}:${WEATHER_TIMEZONE}:${lat.toFixed(3)},${lon.toFixed(3)}`;
}

export function routeCacheKey(r) {
  const pts = [r.from, ...r.via, r.to].map(p => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`);
  return `route:v1:${r.mode}:${r.direct ? 'direct' : 'multipoint'}:${pts.join(';')}`;
}

export function parseRouteRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid route request.');
  }
  const from = parseCoord(body.from);
  const to = parseCoord(body.to);
  if (!from || !to) throw new HttpError(400, 'Invalid route coordinates.');
  const rawVia = body.via === undefined ? [] : body.via;
  if (!Array.isArray(rawVia) || rawVia.length > 3) {
    throw new HttpError(400, 'Invalid route stops. At most three intermediate stops are supported.');
  }
  const via = rawVia.map(parseCoord);
  if (via.some(p => !p)) throw new HttpError(400, 'Invalid route coordinates.');
  const mode = body.mode === undefined ? 'pedestrian' : String(body.mode);
  if (!MODES.includes(mode)) {
    throw new HttpError(400, 'Unsupported travel mode. Choose walking or cycling.');
  }
  return { from, to, via, mode, direct: via.length === 0 };
}

export function valhallaRoutePayload(r) {
  const locations = [r.from, ...r.via, r.to].map(p => ({ lat: p.lat, lon: p.lon, type: 'break' }));
  const payload = {
    locations,
    costing: r.mode,
    costing_options: r.mode === 'bicycle'
      ? { bicycle: { cycling_speed: 15 } }
      : { pedestrian: { walking_speed: 4.8 } },
    units: 'kilometers',
    language: 'en-US',
    directions_type: 'instructions'
  };
  // Valhalla alternates are best-effort and unsupported on multipoint routes.
  if (r.direct) payload.alternates = MAX_ALTERNATES;
  return payload;
}

function normalizeTrip(trip, mode) {
  if (!trip || typeof trip !== 'object') return null;
  const legs = Array.isArray(trip.legs) ? trip.legs : [];
  const shapes = legs.map(leg => leg?.shape).filter(s => typeof s === 'string' && s.length > 0);
  const shape = shapes[0];
  const distanceKm = Number(trip.summary?.length);
  const durationSec = Number(trip.summary?.time);
  if (!shape || !Number.isFinite(distanceKm) || !Number.isFinite(durationSec)) return null;
  const steps = legs.flatMap(leg => {
    const fromManeuvers = Array.isArray(leg?.maneuvers)
      ? leg.maneuvers.map(m => typeof m?.instruction === 'string' ? m.instruction.trim() : '').filter(Boolean)
      : [];
    return fromManeuvers.length ? fromManeuvers : (Array.isArray(leg?.instructions)
      ? leg.instructions.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim())
      : []);
  });
  return {
    mode,
    distanceKm,
    durationSec,
    shape,
    shapes,
    steps,
    stepsAvailable: steps.length > 0,
    routeNote: ROUTE_NOTES[mode]
  };
}

function extractTrips(data) {
  if (!data || typeof data !== 'object') return [];
  const unwrap = x => (x && typeof x === 'object' && x.trip && typeof x.trip === 'object') ? x.trip : x;
  const primary = unwrap(data);
  const alts = data.alternates ?? data.trip?.alternates;
  const list = [primary];
  if (Array.isArray(alts)) list.push(...alts.map(unwrap));
  else if (Array.isArray(data) && data.length > 1) return [primary, ...data.slice(1).map(unwrap)];
  return list;
}

// Backward-compatible top-level route fields plus routes[]; alternates are
// included only when the provider actually returned valid distinct trips.
export function normalizeRouteResponse(data, { mode, endpoint }) {
  const trips = extractTrips(data).slice(0, MAX_ALTERNATES + 1);
  const normalized = trips.map(t => normalizeTrip(t, mode)).filter(Boolean);
  if (!normalized.length) return null;
  const routes = [];
  for (const candidate of normalized) {
    const duplicate = routes.some(r =>
      r.shape === candidate.shape &&
      r.distanceKm === candidate.distanceKm &&
      r.durationSec === candidate.durationSec
    );
    if (!duplicate) routes.push(candidate);
    if (routes.length > MAX_ALTERNATES + 1) break;
  }
  return {
    ok: true,
    ...routes[0],
    routes,
    alternatesAvailable: routes.length > 1,
    shadeComparison: SHADE_COMPARISON,
    endpoint
  };
}

export function openMeteoUrl(lat, lon) {
  const w = new URL('https://api.open-meteo.com/v1/forecast');
  const params = {
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m',
    hourly: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation_probability,uv_index,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,weather_code,sunrise,sunset',
    forecast_days: String(WEATHER_FORECAST_DAYS),
    timezone: WEATHER_TIMEZONE
  };
  Object.entries(params).forEach(([k, v]) => w.searchParams.set(k, v));
  return w.toString();
}

export function currentHourIndex(hourlyTimes, currentTime) {
  if (!Array.isArray(hourlyTimes) || !hourlyTimes.length || typeof currentTime !== 'string') return 0;
  const hour = currentTime.slice(0, 13);
  const exact = hourlyTimes.findIndex(t => typeof t === 'string' && t.slice(0, 13) === hour);
  if (exact >= 0) return exact;
  const next = hourlyTimes.findIndex(t => typeof t === 'string' && t >= currentTime);
  return next >= 0 ? next : 0;
}

export function normalizeWeather(data, { lat, lon }) {
  if (!data || typeof data !== 'object') return null;
  const cur = data.current || {};
  const h = data.hourly || {};
  const d = data.daily || {};
  const hourlyTimes = Array.isArray(h.time) ? h.time : [];
  const idx = currentHourIndex(hourlyTimes, cur.time);
  const hourly = hourlyTimes.map((time, i) => ({
    time,
    temperatureC: h.temperature_2m?.[i] ?? null,
    feelsLikeC: h.apparent_temperature?.[i] ?? null,
    humidity: h.relative_humidity_2m?.[i] ?? null,
    precipitationProbability: h.precipitation_probability?.[i] ?? null,
    uvIndex: h.uv_index?.[i] ?? null,
    weatherCode: h.weather_code?.[i] ?? null,
    windKmh: h.wind_speed_10m?.[i] ?? null
  }));
  const daily = (Array.isArray(d.time) ? d.time : []).slice(0, WEATHER_FORECAST_DAYS).map((date, i) => ({
    date,
    temperatureMaxC: d.temperature_2m_max?.[i] ?? null,
    temperatureMinC: d.temperature_2m_min?.[i] ?? null,
    precipitationProbabilityMax: d.precipitation_probability_max?.[i] ?? null,
    uvIndexMax: d.uv_index_max?.[i] ?? null,
    weatherCode: d.weather_code?.[i] ?? null,
    sunrise: d.sunrise?.[i] ?? null,
    sunset: d.sunset?.[i] ?? null
  }));
  return {
    ok: true,
    place: { lat, lon },
    timezone: data.timezone || WEATHER_TIMEZONE,
    utcOffsetSeconds: data.utc_offset_seconds ?? null,
    current: {
      time: cur.time ?? null,
      temperatureC: cur.temperature_2m ?? null,
      feelsLikeC: cur.apparent_temperature ?? null,
      humidity: cur.relative_humidity_2m ?? null,
      windKmh: cur.wind_speed_10m ?? null,
      precipitationMm: cur.precipitation ?? null,
      weatherCode: cur.weather_code ?? null,
      isDay: cur.is_day ?? null,
      uvIndex: h.uv_index?.[idx] ?? null
    },
    hourly,
    daily,
    forecastDays: daily.length,
    source: 'Open-Meteo',
    heatContext: outdoorHeatContext({
      feelsLikeC: cur.apparent_temperature ?? null,
      uvIndex: h.uv_index?.[idx] ?? null,
      humidity: cur.relative_humidity_2m ?? null
    }),
    note: 'Weather conditions are regional estimates in the local forecast timezone and may differ from shade-level conditions.'
  };
}

export function outdoorHeatContext({ feelsLikeC, uvIndex, humidity } = {}) {
  const feels = Number(feelsLikeC);
  const uv = Number(uvIndex);
  const hum = Number(humidity);
  const factors = [];
  let score = 0;
  if (feelsLikeC !== null && Number.isFinite(feels)) {
    if (feels >= 40) { score += 3; factors.push('Very high apparent temperature'); }
    else if (feels >= 35) { score += 2; factors.push('High apparent temperature'); }
    else if (feels >= 30) { score += 1; factors.push('Warm apparent temperature'); }
  }
  if (uvIndex !== null && Number.isFinite(uv)) {
    if (uv >= 11) { score += 3; factors.push('Extreme UV index'); }
    else if (uv >= 8) { score += 2; factors.push('Very high UV index'); }
    else if (uv >= 6) { score += 1; factors.push('High UV index'); }
  }
  if (humidity !== null && Number.isFinite(hum) && hum >= 70) { score += 1; factors.push('High humidity'); }
  const level = score >= 5 ? 'extreme' : score >= 3 ? 'high' : score >= 1 ? 'moderate' : 'low';
  const labels = { extreme: 'Extreme heat context', high: 'High heat context', moderate: 'Moderate heat context', low: 'Low heat context' };
  const advice = level === 'extreme'
    ? 'Limit direct sun exposure. Prefer covered streets and rest stops, and take breaks near mapped shade candidates.'
    : level === 'high'
      ? 'Use covered streets and mapped rest stops where possible. Check shade candidates along your route.'
      : level === 'moderate'
        ? 'Take breaks near mapped shade and covered places on longer trips.'
        : 'Conditions are mild. Still check mapped shade and covered places as you travel.';
  return {
    level,
    label: labels[level],
    score,
    factors,
    advice,
    note: 'Outdoor heat context uses regional forecast values (apparent temperature, UV index, humidity). It is not an on-site measurement and does not assume drinking water is available.'
  };
}

export function overpassQuery(b) {
  const box = b.join(',');
  return `[out:json][timeout:25];(nwr["natural"="tree"](${box});nwr["natural"="wood"](${box});nwr["leisure"~"^(park|garden)$"](${box});nwr["landuse"~"^(forest|grass|recreation_ground)$"](${box});nwr["amenity"="shelter"](${box});nwr["amenity"~"^(bench|rest_area)$"](${box});nwr["highway"="bus_stop"]["shelter"="yes"](${box});nwr["public_transport"="platform"]["shelter"="yes"](${box});nwr["covered"="yes"]["highway"~"^(footway|path|pedestrian)$"](${box});way["amenity"~"^(school|college|university)$"](${box});way["landuse"="education"](${box});relation["amenity"~"^(school|college|university)$"](${box});relation["landuse"="education"](${box}););out center tags geom;`;
}

export function pointInPolygon(lat, lon, ring) {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = Number(ring[i]?.lon), yi = Number(ring[i]?.lat);
    const xj = Number(ring[j]?.lon), yj = Number(ring[j]?.lat);
    if (!Number.isFinite(xi + yi + xj + yj)) continue;
    const hit = ((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi + Number.EPSILON) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

export function shadeCategory(t) {
  if (t.natural === 'tree') return 'tree';
  if (t.natural === 'wood' || ['forest', 'grass', 'recreation_ground'].includes(t.landuse)) return 'green_area';
  if (t.leisure === 'park') return 'park';
  if (t.leisure === 'garden') return 'garden';
  if (t.amenity === 'bench' || t.amenity === 'rest_area') return 'bench';
  if (t.amenity === 'shelter') return 'shelter';
  if (t.highway === 'bus_stop' || t.public_transport === 'platform') return 'bus_shelter';
  return 'covered_walkway';
}

export function accessClassification(t = {}) {
  const access = String(t.access || '').toLowerCase();
  const foot = String(t.foot || '').toLowerCase();
  if (['private', 'no', 'customers', 'members', 'permit', 'restricted'].includes(access) ||
      ['private', 'no', 'customers', 'permit', 'restricted'].includes(foot)) return 'restricted';
  if (['yes', 'public', 'permissive', 'designated'].includes(access) ||
      ['yes', 'permissive', 'designated'].includes(foot) ||
      t.leisure === 'park' || t.leisure === 'garden' ||
      ['bench', 'rest_area', 'shelter'].includes(t.amenity) || t.shelter === 'yes') return 'public';
  return 'unknown';
}

export function itemRole(category, t = {}) {
  if (accessClassification(t) === 'restricted') return 'shade_candidate';
  // Covered walkways are shade sources, never rest destinations.
  return ['bench', 'shelter', 'bus_shelter', 'park', 'garden'].includes(category) ? 'rest_point' : 'shade_candidate';
}

export function comfortCategory(category) {
  if (category === 'bench' || category === 'rest_area') return 'seating';
  if (category === 'shelter' || category === 'bus_shelter') return 'shelter';
  if (category === 'park' || category === 'garden' || category === 'green_area') return 'park';
  if (category === 'covered_walkway') return 'covered_walkway';
  if (category === 'tree') return 'tree';
  return null;
}

function elementCenter(el) {
  if (el?.lat != null && el?.lon != null) return { lat: Number(el.lat), lon: Number(el.lon) };
  if (el?.center?.lat != null && el?.center?.lon != null) return { lat: Number(el.center.lat), lon: Number(el.center.lon) };
  const b = el?.bounds;
  if (b && [b.minlat, b.minlon, b.maxlat, b.maxlon].every(Number.isFinite)) {
    return { lat: (b.minlat + b.maxlat) / 2, lon: (b.minlon + b.maxlon) / 2 };
  }
  const points = [];
  if (Array.isArray(el?.geometry)) points.push(...el.geometry);
  if (Array.isArray(el?.members)) {
    for (const member of el.members) if (Array.isArray(member?.geometry)) points.push(...member.geometry);
  }
  const valid = points.filter(p => Number.isFinite(Number(p?.lat)) && Number.isFinite(Number(p?.lon)));
  if (!valid.length) return null;
  return {
    lat: valid.reduce((sum, p) => sum + Number(p.lat), 0) / valid.length,
    lon: valid.reduce((sum, p) => sum + Number(p.lon), 0) / valid.length
  };
}

export function normalizeShadeResponse(data, { bbox, endpoint }) {
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  const isSchoolTag = t => /^(school|college|university)$/.test(t?.amenity || '') || t?.landuse === 'education';
  const schoolAreas = elements.flatMap(el => {
    if (!isSchoolTag(el?.tags)) return [];
    if (el.type === 'way' && el.geometry?.length >= 4) return [el.geometry];
    if (el.type === 'relation') return (el.members || [])
      .filter(m => (m.role === 'outer' || !m.role) && m.geometry?.length >= 4)
      .map(m => m.geometry);
    return [];
  });
  const seen = new Set();
  const items = elements.map(el => {
    const t = el?.tags || {};
    if (isSchoolTag(t) || t.building === 'school') return null;
    // Ways and relations returned with `out ... geom` carry bounds/geometry instead of center.
    const center = elementCenter(el);
    if (!center || !validCoord(Number(center.lat), Number(center.lon))) return null;
    const lat = center.lat;
    const lon = center.lon;
    if (['private', 'no'].includes(String(t.access || '').toLowerCase()) ||
        ['private', 'no'].includes(String(t.foot || '').toLowerCase())) return null;
    if (schoolAreas.some(ring => pointInPolygon(Number(lat), Number(lon), ring))) return null;
    const id = `${el.type}/${el.id}`;
    if (seen.has(id)) return null;
    seen.add(id);
    const category = shadeCategory(t);
    return {
      id, lat: Number(lat), lon: Number(lon),
      category,
      comfortCategory: comfortCategory(category),
      role: itemRole(category, t),
      access: accessClassification(t),
      name: t.name || t['name:en'] || null,
      source: 'OpenStreetMap / Overpass',
      // Source, confirmed and field-verified dates stay separate. No water data is assumed.
      dates: {
        source: data?.osm3s?.timestamp_osm_base || null,
        confirmed: null,
        fieldVerified: null
      },
      status: 'mapped_candidate',
      tags: t
    };
  }).filter(Boolean);
  return {
    ok: true,
    items,
    shadeComparison: SHADE_COMPARISON,
    meta: {
      count: items.length,
      endpoint,
      osmBase: data?.osm3s?.timestamp_osm_base || null,
      bbox,
      queryVersion: SHADOW_QUERY_VERSION,
      accessFilter: 'Explicit private/no access tags and mapped education-campus polygons excluded where available; access classification is OSM-tag based'
    }
  };
}

export const REGION_TYPES = new Set([
  'city', 'town', 'village', 'suburb', 'neighbourhood', 'neighborhood', 'quarter',
  'hamlet', 'municipality', 'district', 'county', 'state', 'region', 'locality',
  'borough', 'city_district', 'isolated_dwelling'
]);

export function searchQueryUrl(q, kind, near) {
  const p = new URL('https://photon.komoot.io/api/');
  p.searchParams.set('q', q + ' India');
  p.searchParams.set('limit', kind === 'region' ? '30' : '12');
  p.searchParams.set('lang', 'en');
  if (near) {
    p.searchParams.set('lat', String(near.lat));
    p.searchParams.set('lon', String(near.lon));
  }
  return p.toString();
}

export function nominatimSearchUrl(q, kind) {
  const n = new URL('https://nominatim.openstreetmap.org/search');
  n.searchParams.set('q', q + ', India');
  n.searchParams.set('format', 'jsonv2');
  n.searchParams.set('addressdetails', '1');
  n.searchParams.set('limit', '15');
  return n.toString();
}

export function rankSearchItems(items, q, near) {
  return items.map(x => ({
    ...x,
    _exact: String(x.name || '').toLowerCase() === q.toLowerCase() ? 0 : 1,
    _distance: near ? Math.hypot((+x.lat - near.lat) * 111, (+x.lon - near.lon) * Math.cos(near.lat * Math.PI / 180) * 111) : 99999
  })).sort((a, b) => a._exact - b._exact || a._distance - b._distance)
    .map(({ _exact, _distance, ...x }) => x);
}

export function normalizePhotonFeatures(features, q, kind) {
  let list = Array.isArray(features) ? features : [];
  if (kind === 'region') {
    list = list.filter(f => f.properties?.osm_key === 'place' && REGION_TYPES.has(String(f.properties?.osm_value || '').toLowerCase()));
  } else if (kind === 'poi') {
    list = list.filter(f => {
      const k = f.properties?.osm_key;
      const v = String(f.properties?.osm_value || '').toLowerCase();
      return !(k === 'natural' && v === 'tree') &&
        !(k === 'landuse' && v === 'cemetery') &&
        !(k === 'amenity' && ['grave_yard', 'crematorium'].includes(v)) &&
        !(k === 'place' && REGION_TYPES.has(v));
    });
  }
  return list
    .filter(f => Array.isArray(f.geometry?.coordinates) && Number.isFinite(Number(f.geometry.coordinates[1])) && Number.isFinite(Number(f.geometry.coordinates[0])))
    .map(f => ({
      lat: Number(f.geometry.coordinates[1]),
      lon: Number(f.geometry.coordinates[0]),
      name: f.properties?.name || q,
      label: [f.properties?.name, f.properties?.city, f.properties?.district, f.properties?.state, f.properties?.country].filter(Boolean).join(', '),
      type: f.properties?.osm_value || f.properties?.type || 'place'
    }));
}

export function normalizeNominatimItems(items, q, kind) {
  const list = (Array.isArray(items) ? items : []).filter(x => Number.isFinite(Number(x.lat)) && Number.isFinite(Number(x.lon)));
  const filtered = kind === 'region'
    ? list.filter(x => x.class === 'place' && REGION_TYPES.has(String(x.type || '').toLowerCase()))
    : list;
  return filtered.map(x => ({
    lat: Number(x.lat),
    lon: Number(x.lon),
    name: x.name || q,
    label: x.display_name,
    type: x.type || 'place'
  }));
}

// ---- Area tools (CSV export and validated share URLs) ----

export function csvCell(value) {
  let text = value === undefined || value === null ? '' : String(value);
  // Formula-injection guard: spreadsheet apps must not execute cell text.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function buildAreaCsv(items = [], { generatedAt = new Date().toISOString() } = {}) {
  const header = ['id', 'name', 'comfort_category', 'category', 'role', 'access', 'lat', 'lon', 'source_date', 'confirmed_date', 'field_verified_date'];
  const rows = (Array.isArray(items) ? items : []).map(x => [
    x.id, x.name || '', x.comfortCategory || comfortCategory(x.category) || '', x.category || '',
    x.role || '', x.access || '', x.lat, x.lon,
    x.dates?.source || '', x.dates?.confirmed || '', x.dates?.fieldVerified || ''
  ].map(csvCell).join(','));
  const meta = ['Generated', generatedAt, 'Mapped candidates are not field-verified measurements. No water data is included.', '', '', '', '', '', '', '', ''].map(csvCell).join(',');
  const attribution = ['Attribution', OSM_ATTRIBUTION, '', '', '', '', '', '', '', '', ''].map(csvCell).join(',');
  return [header.join(','), ...rows, meta, attribution, ''].join('\r\n');
}

export function parseShareParams(input) {
  const p = input instanceof URLSearchParams ? input : new URLSearchParams(String(input || ''));
  if (!p.has('lat') || !p.has('lon')) return null;
  const lat = Number(p.get('lat'));
  const lon = Number(p.get('lon'));
  const zoom = Number(p.get('z'));
  if (!validCoord(lat, lon)) return null;
  const z = Number.isFinite(zoom) ? Math.min(20, Math.max(2, zoom)) : 12;
  return { lat, lon, zoom: z };
}

export function buildShareUrl(base, { lat, lon, zoom = 12 } = {}) {
  const u = new URL(base);
  u.search = '';
  u.hash = '';
  if (validCoord(Number(lat), Number(lon))) {
    u.searchParams.set('lat', Number(lat).toFixed(4));
    u.searchParams.set('lon', Number(lon).toFixed(4));
    u.searchParams.set('z', (Number.isFinite(Number(zoom)) ? Number(zoom) : 12).toFixed(2));
  }
  return u.toString();
}

// ---- Report and verification validation ----

const cleanText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const cleanIsoDate = value => {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
};

export function parseReportInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid report request.');
  const category = String(body.category || '');
  if (!COMFORT_CATEGORIES.includes(category)) throw new HttpError(400, 'Choose a comfort category: seating, shelter, park, covered walkway or tree.');
  const access = String(body.access || 'unknown');
  if (!ACCESS_LEVELS.includes(access)) throw new HttpError(400, 'Access must be public, restricted or unknown.');
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (!validCoord(lat, lon)) throw new HttpError(400, 'Valid coordinates are required.');
  return {
    category,
    access,
    lat,
    lon,
    name: cleanText(body.name, 120),
    notes: cleanText(body.notes, 600),
    source: cleanText(body.source, 60),
    confirmedDate: cleanIsoDate(body.confirmedDate),
    fieldVerifiedDate: cleanIsoDate(body.fieldVerifiedDate)
  };
}

export function parseVerificationInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid verification request.');
  const category = String(body.category || '');
  if (!COMFORT_CATEGORIES.includes(category)) throw new HttpError(400, 'Choose a comfort category: seating, shelter, park, covered walkway or tree.');
  const access = String(body.access || 'unknown');
  if (!ACCESS_LEVELS.includes(access)) throw new HttpError(400, 'Access must be public, restricted or unknown.');
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (!validCoord(lat, lon)) throw new HttpError(400, 'Valid coordinates are required.');
  return {
    reportId: cleanText(body.reportId, 80) || null,
    category,
    access,
    lat,
    lon,
    notes: cleanText(body.notes, 600),
    verifiedDate: cleanIsoDate(body.verifiedDate)
  };
}

export function parseModeratorPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid moderation request.');
  const out = {};
  if (body.status !== undefined) {
    if (!REPORT_STATUSES.includes(body.status)) throw new HttpError(400, 'Invalid report status.');
    out.status = body.status;
  }
  if (body.access !== undefined) {
    if (!ACCESS_LEVELS.includes(body.access)) throw new HttpError(400, 'Access must be public, restricted or unknown.');
    out.access = body.access;
  }
  if (!Object.keys(out).length) throw new HttpError(400, 'No supported moderation fields were provided.');
  return out;
}
