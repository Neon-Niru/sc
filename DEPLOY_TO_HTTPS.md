# Deploy Shade Commons to HTTPS with Render

1. Extract this folder on your computer.
2. Create a GitHub repository and upload the *contents* of this folder to the repository root (keep `package.json`, `server.js`, `render.yaml`, `lib/`, `public/` at the top level).
3. In Render, choose **New → Blueprint** and connect that repository. Render reads `render.yaml` and creates the Node web service. If using **New → Web Service** instead, use build command `npm install` and start command `npm start`.
4. Wait for deployment and open the `https://...onrender.com` URL assigned by Render.
5. Check `https://YOUR-RENDER-HOST/api/health` and confirm `ok: true` and `shadeComparison.available: false`.
6. Open the site on a phone. Allow location only when you want nearby mapped candidates and regional weather.

Render supplies HTTPS automatically. Use the HTTPS address, not plain HTTP, for GPS and PWA installation (localhost is treated as secure for development).

## Important prototype limits

- Weather is sourced from Open-Meteo: regional current conditions, hourly series and a 7-day forecast in local time, not a temperature reading under a particular tree.
- Routes are ordinary walking/cycling estimates via Valhalla, with best-effort distance/time alternatives for direct 2-point journeys. They are not physically modelled against sun angle, tree-canopy geometry or building shadows.
- **Shade comparison unavailable — insufficient validated shade data.** Mapped OSM candidates are not field-verified shade measurements. ShadeMap localhost browser verification covered building/terrain shadows only; tree-canopy shadows and production licensing remain blocked. Never deploy the localhost-only ShadeMap key (browser-side toolkit requires it in browser JS, so env vars do not make it secret). See `SHADE-ENGINE-SPIKE.md`.
- School/private-campus filtering relies on OpenStreetMap access tags and mapped education boundaries; it cannot guarantee every restricted site is identified.
- Public third-party providers can rate-limit or be unavailable; the service worker caches only the static app shell and never caches `/api/` or POST requests.

## Later: Android / iOS packaging

The project is a web app/PWA foundation. After HTTPS deployment and testing, package it with Capacitor. Android builds require Android Studio. iOS builds require a Mac with Xcode and Apple Developer enrolment. See https://capacitorjs.com/docs/getting-started. Any ShadeMap use in a packaged app requires separate whitelisting and a paid license (`SHADE-ENGINE-SPIKE.md`).
