# ShadeMap shade-engine spike — browser verification results (gate: NOT CLEARED)

**Verdict: building/terrain-only sun/shade sampling is VERIFIED in a localhost browser; tree-canopy shadows are NOT VERIFIED / BLOCKED; production licensing is BLOCKED. Route shade exposure is NOT PERMITTED in this build.**

No shade-exposure scores, lower-sun route rankings, departure-time shade comparisons, or tree-inclusive shade claims are implemented or activated in this build. All routes and alternatives compare distance and travel time only; the UI states explicitly: **"Shade comparison unavailable — insufficient validated shade data."**

Evidence was collected in Chrome headless (`--headless=new`, WebGL via ANGLE/SwiftShader, 1280×900) against `http://localhost:3100/dev/spike/shademap.html` on 2026-12-25, using `maplibre-gl@5.6.1`, OpenFreeMap Liberty, `mapbox-gl-shadow-simulator@0.68.2` (UMD), and Terrarium elevation tiles. The spike harness lives in `dev/shademap.html` and `dev/shademap-spike.js`.

## Status labels

| Item | Label | Evidence / reason |
| --- | --- | --- |
| ShadeMap `/sdk/load` key validation on localhost | **VERIFIED** | POST `{api_key}` returned HTTP 200, `text/plain`, 13 bytes: `Valid API key`. |
| MapLibre GL 5.6.1 + OpenFreeMap Liberty + ShadeMap 0.68.2 browser initialization | **VERIFIED** | Standalone spike: `ready: true`, `initMs: 2288`, 30 building polygon features. **Real Shade Commons map** (`/map?shadeDev=1`, `public/dev-shade.js`): `ready: true`, `initMs: 3135`, 30 building features at Chennai Egmore, 9 at Tambaram; `pitch: 0`, `bearing: 0`, `maxPitch: 0` preserved; zero console errors. Normal `/map` loads no dev key and no ShadeMap toolkit. |
| Time-specific `setDate(date)` + `shadeMap.on('idle')` + `isPositionInSun(x, y)` / `isPositionInShade(x, y)` via `map.project([lon, lat])` | **VERIFIED** | On the real app map, Chennai Egmore (13.0766, 80.2627), z16.5: `2026-12-25T08:00:00+05:30` → `inShade: true, inSun: false`; `2026-12-25T13:00:00+05:30` → `inSun: true, inShade: false`; repeat of 08:00 IST reproduced `inShade: true`. Tambaram (12.9345, 80.1275), z16.5: 08:00 and 13:00 IST → `inSun: true`; repeat reproduced `inSun: true`. Standalone spike reproduced the same Egmore result (init 2288 ms). Complementary sun/shade results were consistent across all valid queries. |
| Viewport / stale-result guard after pan and zoom | **VERIFIED** | After `moveTo([80.2680, 13.0800], 17)`, projecting the original Egmore point gave `x: -348, y: 1101`, `inViewport: false`; the query returned no sun/shade verdict instead of a stale sample. |
| Map rendering and main app controls, GPS, Track Me, Valhalla routes/alternates/directions, weather, PWA SW v6, Explore Places, mobile layout | **VERIFIED** | Browser UI smoke on `http://localhost:3100`: MapLibre loaded, `pitch: 0`, `maxPitch: 0`, `bearing: 0`; GPS/weather (19 hourly rows + 7-day), Track Me toggled; destination search → Egmore to Tambaram walking route (3 provider routes, 61 real steps, FASTEST badge, +4 min / +12 min trade-off) and cycling route (3 routes, 29 steps); alternative selection changed geometry/meta/steps; close/reopen preserved selection; candidate popup showed role/access labels; Explore Places built a 2-stop route; SW v6 registered; 390 px mobile layout had no horizontal overflow; zero console errors. |
| Node + Worker shared contracts, Valhalla alternates, Open-Meteo, Overpass, Photon/Nominatim | **VERIFIED** | `npm test` 16/16 passing; live Node smoke: `/api/health`, invalid `/api/route` 400, direct walking/cycling 200 with 3 provider routes and real turn instructions, multipoint 200 with 1 route, `/api/weather` 168 hourly + 7 daily, `/api/shade` 654 candidates, `/api/search` 200, removed `/api/contributions` 404. |
| ShadeMap desktop browser FPS / smoothness | **NOT TESTED** | Headless SwiftShader software WebGL only; no GPU frame-rate benchmark. |
| `getHoursOfSun(x, y)` with valid `sunExposure` configuration | **NOT TESTED** | Method is callable but returned `0` in `0 ms` under default `sunExposure.enabled: false`; cumulative hours-of-sun configuration was not exercised and is not used by this product. |
| Worker / production-domain runtime with ShadeMap | **NOT TESTED** | Localhost-only key cannot be used on a deployed HTTPS domain or Worker; no whitelisted production key exists. |
| Tree-canopy shadow support for our integration | **FAILED / BLOCKED** | See "Tree-canopy verdict" below. No `canopySource` is configured, and `setBelowCanopy(true)` produced zero change in a 169-point grid probe in tree-dense Semmozhi Poonga, Chennai (13:00 IST, z17.5): `aboveCanopyShadeCount: 0`, `belowCanopyShadeCount: 0`, `changedCount: 0`; at Chennai Egmore `14` shaded points above and `14` below, `changedCount: 0`. Building shadows at Egmore are real; canopy shadows are absent. |
| Production/custom-domain/app ShadeMap license | **BLOCKED** | Supplied key terms restrict use to `http://localhost`; whitelisting and a paid license are required. No paid commitment made. |
| Route shade-exposure / departure-time shade comparison in the product | **NOT PERMITTED** | See "Route exposure decision" below. |

## Performance measurements (headless SwiftShader, 1280×900)

- Toolkit initialization (constructor + `/sdk/load` + first `_reset()`/`_draw()` + `idle`): **2288 ms**, 30 building features.
- `setDate(date)` + `shadeMap.on('idle')` + `map.project` + `isPositionInSun`/`isPositionInShade` at Chennai Egmore z16.5, 12:00 IST, 8 consecutive runs: **153, 11, 199, 431, 198, 165, 195, 161 ms** (median ≈ 180 ms, max 431 ms). Most of this is the toolkit's `setDate()` → `_flush()` redraw cycle, not the pixel read itself.
- First queries after a cold `moveTo` / date change: 1533, 1153, 2060 ms at Egmore; 244, 691, 921 ms at Tambaram (includes DEM/tile fetches). Repeated 8-query batch after warm-up: 11–431 ms.
- 169-point `isPositionInSun` grid at a fixed date completed after one `idle` flush (per-pixel reads are cheap; per-date flushes are the expensive operation).
- Per-point cost scales with viewport tile/building data and `setDate` redraws; ShadeMap calculates shadows only from data in the current viewport (per its help docs), so any route-level sampling must re-centre/re-flush when the route leaves the viewport.

These numbers are software-WebGL measurements on localhost and are **not** a mobile-device performance guarantee.

## Supplied ShadeMap key — exact terms and handling

The supplied ShadeMap JWT is **not committed to any file** in this working copy. The accompanying terms are:

> "Use this API key to develop Javascript applications running on http://localhost. When you're ready, email api@shademap.app to whitelist other domains. A licensing fee will be charged for hosting on custom domains or in apps."

Handling in this build:
- The key is kept in untracked `.env.local` (`SHADEMAP_API_KEY`, listed in `.gitignore`).
- `server.js` exposes it only at `/dev/shademap-key.js` (`window.__SHADEMAP_DEV_KEY`) with `Cache-Control: no-store`, and only when `NODE_ENV !== 'production'`, the socket peer is loopback, and the `Host` header is `localhost` / `127.0.0.1` / `[::1]`. Non-loopback hosts, non-loopback peers, and production mode return 404. Deterministic `node:test` coverage is in `test/api.test.js`.
- **Browser-side toolkit requires the key in browser JavaScript.** Environment variables or server-side injection do **not** make it secret once the toolkit runs in the browser; `/dev/shademap-key.js` is a localhost-only development convenience, not a security mechanism for production.
- Production/custom-domain or packaged-app hosting requires emailing `api@shademap.app` for domain whitelisting **and paying a licensing fee**. No licensing bypass, undocumented endpoint, or unpaid production workaround is used. Cost and approval remain external blockers; no paid commitment has been made.

## Tree-canopy verdict

- `https://shademap.app/help/` describes ShadeMap as "a global simulation of mountain, building and tree shadows" with an Above canopy / Below canopy toggle, and says premium data (LiDAR/photogrammetry, purchased per square kilometre) supplies exact tree and building heights; users can also drop a GeoTIFF DSM override.
- The public toolkit (`mapbox-gl-shadow-simulator@0.68.2` README, `.d.ts` and ESM source) documents **building polygons + terrain DEM** shadows. It exposes `canopySource`, `setCanopySource`, `belowCanopy` and `setBelowCanopy`, but does **not** document a public canopy tile URL, DSM endpoint, or OSM tree-point/canopy-polygon schema. ShadeMap's own web client uses a proprietary DSM/canopy source (`dsmSource`), not open OSM tree points.
- Our live grid probe confirmed `hasCanopySource: false` and identical above/below-canopy results (0 changed points across two 169-point grids), and the real-map dev integration likewise has `hasCanopySource: false`, i.e. **no tree-canopy shadows are present in our integration**.
- OpenStreetMap `natural=tree` points in `/api/shade` are mapped **candidates** with no height, crown radius, species or validated shadow geometry. They cannot be used as a nearest-tree proxy or fed into sun/shade scoring.
- **Conclusion:** tree-inclusive shade is not available without a licensed/documented canopy or DSM data source from ShadeMap. No undocumented endpoint or invented canopy geometry was used.

## Route exposure decision

**Route shade exposure is NOT permitted in this build.** Reasons:

1. Only building/terrain shadows are verified; a building-only sun/shade result is not a complete outdoor/tree-inclusive exposure for pedestrian or cycling routes in Indian neighbourhoods where tree canopy is a major shade source. Labelling it "shadier", "cooler", or "lower-sun" would be misleading.
2. Production use is blocked by localhost-only key terms and unpaid licensing.
3. Per-date `setDate()` redraw latency (~180 ms median on desktop software WebGL) and viewport-bound shadow computation would require careful re-centring and capped sampling before any route-level analysis could be trustworthy on mobile.

If ShadeMap licensing and a documented/validated tree-canopy source are obtained later, any implementation must:
- label the result **building/terrain-only** unless a verified tree-canopy source is actually enabled;
- use adaptive 20–30 m sampling with a hard sample cap, cumulative geodesic distance, per-sample arrival time, explicit `sun` / `shade` / `unknown` states, segment weighting, `estimatedDirectSunMinutes = routeDurationMinutes * (sunDistanceM / evaluatedDistanceM)`, and an ≥80 % evaluated-coverage threshold with an honest "insufficient validated shade data" fallback;
- compare departure times only with real time-specific sampling and never force a longer route or delay on the user;
- obtain explicit product approval before presenting building-only analysis as the main shade experience.

## Explicitly prohibited and preserved

- Inventing, approximating, or interpolating shade-exposure scores.
- Nearest-tree or candidate-count proxies for shade.
- Claiming the documented ShadeMap toolkit supports tree-canopy shadows without validation.
- Using undocumented endpoints, licensing bypasses, or unapproved paid costs.
- Ranking or labelling routes as "shadier", "cooler", or "lower-sun" based on departure time.

Sources reviewed: `https://www.npmjs.com/package/mapbox-gl-shadow-simulator`, `https://www.npmjs.com/package/leaflet-shadow-simulator`, `https://shademap.app/about/`, `https://shademap.app/help/`, `https://shademap.app/dsm/`, and the published `mapbox-gl-shadow-simulator@0.68.2` README / `.d.ts` / ESM bundle.
