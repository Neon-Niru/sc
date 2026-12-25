const CACHE='shade-commons-shell-v8';
const CORE=['/','/index.html','/map','/map.html','/styles.css','/app.js','/shade-engine.js','/manifest.webmanifest','/icon.svg'];

self.addEventListener('install',event=>event.waitUntil(
 caches.open(CACHE).then(cache=>cache.addAll(CORE)).then(()=>self.skipWaiting())
));

// Remove older cache versions so stale API/shape responses cannot survive offline.
self.addEventListener('activate',event=>event.waitUntil(
 caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())
));

self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);
 // /api/ is network-only: never cached, never given an HTML fallback.
 if(url.pathname.startsWith('/api/'))return;
 // POST (and any non-GET or cross-origin request) is never cached.
 if(req.method!=='GET'||url.origin!==self.location.origin)return;
 event.respondWith(
  fetch(req).then(response=>{
   if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(req,copy))}
   return response;
  }).catch(()=>caches.match(req).then(cached=>{
   // Only the exact pre-cached app shell may load offline. No HTML fallback
   // and no cached API data: offline state is shown clearly by the browser.
   if(cached&&(req.mode!=='navigate'||CORE.includes(url.pathname)))return cached;
   return Response.error();
  }))
 );
});
