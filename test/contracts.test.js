import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HttpError, SHADE_COMPARISON, MAX_ALTERNATES, WEATHER_FORECAST_DAYS,
  parseRouteRequest, valhallaRoutePayload, normalizeRouteResponse,
  cleanBbox, bboxCacheKey, weatherCacheKey, routeCacheKey,
  openMeteoUrl, currentHourIndex, normalizeWeather,
  overpassQuery, normalizeShadeResponse,
  normalizePhotonFeatures, normalizeNominatimItems, rankSearchItems,
  outdoorHeatContext, csvCell, buildAreaCsv, parseShareParams, buildShareUrl,
  parseReportInput, parseVerificationInput, parseModeratorPatch
} from '../lib/contracts.js';

const sampleTrip = (length, time, shape, instruction = 'Turn left') => ({
  summary: { length, time },
  legs: [{ shape, maneuvers: [{ instruction }] }]
});

test('route request validation allows only walking and cycling with up to 3 via points', () => {
  const base = { from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 } };
  assert.deepEqual(parseRouteRequest(base), { ...base, via: [], mode: 'pedestrian', direct: true });
  const cycling = parseRouteRequest({ ...base, mode: 'bicycle', via: [{ lat: 13.09, lon: 80.28 }] });
  assert.equal(cycling.mode, 'bicycle');
  assert.equal(cycling.direct, false);
  for (const mode of ['auto', 'multimodal', 'driving']) {
    assert.throws(() => parseRouteRequest({ ...base, mode }), e => e instanceof HttpError && e.status === 400);
  }
  assert.throws(() => parseRouteRequest({ ...base, from: { lat: 95, lon: 0 } }), e => e.status === 400);
  assert.throws(() => parseRouteRequest({ ...base, via: [1, 2, 3, 4] }), e => e.status === 400);
});

test('bbox and cache keys include all input dimensions', () => {
  const b = cleanBbox(new URLSearchParams({ south: '13.0', west: '80.0', north: '13.1', east: '80.1' }));
  assert.deepEqual(b, [13, 80, 13.1, 80.1]);
  assert.equal(cleanBbox(new URLSearchParams({ south: '13.0', west: '80.0', north: '14.0', east: '81.0' })), null);
  assert.notEqual(bboxCacheKey([13, 80, 13.1, 80.1]), bboxCacheKey([13, 80, 13.11, 80.1]));
  assert.notEqual(weatherCacheKey(13.082, 80.270), weatherCacheKey(13.083, 80.270));
  const a = parseRouteRequest({ from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 } });
  const c = parseRouteRequest({ from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 }, mode: 'bicycle' });
  const d = parseRouteRequest({ from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 }, via: [{ lat: 13.09, lon: 80.28 }] });
  assert.equal(new Set([routeCacheKey(a), routeCacheKey(c), routeCacheKey(d)]).size, 3);
});

test('Valhalla payload requests up to 2 alternates only on direct 2-point routes', () => {
  const direct = parseRouteRequest({ from: { lat: 13.08, lon: 80.27 }, to: { lat: 13.1, lon: 80.3 }, mode: 'bicycle' });
  const payload = valhallaRoutePayload(direct);
  assert.equal(payload.alternates, MAX_ALTERNATES);
  assert.equal(payload.costing, 'bicycle');
  assert.deepEqual(payload.costing_options, { bicycle: { cycling_speed: 15 } });
  assert.equal(payload.locations.length, 2);
  const multi = parseRouteRequest({ ...direct, via: [{ lat: 13.09, lon: 80.28 }] });
  const multiPayload = valhallaRoutePayload(multi);
  assert.equal('alternates' in multiPayload, false);
  assert.equal(multiPayload.locations.length, 3);
});

test('route normalization keeps top-level fields plus provider-returned routes[] only', () => {
  const primary = sampleTrip(3.5, 2600, '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  const alt1 = sampleTrip(3.9, 2400, '_p~iF~ps|U_ulLnnqC_mqNvxq`A');
  const alt2 = sampleTrip(4.2, 2300, '_p~iF~ps|U_ulLnnqC_mqNvxq`B');
  // Valhalla returns each alternate wrapped as { trip: {...} }.
  const result = normalizeRouteResponse({ trip: primary, alternates: [{ trip: alt1 }, { trip: alt2 }, { trip: sampleTrip(9, 9, '_p~iF~ps|U_ulLnnqC_mqNvxq`C') }] }, { mode: 'pedestrian', endpoint: 'https://valhalla.example/route' });
  assert.equal(result.routes.length, 3);
  assert.equal(result.shape, primary.legs[0].shape);
  assert.equal(result.distanceKm, 3.5);
  assert.equal(result.durationSec, 2600);
  assert.equal(result.stepsAvailable, true);
  assert.equal(result.alternatesAvailable, true);
  assert.deepEqual(result.shadeComparison, SHADE_COMPARISON);
  assert.equal(result.endpoint, 'https://valhalla.example/route');

  const solo = normalizeRouteResponse({ trip: primary, alternates: [primary, null, { summary: { length: 1 } }] }, { mode: 'pedestrian', endpoint: 'ep' });
  assert.equal(solo.routes.length, 1);
  assert.equal(solo.alternatesAvailable, false);

  assert.equal(normalizeRouteResponse({ trip: { summary: { length: 1 } } }, { mode: 'pedestrian', endpoint: 'ep' }), null);
});

test('weather URL and normalization provide hourly series and timezone-aware 7-day daily', () => {
  const url = new URL(openMeteoUrl(13.08, 80.27));
  assert.equal(url.searchParams.get('forecast_days'), '7');
  assert.equal(url.searchParams.get('timezone'), 'auto');
  assert.ok(url.searchParams.get('hourly').includes('uv_index'));
  assert.ok(url.searchParams.get('daily').includes('temperature_2m_max'));

  const times = Array.from({ length: 24 }, (_, i) => `2026-12-25T${String(i).padStart(2, '0')}:00`);
  const dailyTimes = Array.from({ length: 7 }, (_, i) => `2026-12-${25 + i}`);
  const d = {
    timezone: 'Asia/Kolkata',
    utc_offset_seconds: 19800,
    current: { time: '2026-12-25T14:15', temperature_2m: 31, apparent_temperature: 35, relative_humidity_2m: 60, wind_speed_10m: 9, precipitation: 0, weather_code: 0, is_day: 1 },
    hourly: { time: times, temperature_2m: times.map((_, i) => 28 + i), uv_index: times.map((_, i) => i) },
    daily: { time: dailyTimes, temperature_2m_max: dailyTimes.map((_, i) => 32 + i), temperature_2m_min: dailyTimes.map((_, i) => 24 + i), precipitation_probability_max: dailyTimes.map(() => 10), uv_index_max: dailyTimes.map(() => 8), sunrise: dailyTimes.map(t => `${t}T06:20`), sunset: dailyTimes.map(t => `${t}T17:50`) }
  };
  assert.equal(currentHourIndex(times, d.current.time), 14);
  const w = normalizeWeather(d, { lat: 13.08, lon: 80.27 });
  assert.equal(w.timezone, 'Asia/Kolkata');
  assert.equal(w.utcOffsetSeconds, 19800);
  assert.equal(w.current.uvIndex, 14);
  assert.equal(w.hourly.length, 24);
  assert.equal(w.daily.length, WEATHER_FORECAST_DAYS);
  assert.equal(w.forecastDays, 7);
  assert.equal(w.daily[0].sunrise, '2026-12-25T06:20');
  assert.equal(w.heatContext.level, 'extreme');
  assert.ok(w.heatContext.factors.includes('High apparent temperature'));
});

test('outdoor heat context labels use apparent temperature, UV and humidity honestly', () => {
  const low = outdoorHeatContext({ feelsLikeC: 24, uvIndex: 2, humidity: 40 });
  assert.equal(low.level, 'low');
  const extreme = outdoorHeatContext({ feelsLikeC: 42, uvIndex: 12, humidity: 80 });
  assert.equal(extreme.level, 'extreme');
  assert.ok(extreme.factors.length >= 3);
  assert.ok(extreme.note.includes('does not assume drinking water'));
  const moderate = outdoorHeatContext({ feelsLikeC: 31, uvIndex: 5, humidity: 50 });
  assert.equal(moderate.level, 'moderate');
});

test('shade normalization excludes private/education candidates and labels candidates only', () => {
  const bbox = [13, 80, 13.1, 80.1];
  const q = overpassQuery(bbox);
  for (const needle of ['"natural"="wood"', '"landuse"~"^(forest|grass|recreation_ground)$"', '"public_transport"="platform"']) {
    assert.ok(q.includes(needle));
  }
  const data = {
    osm3s: { timestamp_osm_base: '2026-12-25T10:00:00Z' },
    elements: [
      { type: 'node', id: 1, lat: 13.01, lon: 80.01, tags: { natural: 'tree', name: 'Neem' } },
      { type: 'node', id: 2, lat: 13.02, lon: 80.02, tags: { natural: 'tree', access: 'private' } },
      { type: 'node', id: 3, lat: 13.03, lon: 80.03, tags: { natural: 'tree', foot: 'no' } },
      { type: 'node', id: 4, lat: 13.05, lon: 80.05, tags: { amenity: 'school' } },
      { type: 'node', id: 5, lat: 13.06, lon: 80.06, tags: { natural: 'tree' } },
      { type: 'way', id: 9, tags: { amenity: 'school' }, geometry: [
        { lat: 13.04, lon: 80.04 }, { lat: 13.04, lon: 80.08 }, { lat: 13.08, lon: 80.08 }, { lat: 13.08, lon: 80.04 }, { lat: 13.04, lon: 80.04 }
      ] }
    ]
  };
  const res = normalizeShadeResponse(data, { bbox, endpoint: 'overpass' });
  assert.deepEqual(res.items.map(x => x.id), ['node/1']);
  assert.equal(res.items[0].category, 'tree');
  assert.equal(res.items[0].status, 'mapped_candidate');
  assert.deepEqual(res.shadeComparison, SHADE_COMPARISON);
  assert.equal(res.meta.count, 1);
});

test('rest-point role and access classification stay distinct from shade sources', () => {
  const bbox = [13, 80, 13.1, 80.1];
  const q = overpassQuery(bbox);
  assert.ok(q.includes('"amenity"~"^(bench|rest_area)$"'));
  const data = {
    elements: [
      { type: 'node', id: 1, lat: 13.01, lon: 80.01, tags: { natural: 'tree' } },
      { type: 'node', id: 2, lat: 13.02, lon: 80.02, tags: { amenity: 'bench', name: 'Park bench' } },
      { type: 'node', id: 3, lat: 13.03, lon: 80.03, tags: { amenity: 'bench', access: 'customers' } },
      { type: 'node', id: 4, lat: 13.04, lon: 80.04, tags: { highway: 'bus_stop', shelter: 'yes' } },
      { type: 'node', id: 5, lat: 13.05, lon: 80.05, tags: { leisure: 'park' } },
      { type: 'way', id: 6, lat: 13.06, lon: 80.06, tags: { highway: 'footway', covered: 'yes' } }
    ]
  };
  const res = normalizeShadeResponse(data, { bbox, endpoint: 'overpass' });
  const byId = Object.fromEntries(res.items.map(x => [x.id, x]));
  assert.equal(byId['node/1'].role, 'shade_candidate');
  assert.equal(byId['node/1'].access, 'unknown');
  assert.equal(byId['node/2'].role, 'rest_point');
  assert.equal(byId['node/2'].access, 'public');
  assert.equal(byId['node/3'].role, 'shade_candidate');
  assert.equal(byId['node/3'].access, 'restricted');
  assert.equal(byId['node/4'].role, 'rest_point');
  assert.equal(byId['node/4'].access, 'public');
  assert.equal(byId['node/5'].role, 'rest_point');
  assert.equal(byId['node/5'].access, 'public');
  assert.equal(byId['way/6'].role, 'shade_candidate');
  assert.equal(byId['node/2'].comfortCategory, 'seating');
  assert.equal(byId['node/4'].comfortCategory, 'shelter');
  assert.equal(byId['node/5'].comfortCategory, 'park');
  assert.equal(byId['node/1'].comfortCategory, 'tree');
  assert.equal(byId['way/6'].comfortCategory, 'covered_walkway');
  assert.equal(byId['node/1'].dates.confirmed, null);
  assert.equal(byId['node/1'].dates.fieldVerified, null);
});

test('search normalization filters restricted/region categories and ranks by exact match then distance', () => {
  const features = [
    { geometry: { coordinates: [80.3, 13.1] }, properties: { name: 'Park', osm_key: 'leisure', osm_value: 'park', city: 'Chennai' } },
    { geometry: { coordinates: [80.2, 13.0] }, properties: { name: 'Tree', osm_key: 'natural', osm_value: 'tree' } },
    { geometry: { coordinates: [80.2, 13.0] }, properties: { name: 'Chennai', osm_key: 'place', osm_value: 'city' } }
  ];
  const items = normalizePhotonFeatures(features, 'Chennai', 'poi');
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'Park');
  assert.equal(normalizeNominatimItems([{ lat: '13.08', lon: '80.27', display_name: 'Chennai', class: 'place', type: 'city' }], 'Chennai', 'region').length, 1);
  const ranked = rankSearchItems([{ name: 'near', lat: 13.081, lon: 80.271 }, { name: 'Chennai', lat: 13.1, lon: 80.3 }], 'Chennai', { lat: 13.08, lon: 80.27 });
  assert.equal(ranked[0].name, 'Chennai');
});

test('CSV export uses RFC4180 quoting, formula-injection guard and OSM attribution', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('=1,2'), "\"'=1,2\"");
  const csv = buildAreaCsv([
    { id: 'node/1', name: '=HYPERLINK("x")', category: 'bench', comfortCategory: 'seating', role: 'rest_point', access: 'public', lat: 13.01, lon: 80.01, dates: { source: '2026-12-25T10:00:00Z', confirmed: null, fieldVerified: '2026-12-22' } }
  ], { generatedAt: '2026-12-25T12:00:00.000Z' });
  assert.ok(csv.includes('\r\n'));
  assert.ok(csv.includes("'=HYPERLINK(\"\"x\"\")"));
  assert.ok(csv.includes('OpenStreetMap contributors, ODbL 1.0'));
  assert.ok(csv.includes('No water data is included'));
  assert.ok(csv.includes('2026-12-22'));
  const lines = csv.split('\r\n');
  assert.equal(lines[0].split(',').length, 11);
});

test('share URLs accept only validated center and zoom, never extra parameters', () => {
  const url = buildShareUrl('https://example.test/map?lat=1&lon=2&gps=secret#frag', { lat: 13.0827, lon: 80.2707, zoom: 15.5 });
  assert.equal(url, 'https://example.test/map?lat=13.0827&lon=80.2707&z=15.50');
  assert.ok(!url.includes('gps'));
  assert.deepEqual(parseShareParams('lat=13.0827&lon=80.2707&z=15.5'), { lat: 13.0827, lon: 80.2707, zoom: 15.5 });
  assert.deepEqual(parseShareParams('lat=13.08&lon=80.27&z=99&x=1'), { lat: 13.08, lon: 80.27, zoom: 20 });
  assert.equal(parseShareParams('lat=200&lon=80'), null);
  assert.equal(parseShareParams(''), null);
});

test('report and verification validation separates comfort fields and dates', () => {
  const r = parseReportInput({ category: 'covered_walkway', access: 'unknown', lat: 13.08, lon: 80.27, name: '  Lane  ', notes: 'x'.repeat(700), source: 'survey', confirmedDate: '2026-12-20', fieldVerifiedDate: 'bad' });
  assert.equal(r.name, 'Lane');
  assert.equal(r.notes.length, 600);
  assert.equal(r.confirmedDate, '2026-12-20');
  assert.equal(r.fieldVerifiedDate, null);
  assert.throws(() => parseReportInput({ category: 'water', access: 'public', lat: 13, lon: 80 }), e => e instanceof HttpError && e.status === 400);
  assert.throws(() => parseReportInput({ category: 'tree', access: 'private', lat: 13, lon: 80 }), e => e.status === 400);
  assert.throws(() => parseReportInput({ category: 'tree', access: 'public', lat: 999, lon: 80 }), e => e.status === 400);
  const v = parseVerificationInput({ reportId: 'report-0001', category: 'tree', access: 'public', lat: 13, lon: 80, verifiedDate: '2026-12-23' });
  assert.equal(v.reportId, 'report-0001');
  assert.equal(v.verifiedDate, '2026-12-23');
  assert.deepEqual(parseModeratorPatch({ status: 'approved' }), { status: 'approved' });
  assert.throws(() => parseModeratorPatch({ status: 'deleted' }), e => e.status === 400);
  assert.throws(() => parseModeratorPatch({}), e => e.status === 400);
});
