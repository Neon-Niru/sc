# SHADE COMMONS — INDIA | Stage 3.6 restored foundation

**Find your shade. Find your way.** A 2D shade-candidate discovery, place exploration and walking/cycling route prototype.

This is the restored Stage 3.6 foundation (from `shade-commons-stage3.6-combined.zip`), cleaned of community contributions, tree reports, partner/pledge/sponsored placement, demo authentication, voice commands, `/sheet`, Resend email integration and personal email secrets. It is **not** the v2.1.0 relief-allocation product.

## Shade comparison status (important)

**Shade comparison unavailable — insufficient validated shade data.** Mapped OpenStreetMap objects are shown as *candidates*, not field-verified or time-specific shade. Routes and route alternatives compare ordinary distance and travel time only. There are no shade-exposure scores, lower-sun route rankings, departure-time shade comparisons, or tree-inclusive shade claims.

See `SHADE-ENGINE-SPIKE.md` for the exact ShadeMap licensing, technical and tree-shadow validation blockers.

## What's included

- Editorial landing page (`/`) and 2D full-screen discovery map (`/map`) using MapLibre GL 5.6.1 with OpenFreeMap Liberty, `pitch: 0`, `maxPitch: 0`, no 3D terrain/buildings.
- OpenStreetMap/Overpass discovery of mapped trees, woods, parks, gardens, green areas, public shelters, sheltered bus stops/platforms and covered walkways, with private/access-tag and education-campus exclusion where mapped.
- Browser GPS, one-time location, live location tracking ("Track me"), nearby candidate list and map layer filters.
- Search for places across India (Photon with Nominatim fallback), contextual region/POI search, Explore Places with multi-stop selection.
- Walking and cycling routing through Valhalla, with up to two best-effort provider-returned alternatives for direct 2-point routes, defensive normalization, backward-compatible top-level route fields plus `routes[]`, and no fabricated alternatives.
- Unified directions panel with close/reopen, real maneuver steps only (no invented guidance), optional read-aloud, and explicit shade-unavailable messaging.
- Regional current weather, expanded hourly series and timezone-aware 7-day daily forecast from Open-Meteo.
- Route comparison with the provider-returned fastest route clearly badged, distance/time and added travel time vs fastest for each alternative, and honest shade-unavailable messaging.
- Mapped shade candidates and potential public rest points separated by role (`Mapped Shade Candidate` vs `Potential Rest Point`) with OSM-tag-based access labels (`Public access`, `Access unverified`, `Restricted access`); restricted locations are not recommended.
- Installable PWA shell (manifest + v6 service worker) with network-only `/api/` and no stale offline API data.
- Shared Node/Worker API contracts (`lib/contracts.js`, `lib/handlers.js`) plus `node:test` suite (17 tests).
- Localhost-only ShadeMap / MapLibre validation: standalone spike (`dev/shademap.html`, `dev/shademap-spike.js`) and real-map opt-in preview (`public/dev-shade.js`, `/map?shadeDev=1`). Both require the untracked localhost key and are inactive outside loopback or without the dev flag.

## Run locally on Windows

1. Install Node.js 20 or newer.
2. From this folder, run:

```bash
npm start
```

3. Open `http://localhost:3000` (or set `PORT`, e.g. `$env:PORT='3100'; npm start`), then **Explore the shade map**.
4. Click **My location**, allow browser location permission, zoom into a neighbourhood and use **Scan this area**.
5. Select a candidate for directions, or use **Plan a route** / **Explore places** to build walking or cycling journeys.
6. Localhost-only shade preview: with `SHADEMAP_API_KEY` in `.env.local`, open `http://localhost:3000/map?shadeDev=1` to overlay building/terrain shadows on the real map (no tree canopy; no route shade ranking).

Development with auto-restart: `npm run dev`. Tests: `npm test`.

## API endpoints

| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/health` | GET | Runtime health, feature list, explicit `shadeComparison.available: false` |
| `/api/shade?south=&west=&north=&east=` | GET | Mapped candidate objects for a bounded area (max 0.35 sq deg) |
| `/api/search?q=&kind=&lat=&lon=` | GET | Place / region / POI search (`kind`: `location`, `region`, `poi`) |
| `/api/reverse?lat=&lon=` | GET | Reverse geocode label for a coordinate pair |
| `/api/weather?lat=&lon=` | GET | Current conditions, hourly series, timezone-aware 7-day forecast |
| `/api/route` | POST | Walking/cycling route; `from`, `to`, optional `via` (≤3), `mode` (`pedestrian` or `bicycle`) |

Removed endpoints: `/api/contributions`, `/api/tree-report`, `/api/partners`, `/api/community` and `/sheet`. Unsupported travel modes (`auto`, `multimodal`) return HTTP 400. Upstream error bodies and secrets are never exposed; provider failures return generic 503/429 messages without leaking details. Cache keys include all request dimensions.

## Deployment

- **Node**: `render.yaml` defines a Render web service (`npm install`, `npm start`). Local server: `server.js`.
- **Cloudflare Workers**: `wrangler.toml` + `worker.js` with static assets in `public/`. Optional `OVERPASS_URL` / `VALHALLA_URL` overrides can be set in Cloudflare Dashboard (see `.env.example`). See `CLOUDFLARE_DEPLOY.md` and `DEPLOY_TO_HTTPS.md`.
- GPS and PWA installation require HTTPS (or `http://localhost` for development).

## Data and attribution

Map and mapped-object data: OpenStreetMap contributors (ODbL). Map style/tiles: OpenFreeMap. Geocoding: Photon with Nominatim fallback. Shade discovery: Overpass. Routing: Valhalla. Weather: Open-Meteo. These are independent public services and may rate-limit, change, or be unavailable; live provider availability has not been verified from the offline build environment.

## Limitations and next gate

- Live provider smoke checks passed for Overpass, Valhalla (including wrapped alternates and turn instructions), Photon/Nominatim and Open-Meteo; live headless-Chrome MapLibre GL 5.6.1 visual/UI smoke passed (destination search, walking/cycling routes and alternatives, directions close/reopen, GPS/Track Me, weather, rest-point labels, Explore Places, mobile layout, SW v6) with zero console errors.
- ShadeMap 0.68.2 + MapLibre 5.6.1 sampling is **VERIFIED on localhost for building/terrain shadows only**, both in the standalone spike and on the real `/map?shadeDev=1` map (time-specific `setDate`, `isPositionInSun`/`isPositionInShade`, idle gating, viewport guard, ~180 ms median `setDate`+idle on software WebGL). Tree-canopy shadows are **NOT VERIFIED** (`canopySource` undocumented/unconfigured; above/below-canopy probe had 0 changed points), and production use is **BLOCKED** by localhost-only key terms and required paid licensing. See `SHADE-ENGINE-SPIKE.md`.
- The ShadeMap JWT is never committed: it lives in untracked `.env.local` and is served only by a localhost-only, `no-store`, non-production `/dev/shademap-key.js` route. Browser-side toolkit use requires the key in browser JS; env vars do not make it secret. Do not deploy the localhost key.
- OSM candidate coverage varies and is not field-verified; campus/private filtering is best-effort.
- Routes are ordinary street-network estimates, not safety assurance or shade optimization. Do not enable shade scoring, lower-sun rankings or tree-inclusive shade claims until the licensing and tree-canopy gate is cleared.
