/* Localhost-only ShadeMap 0.68.2 + MapLibre GL 5.6.1 browser spike.
 * Never loads or embeds an API key from committed source; key comes from /dev/shademap-key.js.
 */
(() => {
  const status = document.getElementById('status');
  const log = [];
  const sanitize = value => String(value ?? '').replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]');
  const setStatus = msg => { status.textContent = msg; };

  const map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [80.2707, 13.0827],
    zoom: 16.5,
    pitch: 0,
    bearing: 0,
    maxPitch: 0,
    antialias: true
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'bottom-right');

  const state = {
    map, shadeMap: null, ready: false, initError: null,
    initMs: null, featuresCount: 0, lastIdleMs: null,
    keyPresent: Boolean(window.__SHADEMAP_DEV_KEY),
    debugMessages: []
  };

  const waitIdle = (target, timeout = 45000) => new Promise((resolve, reject) => {
    const t0 = performance.now();
    const timer = setTimeout(() => reject(new Error(`idle timeout after ${Math.round(performance.now() - t0)}ms`)), timeout);
    target.once('idle', () => { clearTimeout(timer); state.lastIdleMs = Math.round(performance.now() - t0); resolve(state.lastIdleMs); });
  });

  const buildingFeatures = () => {
    const seen = new Set();
    const out = [];
    const raw = map.querySourceFeatures('openmaptiles', { sourceLayer: 'building' }) || [];
    for (const f of raw) {
      if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) continue;
      const key = String(f.id ?? JSON.stringify(f.geometry.coordinates).slice(0, 120));
      if (seen.has(key)) continue;
      seen.add(key);
      const props = { ...(f.properties || {}) };
      const h = Number(props.render_height ?? props.height);
      const levels = Number(props['building:levels']);
      // Toolkit reads properties.height / render_height / levels (metres / storeys).
      props.height = Number.isFinite(h) && h > 0 ? h : (Number.isFinite(levels) && levels > 0 ? levels * 3.1 : 3.1);
      props.levels = Number.isFinite(levels) ? levels : 0;
      out.push({ type: 'Feature', id: key, geometry: f.geometry, properties: props });
    }
    state.featuresCount = out.length;
    return out;
  };

  const initShadeMap = async (options = {}) => {
    const key = window.__SHADEMAP_DEV_KEY;
    if (!key) throw new Error('Development key missing: set SHADEMAP_API_KEY in .env.local and restart the local server');
    const t0 = performance.now();
    const shadeMap = new ShadeMap({
      apiKey: key,
      date: new Date('2026-12-25T12:00:00+05:30'),
      color: '#01112f',
      opacity: 0.65,
      belowCanopy: Boolean(options.belowCanopy),
      terrainSource: {
        maxZoom: 15,
        tileSize: 256,
        getSourceUrl: ({ x, y, z }) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
        getElevation: ({ r, g, b }) => r * 256 + g + b / 256 - 32768
      },
      getFeatures: async () => buildingFeatures(),
      debug: msg => {
        const safe = sanitize(msg);
        state.debugMessages.push(safe);
        if (state.debugMessages.length > 80) state.debugMessages.shift();
      }
    });
    state.shadeMap = shadeMap;
    const idleP = waitIdle(shadeMap, 60000);
    shadeMap.addTo(map);
    await idleP;
    state.initMs = Math.round(performance.now() - t0);
    state.ready = true;
    setStatus(`ShadeMap ready in ${state.initMs}ms · ${state.featuresCount} building features · map zoom ${map.getZoom()}`);
    return { initMs: state.initMs, featuresCount: state.featuresCount };
  };

  map.on('load', async () => {
    try {
      await initShadeMap();
      state.ready = true;
    } catch (e) {
      state.initError = sanitize(e?.message || e);
      setStatus(`ShadeMap initialization FAILED: ${state.initError}`);
    }
  });

  // Evaluate a geographic point at an IST local date/time via MapLibre map.project().
  window.__SPIKE = {
    state,
    sanitize,
    async waitMapIdle(timeout = 45000) {
      await waitIdle(map, timeout);
      return true;
    },
    async init(options) {
      if (state.shadeMap) state.shadeMap.remove();
      state.ready = false;
      return initShadeMap(options);
    },
    async query({ lat, lon, localDateTimeIST, timeout = 45000 }) {
      if (!state.ready || !state.shadeMap) throw new Error(`ShadeMap not ready: ${state.initError || 'initializing'}`);
      const date = new Date(localDateTimeIST);
      if (Number.isNaN(date.getTime())) throw new Error('Invalid localDateTimeIST');
      const tDate = performance.now();
      state.shadeMap.setDate(date);
      const idleMs = await waitIdle(state.shadeMap, timeout);
      const { x, y } = map.project([lon, lat]);
      const size = map.getCanvas().getBoundingClientRect();
      const inViewport = x >= 0 && y >= 0 && x <= size.width && y <= size.height;
      if (!inViewport) return { lat, lon, localDateTimeIST, inViewport: false, x, y, idleMs };
      const tQuery = performance.now();
      const inSun = await state.shadeMap.isPositionInSun(x, y);
      const inShade = await state.shadeMap.isPositionInShade(x, y);
      const queryMs = Math.round(performance.now() - tQuery);
      return {
        lat, lon, localDateTimeIST, isoUtc: date.toISOString(),
        zoom: map.getZoom(), center: map.getCenter(),
        pixel: { x: Math.round(x), y: Math.round(y) },
        viewport: { width: size.width, height: size.height },
        inViewport: true,
        inSun, inShade, queryMs,
        setDatePlusIdleMs: Math.round(performance.now() - tDate), idleMs,
        featuresCount: state.featuresCount,
        belowCanopy: state.shadeMap.options.belowCanopy,
        hasCanopySource: Boolean(state.shadeMap.options.canopySource),
        debugTail: state.debugMessages.slice(-4)
      };
    },
    async moveTo(center, zoom) {
      map.jumpTo({ center, zoom, pitch: 0, bearing: 0 });
      await waitIdle(map, 45000);
      // ShadeMap recomputes its height map asynchronously on moveend; setDate()
      // triggers the documented _flush()/idle cycle after the recompute.
      if (state.shadeMap) {
        await new Promise(r => setTimeout(r, 400));
        const idleP = waitIdle(state.shadeMap, 45000);
        state.shadeMap.setDate(state.shadeMap.options.date);
        await idleP;
      }
      return { center: map.getCenter(), zoom: map.getZoom(), featuresCount: state.featuresCount, debugTail: state.debugMessages.slice(-6) };
    },
    async canopyProbe({ center, zoom, localDateTimeIST, radiusPx = 240, stepPx = 40 }) {
      await this.moveTo(center, zoom);
      const c = map.project(center);
      const pts = [];
      for (let dx = -radiusPx; dx <= radiusPx; dx += stepPx) {
        for (let dy = -radiusPx; dy <= radiusPx; dy += stepPx) {
          const ll = map.unproject([c.x + dx, c.y + dy]);
          pts.push({ lat: ll.lat, lon: ll.lng, dx, dy });
        }
      }
      const sample = async () => {
        const date = new Date(localDateTimeIST);
        state.shadeMap.setDate(date);
        await waitIdle(state.shadeMap, 45000);
        const out = [];
        for (const p of pts) {
          const { x, y } = map.project([p.lon, p.lat]);
          const size = map.getCanvas().getBoundingClientRect();
          if (x < 0 || y < 0 || x > size.width || y > size.height) { out.push(null); continue; }
          out.push(await state.shadeMap.isPositionInSun(x, y));
        }
        return out;
      };
      const above = await sample();
      state.shadeMap.setBelowCanopy(true);
      const below = await sample();
      state.shadeMap.setBelowCanopy(false);
      let changed = 0, aboveShade = 0, belowShade = 0;
      for (let i = 0; i < above.length; i++) {
        if (above[i] === null || below[i] === null) continue;
        if (!above[i]) aboveShade++;
        if (!below[i]) belowShade++;
        if (above[i] !== below[i]) changed++;
      }
      return {
        center, zoom, localDateTimeIST, points: pts.length,
        aboveCanopyShadeCount: aboveShade, belowCanopyShadeCount: belowShade,
        changedCount: changed, hasCanopySource: Boolean(state.shadeMap.options.canopySource),
        belowCanopyOption: state.shadeMap.options.belowCanopy,
        debugTail: state.debugMessages.slice(-6)
      };
    }
  };
})();
