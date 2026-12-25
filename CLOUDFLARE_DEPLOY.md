# Shade Commons — Cloudflare Workers deployment variant

`worker.js` plus `wrangler.toml` serve `public/` static assets and handle `/api/*` with the same shared API contracts (`lib/contracts.js`, `lib/handlers.js`) as the local Node server `server.js`.

## Cloudflare dashboard settings

- Repository root directory: leave blank if files are at the repository root.
- Build command: leave blank.
- Deploy command: `npx wrangler deploy`
- Preview command: leave blank / disable preview builds for initial deployment.

Cloudflare uses `wrangler.toml` and `public/`. `/` maps to `index.html`, `/map` maps to `map.html`, and `/api/*` is handled by `worker.js`.

## Optional variables

No email or notification secrets are used. Optional `OVERPASS_URL` and `VALHALLA_URL` overrides may be configured as Cloudflare Worker variables (see `.env.example`). Never commit real keys or personal addresses.

## Prototype limitations

- Rate limits and short-lived response caches live in Worker isolate memory and can disappear between restarts; they are not shared across instances.
- Public Overpass, Valhalla, Photon, Nominatim and Open-Meteo services can rate-limit or fail; failures return generic errors with no leaked upstream details.
- Shade candidates are mapped OSM objects, not verified shade. Routes are not sun-shadow optimized; **shade comparison is unavailable — insufficient validated shade data**.
- ShadeMap 0.68.2 browser integration with MapLibre 5.6.1 is verified on localhost for building/terrain shadows only; tree-canopy shadows are unverified and production/custom-domain use requires `api@shademap.app` whitelisting plus a paid license (`SHADE-ENGINE-SPIKE.md`). `public/dev-shade.js` is inert on deployed domains (requires localhost, `?shadeDev=1`, and `/dev/shademap-key.js`, which the Worker does not serve). Never deploy the localhost-only ShadeMap key; browser-side toolkit use requires the key in browser JS, so env vars do not make it secret.

## Local test

Run `npm test` for contract/API tests, then `npm start` and check `/api/health`, `/`, `/map`, `/api/weather`, `/api/shade`, `/api/search`, `/api/reverse` and `/api/route`. After deploying the Worker, repeat those smoke checks on the deployed HTTPS URL. External provider availability must be verified in an internet-connected environment.
