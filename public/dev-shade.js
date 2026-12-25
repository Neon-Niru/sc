/* Localhost-only ShadeMap 0.68.2 preview on Shade Commons' real MapLibre 5.6.1 map.
 * Activated only with ?shadeDev=1 on http://localhost / 127.0.0.1, and only when
 * the untracked localhost key endpoint /dev/shademap-key.js responds.
 * Building/terrain shadows only: no tree-canopy source, no route shade ranking.
 */
(() => {
  const LOCAL = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
  if (!LOCAL || !new URLSearchParams(location.search).has('shadeDev')) return;

  const sanitize = v => String(v ?? '').replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]');
  const loadScript = src => new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error(`Failed to load ${src.split('/').pop()}`));
    document.head.appendChild(el);
  });
  const waitIdle = (target, timeout = 45000) => new Promise((resolve, reject) => {
    const t0 = performance.now();
    const timer = setTimeout(() => reject(new Error(`ShadeMap idle timeout after ${Math.round(performance.now() - t0)}ms`)), timeout);
    target.once('idle', () => { clearTimeout(timer); resolve(Math.round(performance.now() - t0)); });
  });
  const buildingFeatures = map => {
    const seen = new Set();
    const out = [];
    for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'building' }) || []) {
      if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) continue;
      const key = String(f.id ?? JSON.stringify(f.geometry.coordinates).slice(0, 120));
      if (seen.has(key)) continue;
      seen.add(key);
      const props = { ...(f.properties || {}) };
      const h = Number(props.render_height ?? props.height);
      const levels = Number(props['building:levels']);
      props.height = Number.isFinite(h) && h > 0 ? h : (Number.isFinite(levels) && levels > 0 ? levels * 3.1 : 3.1);
      props.levels = Number.isFinite(levels) ? levels : 0;
      out.push({ type: 'Feature', id: key, geometry: f.geometry, properties: props });
    }
    return out;
  };

  const state = { ready: false, readyError: null, initMs: null, featuresCount: 0, shadeMap: null, map: null };

  async function boot() {
    try {
      await loadScript('/dev/shademap-key.js');
      if (!window.__SHADEMAP_DEV_KEY) throw new Error('Localhost development key endpoint returned no key');
      await loadScript('https://unpkg.com/mapbox-gl-shadow-simulator@0.68.2/dist/mapbox-gl-shadow-simulator.umd.min.js');
      if (typeof ShadeMap !== 'function') throw new Error('ShadeMap toolkit did not initialize');
      // app.js declares `let map` in the global lexical scope (not on window).
      const appMap = typeof map !== 'undefined' ? map : null;
      if (!appMap || typeof appMap.getZoom !== 'function') throw new Error('Shade Commons map is not initialized');
      if (typeof appMap.loaded !== 'function' || !appMap.loaded()) await waitIdle(appMap, 45000);
      state.map = appMap;
      const t0 = performance.now();
      const shadeMap = new ShadeMap({
        apiKey: window.__SHADEMAP_DEV_KEY,
        date: new Date('2026-12-25T12:00:00+05:30'),
        color: '#01112f',
        opacity: 0.5,
        belowCanopy: false,
        terrainSource: {
          maxZoom: 15,
          tileSize: 256,
          getSourceUrl: ({ x, y, z }) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
          getElevation: ({ r, g, b }) => r * 256 + g + b / 256 - 32768
        },
        getFeatures: async () => {
          const features = buildingFeatures(appMap);
          state.featuresCount = features.length;
          return features;
        }
      });
      state.shadeMap = shadeMap;
      const idleP = waitIdle(shadeMap, 60000);
      shadeMap.addTo(appMap);
      await idleP;
      state.initMs = Math.round(performance.now() - t0);
      state.ready = true;
      const badge = document.createElement('div');
      badge.className = 'shade-unavailable';
      badge.style.cssText = 'position:absolute;left:12px;bottom:56px;z-index:6;max-width:340px;margin:0';
      badge.textContent = 'Localhost shade preview: building & terrain shadows only (no tree canopy). Route shade comparison remains unavailable.';
      document.querySelector('.map-stage')?.appendChild(badge);
    } catch (e) {
      state.readyError = sanitize(e?.message || e);
      console.warn('Localhost ShadeMap preview unavailable:', state.readyError);
    }
  }

  window.__SHADE_DEV = {
    state,
    sanitize,
    async query({ lat, lon, localDateTimeIST, timeout = 45000 }) {
      if (!state.ready || !state.shadeMap) throw new Error(`ShadeMap preview not ready: ${state.readyError || 'initializing'}`);
      const date = new Date(localDateTimeIST);
      if (Number.isNaN(date.getTime())) throw new Error('Invalid localDateTimeIST');
      const t0 = performance.now();
      state.shadeMap.setDate(date);
      const idleMs = await waitIdle(state.shadeMap, timeout);
      const { x, y } = state.map.project([lon, lat]);
      const size = state.map.getCanvas().getBoundingClientRect();
      const inViewport = x >= 0 && y >= 0 && x <= size.width && y <= size.height;
      if (!inViewport) return { inViewport: false, x, y, idleMs, localDateTimeIST, isoUtc: date.toISOString() };
      const inSun = await state.shadeMap.isPositionInSun(x, y);
      const inShade = await state.shadeMap.isPositionInShade(x, y);
      return {
        inViewport: true, inSun, inShade, idleMs,
        totalMs: Math.round(performance.now() - t0),
        zoom: state.map.getZoom(), pitch: state.map.getPitch(), bearing: state.map.getBearing(),
        pixel: { x: Math.round(x), y: Math.round(y) },
        localDateTimeIST, isoUtc: date.toISOString(),
        featuresCount: state.featuresCount,
        belowCanopy: state.shadeMap.options.belowCanopy,
        hasCanopySource: Boolean(state.shadeMap.options.canopySource)
      };
    },
    async moveTo(center, zoom = 16.5) {
      if (!state.ready) throw new Error('ShadeMap preview not ready');
      state.map.jumpTo({ center, zoom, pitch: 0, bearing: 0 });
      await waitIdle(state.map, 45000);
      // Building tiles may arrive after moveend; wait for them, then fire one
      // tiny public-API move so ShadeMap's moveend handler re-runs getFeatures().
      for (let i = 0; i < 40 && !buildingFeatures(state.map).length; i++) await new Promise(r => setTimeout(r, 500));
      state.map.jumpTo({ center: [center[0] + 1e-6, center[1]], zoom, pitch: 0, bearing: 0 });
      await waitIdle(state.map, 45000);
      await new Promise(r => setTimeout(r, 400));
      const idleP = waitIdle(state.shadeMap, 45000);
      state.shadeMap.setDate(state.shadeMap.options.date);
      await idleP;
      return { center: state.map.getCenter(), zoom: state.map.getZoom(), featuresCount: state.featuresCount };
    }
  };

  boot();
})();
