/* Shade Commons shade and sun engine (browser, no bundler).
 * Honest limits:
 *  - Building and terrain shadows only when the ShadeMap toolkit is configured.
 *  - No tree-canopy source. Never a route shade ranking or "plant a tree here" claim.
 *  - Astronomical daylight-hours fallback is labelled and never shown as a shadow result.
 */
(() => {
  const SUN_LABEL = 'Building and terrain shadows only. No tree-canopy source. Not a route shade ranking.';
  const ASTRONOMICAL_LABEL = 'Astronomical daylight hours only: no buildings and no trees.';
  const state = { ready: false, error: null, token: 0, lastResult: null };

  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const rad = deg => (deg * Math.PI) / 180;

  function dayOfYear(date) {
    const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
    return Math.floor((date.getTime() - start.getTime()) / 86400000);
  }

  // Astronomical daylight hours for a latitude and date (ignores buildings and trees).
  function daylightHours(lat, date) {
    const decl = rad(23.44) * Math.sin((2 * Math.PI / 365) * (dayOfYear(date) + 10));
    const latRad = rad(clamp(Number(lat), -89.9, 89.9));
    const cosH = clamp(-Math.tan(latRad) * Math.tan(decl), -1, 1);
    const hours = (2 * Math.acos(cosH) * 24) / (2 * Math.PI);
    return Number(hours.toFixed(2));
  }

  function liveToolkit() {
    const dev = window.__SHADE_DEV;
    if (dev?.state?.ready && dev.state.shadeMap) return dev;
    return null;
  }

  function guarded(promise, timeoutMs, token) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sun exposure calculation timed out.')), timeoutMs);
      promise.then(
        value => { clearTimeout(timer); token === state.token ? resolve(value) : reject(new Error('Calculation was replaced by a newer request.')); },
        err => { clearTimeout(timer); reject(err); }
      );
    });
  }

  async function setSunExposure(date, { timeoutMs = 30000 } = {}) {
    const when = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(when.getTime())) throw new Error('Invalid sun date.');
    const token = ++state.token;
    const dev = liveToolkit();
    if (!dev) {
      const result = {
        available: false,
        mode: 'live-shadows',
        label: SUN_LABEL,
        reason: 'Building and terrain shadow preview is not available: no ShadeMap key or engine is configured in this build.',
        astronomicalNote: 'Only mapped shade candidates are shown. No shadow overlay was drawn.'
      };
      state.lastResult = result;
      return result;
    }
    try {
      const res = await guarded(dev.state.shadeMap.setDate(when), timeoutMs, token);
      state.lastResult = { available: true, mode: 'live-shadows', date: when.toISOString(), label: SUN_LABEL, toolkit: res ?? null };
      return state.lastResult;
    } catch (e) {
      return { available: false, mode: 'live-shadows', label: SUN_LABEL, reason: e.message };
    }
  }

  async function getHoursOfSun(lat, lon, date, { timeoutMs = 30000 } = {}) {
    const when = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(when.getTime())) throw new Error('Invalid sun date.');
    const token = ++state.token;
    const dev = liveToolkit();
    if (dev && typeof dev.state.shadeMap.getHoursOfSun === 'function') {
      try {
        const hours = await guarded(dev.state.shadeMap.getHoursOfSun(lat, lon, when), timeoutMs, token);
        return { available: true, source: 'shademap', hours: Number(hours), label: SUN_LABEL };
      } catch (e) {
        return { available: false, source: 'shademap', reason: e.message, label: SUN_LABEL };
      }
    }
    return {
      available: true,
      source: 'astronomical',
      hours: daylightHours(lat, when),
      label: ASTRONOMICAL_LABEL
    };
  }

  // Annual heatmap samples daylight hours on a bounded grid within a fixed time budget.
  async function annualHeatmap({ bounds, year, grid = 5, maxCells = 36, maxMs = 12000, signal, onProgress } = {}) {
    if (!bounds) throw new Error('Bounds are required.');
    const south = Number(bounds.south ?? bounds.getSouth?.());
    const west = Number(bounds.west ?? bounds.getWest?.());
    const north = Number(bounds.north ?? bounds.getNorth?.());
    const east = Number(bounds.east ?? bounds.getEast?.());
    if (![south, west, north, east].every(Number.isFinite) || south >= north || west >= east) throw new Error('Invalid bounds.');
    const token = ++state.token;
    const started = Date.now();
    const y = Number(year) || new Date().getFullYear();
    const sampleDates = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, i, 15)));
    const cells = [];
    let cancelled = false;
    let converged = true;
    let samples = 0;
    for (let row = 0; row < grid; row++) {
      for (let col = 0; col < grid; col++) {
        if (cells.length >= maxCells || Date.now() - started > maxMs || signal?.aborted || token !== state.token) {
          cancelled = true;
          converged = false;
          break;
        }
        const lat = south + ((row + 0.5) / grid) * (north - south);
        const lon = west + ((col + 0.5) / grid) * (east - west);
        let total = 0;
        let count = 0;
        for (const d of sampleDates) {
          if (Date.now() - started > maxMs || signal?.aborted || token !== state.token) { cancelled = true; converged = false; break; }
          const r = await getHoursOfSun(lat, lon, d);
          if (r.available && Number.isFinite(r.hours)) { total += r.hours; count++; }
          samples++;
        }
        if (cancelled) break;
        const sw = south + (row / grid) * (north - south);
        const ne = south + ((row + 1) / grid) * (north - south);
        const ww = west + (col / grid) * (east - west);
        const ee = west + ((col + 1) / grid) * (east - west);
        cells.push({
          lat, lon,
          bounds: [sw, ww, ne, ee],
          meanDaylightHours: count ? Number((total / count).toFixed(2)) : null
        });
        if (onProgress) onProgress({ done: cells.length, total: grid * grid });
      }
      if (cancelled) break;
    }
    const result = {
      available: true,
      mode: 'annual-heatmap',
      year: y,
      grid,
      samples,
      converged,
      cancelled,
      elapsedMs: Date.now() - started,
      cells,
      label: ASTRONOMICAL_LABEL,
      note: 'Mean astronomical daylight hours per grid cell. No building or tree shadows are included unless a ShadeMap engine is configured.'
    };
    state.lastResult = result;
    return result;
  }

  function attach(map) {
    if (!map || typeof map.addSource !== 'function') return false;
    if (!map.getSource('sun-overlay')) {
      map.addSource('sun-overlay', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    }
    if (!map.getLayer('sun-overlay-fill')) {
      map.addLayer({
        id: 'sun-overlay-fill', type: 'fill', source: 'sun-overlay',
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.32, 'fill-outline-color': '#2b6b4a' }
      });
    }
    return true;
  }

  function showHeatmap(map, result, colorForHours) {
    if (!map || !result || !map.getSource('sun-overlay')) return false;
    const features = (result.cells || []).filter(c => c.meanDaylightHours !== null).map(c => ({
      type: 'Feature',
      properties: { color: colorForHours ? colorForHours(c.meanDaylightHours) : defaultColor(c.meanDaylightHours) },
      geometry: { type: 'Polygon', coordinates: [[[c.bounds[1], c.bounds[0]], [c.bounds[3], c.bounds[0]], [c.bounds[3], c.bounds[2]], [c.bounds[1], c.bounds[2]], [c.bounds[1], c.bounds[0]]]] }
    }));
    map.getSource('sun-overlay').setData({ type: 'FeatureCollection', features });
    return true;
  }

  function defaultColor(hours) {
    if (hours >= 13) return '#e8b04b';
    if (hours >= 11) return '#e6c76e';
    if (hours >= 9) return '#86b67a';
    return '#4f8f6c';
  }

  function clear(map) {
    state.token++;
    if (map && map.getSource('sun-overlay')) map.getSource('sun-overlay').setData({ type: 'FeatureCollection', features: [] });
  }

  window.ShadeCommonsShade = { state, SUN_LABEL, ASTRONOMICAL_LABEL, daylightHours, setSunExposure, getHoursOfSun, annualHeatmap, attach, showHeatmap, clear };
})();
