const INDIA={center:[78.9629,22.5937],zoom:4.65};
const SHADE_UNAVAILABLE='Shade comparison unavailable — insufficient validated shade data.';
const SHADE_UNAVAILABLE_UI='Shade comparison is currently unavailable. Route times and mapped places are still available.';
const MODE_LABELS={pedestrian:'Walking',bicycle:'Cycling'};
const $=id=>document.getElementById(id);
const cats={tree:'Tree',park:'Park',garden:'Garden',green_area:'Green area',shelter:'Public shelter',bench:'Public bench',bus_shelter:'Bus shelter',covered_walkway:'Covered walkway'};
const colors={tree:'#55a86a',park:'#71b982',garden:'#71b982',green_area:'#398a58',shelter:'#d5a34f',bench:'#c98b3f',bus_shelter:'#568fca',covered_walkway:'#aa7bc5'};
const accessText=a=>a==='public'?'Public access':a==='restricted'?'Restricted access':'Access unverified';
const roleText=item=>item.role==='rest_point'?'Potential Rest Point':'Mapped Shade Candidate';
let map=null,markers=new Map(),routeEndpointMarkers=[],allItems=[],userLocation=null,userMarker=null,selectedPlace=null,accuracy=null,watchId=null,routeBusy=false,activeRoute=null,searchTimer=null,searchController=null,scanTimer=null,scanController=null,searchResults=[],restroomItems=[],restroomMarkers=[];

const say=(message)=>{if(!('speechSynthesis'in window)){toast('Voice output is not supported in this browser.');return}speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(message);u.lang='en-IN';u.rate=.94;speechSynthesis.speak(u)};
function toast(message){const el=$('toast');el.textContent=message;el.classList.remove('hidden');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.add('hidden'),4200)}
const prefersReducedMotion=()=>!!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const DOT_STATES=['.','..','...'];
const dotTimers=new WeakMap();
function clearDots(el){if(!el)return;const t=dotTimers.get(el);if(t){clearInterval(t);dotTimers.delete(el)}}
function setDots(el,text,active=true){
 if(!el)return;clearDots(el);
 if(text===undefined||text===null){el.textContent='';return}
 if(!active){el.textContent=text;return}
 if(prefersReducedMotion()){el.textContent=text+'...';return}
 let i=0;el.textContent=text+DOT_STATES[i];
 const timer=setInterval(()=>{i=(i+1)%DOT_STATES.length;el.textContent=text+DOT_STATES[i]},420);
 dotTimers.set(el,timer);
}
function loading(on,label='Checking mapped shade candidates…'){$('loading').classList.toggle('hidden',!on);const el=$('loadingText');if(on)setDots(el,String(label).replace(/(?:\.{1,3}|…)$/,''),true);else clearDots(el)}
function formatLocality(label){const parts=String(label||'').split(',').map(x=>x.trim()).filter(x=>x&&!/^\d+$/.test(x)&&!/^india$/i.test(x));return parts.slice(0,2).join(', ')||''}
let localityTimer=null,localityController=null;
function updateLocality(){
 if(!map)return;clearTimeout(localityTimer);
 localityTimer=setTimeout(async()=>{
  if(!navigator.onLine)return;
  if(localityController)localityController.abort();localityController=new AbortController();
  const c=map.getCenter();
  try{const d=await api(`/api/reverse?lat=${c.lat}&lon=${c.lng}`,{signal:localityController.signal});const name=formatLocality(d.label);if(name){const el=$('areaLabel');if(el)el.textContent=name}}
  catch(e){if(e.name!=='AbortError'){const el=$('areaLabel');if(el)el.textContent=el.textContent==='Explore India'?'Locality unavailable':el.textContent}}
 },700);
}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
async function api(url,options={}){const r=await fetch(url,options);let d={};try{d=await r.json()}catch{}if(!r.ok)throw new Error(d.error||`Request failed (${r.status})`);return d}
function updateNetStatus(){const el=$('netText');if(el)el.textContent=navigator.onLine?'Connected · Live data':'Offline · Map and API services require a connection'}
window.addEventListener('online',updateNetStatus);window.addEventListener('offline',updateNetStatus);

function showApp(){const welcome=$('welcome');if(welcome)welcome.classList.add('hidden');const shell=$('appShell');if(shell){shell.classList.remove('hidden');requestAnimationFrame(()=>requestAnimationFrame(()=>shell.classList.add('header-hidden')))}if(!map){try{if(!window.maplibregl)throw new Error('Map library did not load. Check your internet connection and refresh.');initMap();setTimeout(()=>map&&map.resize(),150)}catch(e){console.error(e);toast(e.message)}}else setTimeout(()=>map.resize(),150);updateNetStatus()}
function showWelcome(){stopTracking();location.href='/'}

function parseShareQuery(){const p=new URLSearchParams(location.search);if(!p.has('lat')||!p.has('lon'))return null;const lat=Number(p.get('lat')),lon=Number(p.get('lon')),z=Number(p.get('z'));if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180)return null;return {lat,lon,zoom:Number.isFinite(z)?Math.min(20,Math.max(2,z)):12}}
function updateTiltButton(targetOn){
 const btn=$('floatTilt');if(!btn||!map)return;
 const on=targetOn===undefined?(map.getPitch()||0)>5:!!targetOn;
 btn.classList.toggle('active',on);btn.setAttribute('aria-pressed',String(on));
 const icon=$('floatTiltIcon');if(icon)icon.textContent=on?'3D':'2D';
 const label=$('floatTiltLabel');if(label)label.textContent=on?'3D view':'2D view';
}
function initMap(){
 const shared=parseShareQuery();
 map=new maplibregl.Map({container:'map',style:'https://tiles.openfreemap.org/styles/liberty',center:shared?[shared.lon,shared.lat]:INDIA.center,zoom:shared?shared.zoom:INDIA.zoom,pitch:50,bearing:-18,maxPitch:60,antialias:true});
 map.addControl(new maplibregl.ScaleControl({maxWidth:100,unit:'metric'}),'bottom-left');
 map.on('load',()=>{
  try{window.ShadeCommonsShade?.attach(map)}catch(e){console.warn('Sun overlay unavailable',e)}
  map.addSource('shade-route',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
  map.addLayer({id:'shade-route-casing',type:'line',source:'shade-route',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#ffffff','line-width':9,'line-opacity':.9}});
  map.addLayer({id:'shade-route-line',type:'line',source:'shade-route',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#28784b','line-width':5}});
  map.addSource('selected-place',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
  map.addLayer({id:'selected-place-halo',type:'circle',source:'selected-place',paint:{'circle-radius':21,'circle-color':'#2875d5','circle-opacity':0.2,'circle-stroke-width':1,'circle-stroke-color':'#ffffff','circle-stroke-opacity':0.8}});
  map.addLayer({id:'selected-place-core',type:'circle',source:'selected-place',paint:{'circle-radius':10,'circle-color':'#246bd1','circle-stroke-width':4,'circle-stroke-color':'#ffffff'}});
  if(selectedPlace)updateSelectedPlace();
  map.on('moveend',()=>{const c=map.getCenter();$('coordLabel').textContent=`${c.lat.toFixed(4)}, ${c.lng.toFixed(4)} · zoom ${map.getZoom().toFixed(1)}`;updateTiltButton();updateSheetLink();updateLocality();scheduleScan()});
  updateLocality();
  map.on('error',e=>console.warn('Map style/tile issue',e.error||e));
  const c0=map.getCenter();$('coordLabel').textContent=`${c0.lat.toFixed(4)}, ${c0.lng.toFixed(4)} · zoom ${map.getZoom().toFixed(1)}`;
  updateSheetLink();
  updateTiltButton();
  scan();
 });
}
const resetBtn=$('resetBtn');if(resetBtn)resetBtn.onclick=()=>{if(!map)return;if(userLocation){map.flyTo({center:[userLocation.lon,userLocation.lat],zoom:14,pitch:50,bearing:-15,duration:900})}else{map.flyTo({center:INDIA.center,zoom:INDIA.zoom,pitch:50,bearing:-18,duration:900})}};$('scanBtn')?.addEventListener('click',()=>runScan(true));

const explorePanel=$('explorePanel');
function setSidebarCollapsed(collapsed){explorePanel.classList.toggle('is-collapsed',collapsed);$('appShell').classList.toggle('sidebar-collapsed',collapsed);$('sidebarToggle')?.setAttribute('aria-expanded',String(!collapsed));$('mobileMenuBtn')?.setAttribute('aria-expanded',String(!collapsed));localStorage.setItem('shadeSidebarCollapsed',collapsed?'1':'0');setTimeout(()=>map&&map.resize(),220)}
$('sidebarToggle').onclick=()=>setSidebarCollapsed(true);setSidebarCollapsed(true);
function enabled(cat){return [...document.querySelectorAll('[data-cat]')].find(x=>x.dataset.cat===cat)?.checked!==false}document.querySelectorAll('[data-cat]').forEach(x=>x.addEventListener('change',()=>renderMarkers()));
function markerElement(item){const el=document.createElement('button');el.className='shade-marker';el.type='button';el.style.setProperty('--marker',colors[item.category]||'#55a86a');const symbols={tree:'🌳',park:'🌿',garden:'🌷',green_area:'🌲',shelter:'🏛️',bench:'🪑',bus_shelter:'🚏',covered_walkway:'🚶'};el.setAttribute('aria-label',`${roleText(item)} · ${accessText(item.access)}: ${cats[item.category]||'Shade candidate'} ${item.name||''}`.trim());el.innerHTML=`<span>${symbols[item.category]||'🌳'}</span>`;el.onclick=()=>openItem(item);return el}
function renderMarkers(){for(const m of markers.values())m.remove();markers.clear();for(const item of allItems){if(item.access==='restricted'||!enabled(item.category))continue;const el=markerElement(item);const marker=new maplibregl.Marker({element:el,anchor:'center'}).setLngLat([item.lon,item.lat]).addTo(map);markers.set(item.id,marker)}$('countStat').textContent=`${markers.size} FOUND`}
function merge(items){const dict=new Map(allItems.map(x=>[x.id,x]));items.forEach(x=>dict.set(x.id,x));allItems=[...dict.values()];renderMarkers();updateNearby()}
function km(a,b,c,d){const R=6371,p=Math.PI/180,x=(c-a)*p,y=(d-b)*p,q=Math.sin(x/2)**2+Math.cos(a*p)*Math.cos(c*p)*Math.sin(y/2)**2;return R*2*Math.atan2(Math.sqrt(q),Math.sqrt(1-q))}
function distance(n){return Number.isFinite(n)?n<1?`${Math.round(n*1000)} m`:`${n.toFixed(1)} km`:'—'}
function duration(s){if(!Number.isFinite(s))return'—';const m=Math.max(1,Math.round(s/60));return m<60?`${m} min`:`${Math.floor(m/60)}h ${m%60}m`}
function updateNearby(){if(!userLocation){$('nearbyList').textContent='Use My location to see the closest mapped candidates.';return}const list=allItems.filter(x=>x.access!=='restricted').map(x=>({...x,d:km(userLocation.lat,userLocation.lon,x.lat,x.lon)})).sort((a,b)=>a.d-b.d).slice(0,6);if(!list.length){$('nearbyList').textContent='No mapped candidates loaded yet. Scan this area.';return}$('nearbyList').innerHTML=list.map(x=>`<div class="near-item"><div><strong>${esc(x.name||cats[x.category]||'Shade candidate')}</strong><small>${esc(roleText(x))} · ${esc(cats[x.category]||x.category)} · ${esc(accessText(x.access))} · ${distance(x.d)}</small></div><div class="near-actions"><button data-walk="${esc(x.id)}">Walk ↗</button></div></div>`).join('');$('nearbyList').querySelectorAll('[data-walk]').forEach(b=>b.onclick=()=>routeToItem(b.dataset.walk))}
async function runScan(showView=true){if(showView)window.__shadeOpenView?.('scanView');const st=$('scanStatus');if(st)setDots(st,'Scanning',true);$('scanFindNearest')?.classList.add('hidden');await scan()}
async function scan(){if(!map||!navigator.onLine){toast('Shade scanning needs an internet connection.');return}if(scanController)scanController.abort();scanController=new AbortController();const b=map.getBounds();const area=(b.getNorth()-b.getSouth())*(b.getEast()-b.getWest());if(area>.35){toast('Zoom in to a neighbourhood before scanning.');return}const statusEl=$('scanStatus');if(statusEl)setDots(statusEl,'Scanning',true);$('scanFindNearest')?.classList.add('hidden');loading(true,'Scanning');try{const p=new URLSearchParams({south:b.getSouth(),west:b.getWest(),north:b.getNorth(),east:b.getEast()});const d=await api('/api/shade?'+p,{signal:scanController.signal});const found=d.items||[];if(found.length){allItems=found;renderMarkers();updateNearby()}if($('restroomLayer')?.checked)loadRestrooms(false).catch(()=>{});if(!found.length)toast('No shade-related objects are mapped in this area yet. This is a data-coverage gap, not proof that shade is absent.');else toast(`${found.length} mapped candidate${found.length===1?'':'s'} found. These are not field-verified.`);await renderScanSummary()}catch(e){if(e.name!=='AbortError'){toast(e.message);if(statusEl){clearDots(statusEl);statusEl.textContent='Scan unavailable right now.'}}}finally{loading(false)}}
async function renderScanSummary(){
 const statusEl=$('scanStatus');if(statusEl){clearDots(statusEl);statusEl.textContent='Scan complete.'}
 const box=$('scanSummary');if(!box)return;
 const count=cat=>allItems.filter(x=>x.category===cat).length;
 // Partner count is not polled on /map; partner enquiries live on the homepage.
 const partners=0;
 const rows=[['Trees',count('tree')],['Parks',count('park')],['Gardens',count('garden')],['Shelters',count('shelter')],['Bus shelters',count('bus_shelter')],['Walkways',count('covered_walkway')],['Clinics',count('clinic')],['Partners',partners],['Restrooms',restroomItems.length]];
 box.innerHTML=`<div class="block-heading">AREA SUMMARY <span>${allItems.length} MAPPED</span></div><div class="scan-counts">${rows.map(([label,n])=>`<div class="scan-count"><b>${n}</b><small>${label}</small></div>`).join('')}</div>`;
 $('scanFindNearest')?.classList.remove('hidden');
}
$('scanFindNearest')?.addEventListener('click',()=>{if(!map)return;window.__shadeOpenView?.('bestView');closestCandidate().catch(()=>{})});
function scheduleScan(){clearTimeout(scanTimer);scanTimer=setTimeout(scan,900)}
function updateSheetLink(){const link=$('sheetLink');if(!link||!map)return;const b=map.getBounds();link.href=`/sheet?bbox=${b.getSouth().toFixed(4)},${b.getWest().toFixed(4)},${b.getNorth().toFixed(4)},${b.getEast().toFixed(4)}`}
function renderSuggestions(items){searchResults=items||[];const box=$('suggestions');clearDots(box.querySelector('.suggestion-status'));box.innerHTML=searchResults.map((x,i)=>`<button type="button" class="suggestion" data-i="${i}"><b>${esc(x.name||'Unnamed place')}</b><small>${esc(x.label||x.type||'Place')}</small></button>`).join('');box.classList.toggle('hidden',!searchResults.length)}
async function fetchSuggestions(q){if(searchController)searchController.abort();searchController=new AbortController();try{const d=await api('/api/search?q='+encodeURIComponent(q),{signal:searchController.signal});renderSuggestions(d.items||[])}catch(e){if(e.name!=='AbortError'){renderSuggestions([]);toast(e.message)}}}
function updateSelectedPlace(){if(!map||!map.getSource('selected-place'))return;const features=selectedPlace?[{type:'Feature',geometry:{type:'Point',coordinates:[selectedPlace.lon,selectedPlace.lat]},properties:{name:selectedPlace.name||'Selected place'}}]:[];map.getSource('selected-place').setData({type:'FeatureCollection',features})}
function choosePlace(x){if(!map||!Number.isFinite(Number(x.lat))||!Number.isFinite(Number(x.lon)))return;selectedPlace={lat:Number(x.lat),lon:Number(x.lon),name:x.name||x.label||'Selected place'};updateSelectedPlace();map.flyTo({center:[selectedPlace.lon,selectedPlace.lat],zoom:16,pitch:0,duration:1200});$('search').value=x.label||x.name||'';$('areaLabel').textContent=x.name||'Selected place';$('suggestions').classList.add('hidden');toast(`Showing ${x.name||'selected place'} on the map.`);setTimeout(scan,1450)}
$('suggestions').addEventListener('click',e=>{const button=e.target.closest('[data-i]');if(button)choosePlace(searchResults[Number(button.dataset.i)])});
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);const q=$('search').value.trim();searchResults=[];selectedPlace=null;updateSelectedPlace();if(q.length<3){$('suggestions').classList.add('hidden');return}$('suggestions').innerHTML='<div class="suggestion suggestion-status"></div>';$('suggestions').classList.remove('hidden');setDots($('suggestions').querySelector('.suggestion-status'),'Searching places',true);searchTimer=setTimeout(()=>fetchSuggestions(q),750)});
async function searchPlace(q){q=q.trim();if(q.length<2)return;clearTimeout(searchTimer);if(searchResults.length&&$('suggestions').classList.contains('hidden')===false){choosePlace(searchResults[0]);return}loading(true,'Finding that place…');try{const d=await api('/api/search?q='+encodeURIComponent(q));if(!d.items?.length){toast('No matching place found. Try a more specific name.');return}renderSuggestions(d.items);$('suggestions').classList.remove('hidden');if(d.items.length===1)choosePlace(d.items[0]);else toast('Choose the correct place from the suggestions.')}catch(e){toast(e.message)}finally{loading(false)}}
$('search').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();if(searchResults.length)choosePlace(searchResults[0]);else searchPlace($('search').value)}};
$('searchBtn').onclick=()=>searchPlace($('search').value);
document.addEventListener('click',e=>{if(!e.target.closest('.header-search'))$('suggestions').classList.add('hidden')});
function drawUser(){if(!userLocation)return;const coords=[userLocation.lon,userLocation.lat];if(userMarker)userMarker.remove();const el=document.createElement('div');el.className='user-location-dot';userMarker=new maplibregl.Marker({element:el}).setLngLat(coords).addTo(map);if(accuracy){accuracy.remove();accuracy=null}const acc=Number(userLocation.accuracy);if(!Number.isFinite(acc)||acc<=0||!map)return;const accEl=document.createElement('div');accEl.className='user-location-accuracy';const metersPerPx=156543.03392*Math.cos(userLocation.lat*Math.PI/180)/Math.pow(2,map.getZoom());const radius=Math.min(320,Math.max(18,acc/Math.max(metersPerPx,1e-6)));accEl.style.width=`${radius*2}px`;accEl.style.height=`${radius*2}px`;accuracy=new maplibregl.Marker({element:accEl,anchor:'center'}).setLngLat(coords).addTo(map)}
function locate(){return new Promise((resolve,reject)=>{if(!navigator.geolocation){toast('This browser does not support location services.');reject(Error('No geolocation'));return}loading(true,'Requesting your location…');navigator.geolocation.getCurrentPosition(async p=>{userLocation={lat:p.coords.latitude,lon:p.coords.longitude,accuracy:p.coords.accuracy};drawUser();map.flyTo({center:[userLocation.lon,userLocation.lat],zoom:16,pitch:0,duration:1100});updateNearby();try{const d=await api(`/api/reverse?lat=${userLocation.lat}&lon=${userLocation.lon}`);$('areaLabel').textContent=formatLocality(d.label)||'Your location'}catch{$('areaLabel').textContent='Your location'}loading(false);toast(`Location found with approximately ${Math.round(userLocation.accuracy)} m accuracy.`);setTimeout(scan,1300);loadWeather();resolve(userLocation)},e=>{loading(false);const msg=e.code===1?'Location permission was denied. Enable it in your browser settings.':e.code===3?'Location request timed out. Try again in an open area.':'Could not determine your location. Check GPS and browser permissions.';toast(msg);reject(e)},{enableHighAccuracy:true,timeout:18000,maximumAge:8000})})}
$('locateBtn')?.addEventListener('click',()=>locate().catch(()=>{}));$('trackBtn')?.addEventListener('click',track);
function stopTracking(){if(watchId!==null){navigator.geolocation.clearWatch(watchId);watchId=null}const btn=$('floatLocate');if(btn){btn.classList.remove('active');btn.setAttribute('aria-pressed','false');btn.setAttribute('title','My location / track')}}
function track(){if(watchId!==null){stopTracking();toast('Live location tracking stopped.');return}if(!navigator.geolocation){toast('Location tracking is not supported.');return}if(!userLocation)locate().catch(()=>{});try{watchId=navigator.geolocation.watchPosition(p=>{const old=userLocation;userLocation={lat:p.coords.latitude,lon:p.coords.longitude,accuracy:p.coords.accuracy};drawUser();updateNearby();if(!old||km(old.lat,old.lon,userLocation.lat,userLocation.lon)>.08){map.easeTo({center:[userLocation.lon,userLocation.lat],duration:700});scheduleScan()}},()=>{stopTracking();toast('Live location update failed. Check GPS permission.')},{enableHighAccuracy:true,maximumAge:4000,timeout:16000});const btn=$('floatLocate');if(btn){btn.classList.add('active');btn.setAttribute('aria-pressed','true');btn.setAttribute('title','Stop tracking')}toast('Live location tracking is on. Keep this page open while walking.')}catch(e){stopTracking();toast('Could not start location tracking. Check browser permissions.')}}
window.addEventListener('pagehide',stopTracking);
function openItem(item){const d=userLocation?km(userLocation.lat,userLocation.lon,item.lat,item.lon):null;const restricted=item.access==='restricted';const html=`<div class="section-kicker">${esc(roleText(item).toUpperCase())}</div><h3>${esc(item.name||cats[item.category]||'Shade candidate')}</h3><p>${esc(cats[item.category]||item.category)} · ${esc(accessText(item.access))}${d!==null?' · '+distance(d)+' straight-line distance':''}</p><p class="modal-note">${restricted?'Access appears restricted in OpenStreetMap tags, so this location is not recommended as a public stop.':'Mapped from OpenStreetMap; not field-verified for usable shade, seating, opening hours or accessibility.'} ${esc(SHADE_UNAVAILABLE_UI)}</p>${restricted?'':'<button class="modal-submit" id="popupWalk">Get directions ↗</button>'}`;showModal(html);if(!restricted)$('popupWalk').onclick=()=>{closeModal();routeToItem(item.id)}}
function closeModal(){$('modal').classList.add('hidden')}
function showModal(html){$('modalContent').innerHTML=html;$('modal').classList.remove('hidden')}
$('closeModal').onclick=closeModal;$('modal').addEventListener('click',e=>{if(e.target===$('modal'))closeModal()});
function decodePolyline(str,precision=6){let i=0,lat=0,lon=0,out=[];while(i<str.length){let b,shift=0,result=0;do{b=str.charCodeAt(i++)-63;result|=(b&31)<<shift;shift+=5}while(b>=32);lat+=result&1?~(result>>1):result>>1;shift=0;result=0;do{b=str.charCodeAt(i++)-63;result|=(b&31)<<shift;shift+=5}while(b>=32);lon+=result&1?~(result>>1):result>>1;out.push([lon/10**precision,lat/10**precision])}return out}
function clearRouteEndpointMarkers(){routeEndpointMarkers.forEach(m=>m.remove());routeEndpointMarkers=[]}
function addRouteEndpoint(point,label,kind){const el=document.createElement('div');el.className=`route-endpoint route-endpoint-${kind}`;el.textContent=label;el.setAttribute('aria-label',kind==='start'?'Route start':'Route destination');const marker=new maplibregl.Marker({element:el,anchor:'bottom'}).setLngLat([+point.lon,+point.lat]).addTo(map);routeEndpointMarkers.push(marker)}
function drawRouteGeometry(coords,start,end,maxZoom=17){
 const line={type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'LineString',coordinates:coords},properties:{}}]};
 map.getSource('shade-route').setData(line);
 clearRouteEndpointMarkers();
 if(start)addRouteEndpoint(start,'A','start');
 if(end)addRouteEndpoint(end,'B','end');
 const bounds=new maplibregl.LngLatBounds();coords.forEach(c=>bounds.extend(c));
 map.fitBounds(bounds,{padding:{top:70,bottom:70,left:55,right:55},maxZoom,duration:850});
 return bounds;
}
function renderDirections(){
 if(!activeRoute)return;
 const r=activeRoute.routes[activeRoute.selectedIndex]||activeRoute.routes[0];
 const steps=Array.isArray(r.steps)?r.steps.filter(x=>typeof x==='string'&&x.trim()):[];
 $('routeTitle').textContent=activeRoute.title;
 $('routeMeta').textContent=`${distance(r.distanceKm)} · approximately ${duration(r.durationSec)} · ${activeRoute.modeName} · ${activeRoute.subtitle||''}`.trim();
 $('routeSteps').innerHTML=steps.length?steps.map((x,i)=>`<div class="route-step"><b>${i+1}.</b> ${esc(x)}</div>`).join(''):'<div class="route-step route-no-steps"><strong>Step-by-step directions unavailable</strong><br>The routing service returned a route line but no turn instructions. You can still view the route on the map; detailed navigation is not available for this journey.</div>';
 $('routeQuality').textContent=`${SHADE_UNAVAILABLE_UI} ${activeRoute.routeNote||'Routes follow mapped streets where available. Mapped shade candidates are not field-verified measurements.'}`;
 const altBox=$('routeAlternatives');
 const routes=activeRoute.routes;
 const durations=routes.map(x=>Number(x.durationSec));
 const fastestIndex=durations.reduce((best,v,i)=>Number.isFinite(v)&&(!Number.isFinite(durations[best])||v<durations[best])?i:best,0);
 const fastestSec=durations[fastestIndex];
 if(routes.length>1){
  altBox.classList.remove('hidden');
  altBox.innerHTML='<div class="route-alt-heading">COMPARE ROUTES · TIME &amp; DISTANCE</div>'+routes.map((x,i)=>{
   const badge=i===fastestIndex?'<span class="route-alt-badge">FASTEST</span>':'';
   const label=i===fastestIndex?'Fastest route':`Alternative ${i}${i===0?' (primary)':''}`;
   const extra=Number.isFinite(fastestSec)&&Number.isFinite(x.durationSec)&&x.durationSec>fastestSec?`+${duration(x.durationSec-fastestSec)} vs fastest`:'No added travel time';
   const note=i===fastestIndex?'Shade exposure: unavailable':'Shade exposure: unavailable · '+extra;
   return `<button type="button" class="route-alt ${i===activeRoute.selectedIndex?'selected':''}" data-alt="${i}" aria-pressed="${i===activeRoute.selectedIndex}"><b>${badge}${label}</b><span>${distance(x.distanceKm)} · ${duration(x.durationSec)}</span><small class="route-alt-note">${esc(note)}</small></button>`;
  }).join('')+`<small class="weather-disclaimer">${esc(SHADE_UNAVAILABLE_UI)} Select any route to update the map and directions. The fastest route is never hidden or changed automatically.</small>`;
  altBox.querySelectorAll('[data-alt]').forEach(b=>b.onclick=()=>selectAlternative(Number(b.dataset.alt)));
 }else{altBox.classList.add('hidden');altBox.innerHTML=''}
 $('speakRoute').classList.toggle('hidden',!steps.length);
 $('speakRoute').onclick=()=>say(`${activeRoute.title}. ${steps.join('. ')}`);
}
function selectAlternative(index){
 if(!activeRoute||!activeRoute.routes[index])return;
 activeRoute.selectedIndex=index;
 const r=activeRoute.routes[index];
 const coords=decodePolyline(r.shape);
 if(coords.length>=2&&map?.getSource('shade-route'))drawRouteGeometry(coords,activeRoute.start,activeRoute.end,activeRoute.maxZoom||17);
 renderDirections();
 setTimeout(()=>map&&map.resize(),180);
}
function openDirections(d,title,subtitle,routeNote,mode,start,end){
 const routes=(Array.isArray(d.routes)&&d.routes.length)?d.routes:[d];
 activeRoute={title,subtitle:subtitle||'',routeNote:routeNote||'',modeName:MODE_LABELS[mode]||mode,routes,selectedIndex:0,start,end,maxZoom:17};
 renderDirections();
 $('routePanel').classList.remove('hidden');$('showRoutePanel').classList.add('hidden');$('appShell').classList.add('route-open');
 setTimeout(()=>{map&&map.resize()},180);
}
function hideDirections(){
 $('routePanel').classList.add('hidden');$('showRoutePanel').classList.remove('hidden');$('appShell').classList.remove('route-open');
 // Deliberately retain route geometry and endpoint markers on the map.
 setTimeout(()=>map&&map.resize(),180);
}
function showDirections(){if(!activeRoute)return;$('routePanel').classList.remove('hidden');$('showRoutePanel').classList.add('hidden');$('appShell').classList.add('route-open');setTimeout(()=>map&&map.resize(),180)}
$('closeRoute').onclick=hideDirections;$('showRoutePanel').onclick=showDirections;
async function routeToItem(id,precomputed){
 const item=allItems.find(x=>x.id===id);if(!item){toast('That candidate is no longer loaded. Scan this area again.');return}
 if(!userLocation){try{await locate()}catch{return}}
 if(routeBusy)return;routeBusy=true;
 const mode=$('travelMode')?.value||'pedestrian';
 loading(true,`Calculating ${MODE_LABELS[mode].toLowerCase()} directions…`);
 try{
  const d=precomputed||await api('/api/route',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:userLocation,to:{lat:item.lat,lon:item.lon},mode})});
  const coords=decodePolyline(d.shape);if(coords.length<2)throw new Error('The routing service returned an incomplete route.');
  const bounds=drawRouteGeometry(coords,userLocation,item,17);
  const summary=`${distance(d.distanceKm)} · approximately ${duration(d.durationSec)} · ${MODE_LABELS[mode]}`;
  openDirections(d,`To ${item.name||cats[item.category]||'mapped candidate'}`,summary,d.routeNote,mode,userLocation,item);
  setTimeout(()=>{map.resize();map.fitBounds(bounds,{padding:{top:70,bottom:70,left:55,right:55},maxZoom:17,duration:450})},190);
  toast(`${MODE_LABELS[mode]} route ready: ${distance(d.distanceKm)}, about ${duration(d.durationSec)}. ${SHADE_UNAVAILABLE}`);
 }catch(e){toast(e.message);$('routeWorkflowStatus').textContent='Route could not be calculated: '+e.message}
 finally{loading(false);routeBusy=false}
}
async function closestCandidate(){
 if(!userLocation){try{await locate()}catch{return}}
 const candidates=allItems.map(x=>({...x,d:km(userLocation.lat,userLocation.lon,x.lat,x.lon)})).sort((a,b)=>a.d-b.d).slice(0,5);
 const statusEl=$('bestStatus');
 if(!candidates.length){toast('No candidates loaded. Scan this area first.');if(statusEl){clearDots(statusEl);statusEl.textContent='No candidates loaded. Scan this area first.'}return}
 const summary=`<div class="shade-unavailable">ⓘ ${esc(SHADE_UNAVAILABLE)} Comparing walking/cycling travel time only.</div>`;
 $('bestShade').innerHTML=summary;const results=$('bestResults');if(results)results.innerHTML=summary;
 if(statusEl)setDots(statusEl,'Comparing nearby travel times',true);
 loading(true,'Comparing nearby travel times');
 let best=null;const mode=$('travelMode')?.value||'pedestrian';
 for(const item of candidates){
  try{const d=await api('/api/route',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:userLocation,to:{lat:item.lat,lon:item.lon},mode})});if(!best||d.durationSec<best.d.durationSec)best={item,d}}catch{}
 }
 loading(false);
 if(statusEl){clearDots(statusEl);statusEl.textContent='Best shade candidate selected.'}
 if(best){
  const card=`<div class="shade-unavailable">ⓘ ${esc(SHADE_UNAVAILABLE)}</div><div class="near-item"><div><strong>Closest candidate by travel time</strong><small>${esc(best.item.name||cats[best.item.category])} · ${distance(best.d.distanceKm)}</small></div><b>${duration(best.d.durationSec)}</b></div>`;
  $('bestShade').innerHTML=card;if(results)results.innerHTML=card;
  routeToItem(best.item.id,best.d);
 }else{toast('Travel-time comparison is unavailable right now.');routeToItem(candidates[0].id)}
}
$('bestBtn')?.addEventListener('click',closestCandidate);

// Weather: regional current conditions, expanded hourly series and 7-day daily forecast.
function weatherCodeLabel(code){const n=Number(code);if(n===0)return'Clear';if(n<=3)return'Partly cloudy';if(n<=48)return'Fog';if(n<=67)return'Rain';if(n<=77)return'Snow';if(n<=82)return'Showers';if(n<=99)return'Thunderstorm';return'—'}
async function loadWeather(){if(!userLocation){try{await locate()}catch{return}}const wc=$('weatherContent');setDots(wc,'Loading local weather and seven-day forecast',true);$('weatherHourly').innerHTML='';try{
 const d=await api(`/api/weather?lat=${userLocation.lat}&lon=${userLocation.lon}`);
 const w=d.current||{},daily=Array.isArray(d.daily)?d.daily:[],hourly=Array.isArray(d.hourly)?d.hourly:[];
 const days=daily.slice(0,7).map((day,i)=>{let label;try{label=i===0?'Today':new Date(`${day.date}T12:00:00`).toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'})}catch{label=day.date}return `<div class="forecast-row"><b>${esc(label)}</b><span>${day.temperatureMinC??'—'}° / ${day.temperatureMaxC??'—'}°C</span><span>☂ ${day.precipitationProbabilityMax??'—'}%</span><span>UV ${day.uvIndexMax??'—'}</span></div>`}).join('');
 const nextHours=hourly.slice(0,12).map(h=>`<div class="forecast-row"><b>${esc(String(h.time||'').slice(11,16)||'—')}</b><span>${h.temperatureC??'—'}°C</span><span>${esc(weatherCodeLabel(h.weatherCode))}</span><span>☂ ${h.precipitationProbability??'—'}%</span></div>`).join('');
 const hc=d.heatContext;if(hc&&$('heatContext'))$('heatContext').innerHTML=`<b>${esc(hc.label||'Outdoor heat context')}</b>${esc(hc.advice||'')}<br><small>${esc(hc.note||'')}</small>`;
 clearDots($('weatherContent'));
 $('weatherContent').innerHTML=`<div class="weather-main"><b>${w.temperatureC??'—'}°C</b><span>Feels like ${w.feelsLikeC??'—'}°C</span></div><div class="weather-metrics"><span>💧 ${w.humidity??'—'}% humidity</span><span>🌬 ${w.windKmh??'—'} km/h wind</span><span>☀ UV ${w.uvIndex??'—'}</span></div><small class="weather-disclaimer">Regional forecast · Local timezone ${esc(d.timezone||'auto')} · Not a measurement beneath a tree canopy.</small><div class="weather-advice">${(Number(w.uvIndex)>=8||Number(w.feelsLikeC)>=38)?'High heat / UV context: consider covered streets and mapped rest stops.':'Check local conditions as you travel; shade and surface temperatures can vary block by block.'}</div>`;
 $('weatherHourly').innerHTML=(nextHours?`<div class="forecast-heading">NEXT 12 HOURS</div>${nextHours}`:'')+(days?`<div class="forecast-heading">7-DAY FORECAST</div>${days}`:'<div class="forecast-row">Seven-day forecast data is unavailable right now.</div>');
 $('weatherUpdated').textContent='JUST UPDATED';
}catch(e){clearDots($('weatherContent'));$('weatherContent').textContent=e.message}}
$('weatherRefresh').onclick=loadWeather;

showApp();

if('serviceWorker' in navigator && location.protocol.startsWith('http')) window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(err=>console.warn('PWA service worker unavailable',err)));

// Partner pledge modal (in-memory /api/partners).
(()=>{
 const modal=$('partnerModal'),form=$('partnerForm'),status=$('partnerStatus');
 if(!modal||!form)return;
 const open=()=>{modal.classList.remove('hidden');if(status)status.textContent='';setTimeout(()=>$('partnerName')?.focus(),50)};
 const close=()=>modal.classList.add('hidden');
 $('partnerBtn')?.addEventListener('click',open);
 $('closePartner')?.addEventListener('click',close);
 modal.addEventListener('click',e=>{if(e.target===modal)close()});
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  const name=$('partnerName').value.trim();
  if(name.length<2){if(status)status.textContent='Enter a partner name (at least 2 characters).';return}
  const button=$('partnerSubmit');
  if(button)button.disabled=true;
  if(status)setDots(status,'Sending your enquiry',true);
  try{
   const r=await fetch('/api/partners',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,kind:$('partnerKind').value,pledge:$('partnerPledge').value.trim(),contact:$('partnerContact').value.trim()})});
   let d={};try{d=await r.json()}catch{}
   if(!r.ok)throw new Error(d.error||`Request failed (${r.status})`);
   if(status){clearDots(status);status.textContent=`Thank you. ${d.partner?.name||name} is recorded as partner #${d.total??''}.`}
   toast('Partner enquiry sent.');
   form.reset();
  }catch(err){if(status){clearDots(status);status.textContent=err.message}}
  finally{if(button)button.disabled=false}
 });
})();

// Stage 3.3 corrections: contextual place search, independent route/directions state,
// and distinct point-to-point vs multi-stop workflows.
(()=>{
 const side=$('sidebarMain');let from=null,to=null,region=null,places=[],chosen=[];
 const openPanel=()=>{const panel=$('explorePanel');if(!panel)return;if(window.matchMedia('(max-width: 600px)').matches){panel.classList.remove('is-collapsed');panel.classList.add('is-mobile-open');$('sidebarBackdrop')?.classList.remove('hidden');$('appShell')?.classList.remove('sidebar-collapsed')}else setSidebarCollapsed(false);setTimeout(()=>map&&map.resize(),260)};
 const setView=id=>{const main=id==='main'||id==='shadeView';side.classList.toggle('workflow-active',!main);document.querySelectorAll('.workflow-view').forEach(v=>v.classList.toggle('hidden',v.id!==id));document.querySelectorAll('.nav-item[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===id));openPanel();setTimeout(()=>map&&map.resize(),180)};
 window.__shadeOpenView=id=>setView(id);
 document.querySelectorAll('[data-back]').forEach(b=>b.addEventListener('click',()=>setView('main')));
 document.querySelectorAll('.nav-item[data-view]').forEach(b=>b.addEventListener('click',()=>{setView(b.dataset.view);if(b.dataset.view==='weatherView')loadWeather()}));
 document.querySelector('[data-action="filters"]')?.addEventListener('click',()=>{setView('shadeView');setTimeout(()=>$('layerBlock').scrollIntoView({behavior:'smooth',block:'center'}),100)});
 document.querySelector('[data-action="scan"]')?.addEventListener('click',()=>runScan(true));
 document.querySelector('[data-action="best"]')?.addEventListener('click',()=>{setView('bestView');closestCandidate().catch(()=>{})});
 const mapBias=()=>{if(userLocation)return {lat:userLocation.lat,lon:userLocation.lon};if(map&&map.getZoom()>=7){const c=map.getCenter();return {lat:c.lat,lon:c.lng}}return null};
 async function requestPlaceSearch(q,kind='location',context=null){
  const params=new URLSearchParams({q,kind});
  let bias=context||mapBias();
  if(!bias&&kind==='region')bias={lat:13.0827,lon:80.2707};
  if(bias){params.set('lat',bias.lat);params.set('lon',bias.lon)}
  return api('/api/search?'+params.toString());
 }
 function searchField(id,listId,onPick,options={}){
  const input=$(id),list=$(listId);let timer=null,controller=null;
  input.addEventListener('input',()=>{
   clearTimeout(timer);if(controller)controller.abort();
   if(id==='routeStart')from=null;if(id==='routeEnd')to=null;if(id==='exploreRegion'){region=null;$('exploreCategoryBlock').classList.add('hidden');$('exploreResults').innerHTML='';chosen=[];$('buildExploreRoute').disabled=true}
   const q=input.value.trim();clearDots(list.querySelector('.workflow-search-status'));list.innerHTML='';list.classList.remove('has-results');if(q.length<2)return;
   list.innerHTML='<div class="workflow-search-status"></div>';setDots(list.querySelector('.workflow-search-status'),'Searching relevant locations',true);
   timer=setTimeout(async()=>{controller=new AbortController();try{
    const context=options.context?options.context():null;
    const d=await requestPlaceSearch(options.query?options.query(q):q,options.kind||'location',context);
    if(!input.value.trim()||input.value.trim()!==q)return;
    clearDots(list.querySelector('.workflow-search-status'));list.innerHTML='';const items=(d.items||[]).slice(0,8);
    items.forEach(x=>{const b=document.createElement('button');b.type='button';b.className='workflow-suggestion';const title=document.createElement('strong'),sub=document.createElement('small');title.textContent=x.name||x.label||'Unnamed place';sub.textContent=x.label||x.type||'Location';b.append(title,sub);b.onclick=()=>{input.value=x.label||x.name||'';clearDots(list.querySelector('.workflow-search-status'));list.innerHTML='';list.classList.remove('has-results');onPick(x)};list.appendChild(b)});
    if(!items.length){list.innerHTML='<div class="workflow-search-status">No matching locations found. Try adding the nearby town or city.</div>';list.classList.add('has-results')}
    else list.classList.add('has-results');
   }catch(e){if(e.name!=='AbortError'){list.innerHTML=`<div class="workflow-search-status">Search unavailable: ${esc(e.message)}</div>`;list.classList.add('has-results')}}},300);
  });
  input.addEventListener('keydown',e=>{if(e.key==='Escape'){clearDots(list.querySelector('.workflow-search-status'));list.innerHTML='';list.classList.remove('has-results')}if(e.key==='Enter'){const first=list.querySelector('button');if(first){e.preventDefault();first.click()}}});
 }
 searchField('routeStart','routeStartSuggestions',x=>{from=x;$('routeWorkflowStatus').textContent=`Start: ${x.label||x.name||'Selected location'}. Choose a destination.`},{kind:'location'});
 searchField('routeEnd','routeEndSuggestions',x=>{to=x;$('routeWorkflowStatus').textContent=`Destination: ${x.label||x.name||'Selected location'}. Build your route when both points are selected.`},{kind:'location'});
 searchField('exploreRegion','exploreRegionSuggestions',x=>{region=x;$('exploreCategoryBlock').classList.remove('hidden');$('exploreResults').innerHTML='';chosen=[];$('buildExploreRoute').disabled=true;$('exploreSelected').textContent=`Selected area: ${x.label||x.name}. Choose categories to find places.`},{kind:'region'});
 $('buildRoute').onclick=async()=>{
  if(!from||!to){$('routeWorkflowStatus').textContent='Choose both the starting point and destination from the suggestions.';return}
  const buildButton=$('buildRoute');if(buildButton.disabled)return;buildButton.disabled=true;
  loading(true,'Calculating your route and directions…');$('routeWorkflowStatus').textContent='';
  try{
   const mode=$('routeMode').value,d=await api('/api/route',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:{lat:+from.lat,lon:+from.lon},to:{lat:+to.lat,lon:+to.lon},mode})});
   const coords=decodePolyline(d.shape);if(!coords.length)throw new Error('The routing service returned an empty route.');
   const start={lat:+from.lat,lon:+from.lon},end={lat:+to.lat,lon:+to.lon};
   const bounds=drawRouteGeometry(coords,start,end,16);
   const summary=`${distance(d.distanceKm)} · about ${duration(d.durationSec)} · ${MODE_LABELS[mode]}`;
   $('routeWorkflowStatus').textContent=`Route built: ${summary}. ${SHADE_UNAVAILABLE}`;
   openDirections(d,'Your route',summary,d.routeNote,mode,start,end);
   setTimeout(()=>{map.resize();map.fitBounds(bounds,{padding:{top:70,bottom:70,left:55,right:55},maxZoom:16,duration:450})},190);
  }catch(e){$('routeWorkflowStatus').textContent='Route could not be calculated: '+e.message}
  finally{loading(false);buildButton.disabled=false}
 };
 $('findExplorePlaces').onclick=async()=>{
  if(!region){$('exploreResults').textContent='Search for and select a city or region first.';return}
  const selectedCats=[...document.querySelectorAll('.category-options input:checked')].map(x=>x.value);
  if(!selectedCats.length){$('exploreResults').textContent='Choose at least one category.';return}
  loading(true,'Finding attractions in the selected area…');$('exploreResults').textContent='';
  try{
   places=[];const context={lat:+region.lat,lon:+region.lon};
   for(const c of selectedCats){const d=await requestPlaceSearch(`${c} near ${region.name||region.label} ${region.label||''}`,'poi',context);for(const x of d.items||[])if(!places.some(y=>Math.abs(+y.lat-(+x.lat))<0.00001&&Math.abs(+y.lon-(+x.lon))<0.00001))places.push({...x,category:c})}
   places=places.slice(0,40);chosen=[];$('buildExploreRoute').disabled=true;
   $('exploreResults').innerHTML=places.map((x,i)=>`<label class="explore-result"><input type="checkbox" data-place-index="${i}"><span><b>${esc(x.name||x.label||'Unnamed place')}</b><small>${esc(x.category)} · ${esc(x.label||'')}</small></span></label>`).join('')||'No matching attractions found in this area. Try another category or search for a place below.';
   $('exploreResults').querySelectorAll('[data-place-index]').forEach(c=>c.onchange=()=>{const x=places[+c.dataset.placeIndex];chosen=c.checked?(chosen.some(y=>y.lat===x.lat&&y.lon===x.lon)?chosen:[...chosen,x]):chosen.filter(y=>!(y.lat===x.lat&&y.lon===x.lon));$('selectedCount').textContent=chosen.length+' places selected';$('buildExploreRoute').disabled=chosen.length<2;renderChosen()});
   $('exploreSelected').innerHTML='Add individual attractions or rest stops outside the selected categories:<input id="extraExplorePlace" placeholder="Search an attraction, cafe or park" autocomplete="off"><div id="extraExploreSuggestions" class="workflow-suggestions"></div><div id="chosenPlaces" class="chosen-places"></div><span id="selectedCount">0 places selected</span>';
   searchField('extraExplorePlace','extraExploreSuggestions',x=>{if(!chosen.some(y=>Math.abs(+y.lat-(+x.lat))<0.00001&&Math.abs(+y.lon-(+x.lon))<0.00001))chosen.push(x);$('selectedCount').textContent=chosen.length+' places selected';$('buildExploreRoute').disabled=chosen.length<2;renderChosen()},{kind:'poi',context:()=>({lat:+region.lat,lon:+region.lon}),query:q=>`${q} near ${region.name||region.label} ${region.label||''}`});
   function renderChosen(){const el=$('chosenPlaces');if(el)el.innerHTML=chosen.map((x,i)=>`<div class="chosen-place"><span>${i+1}. ${esc(x.name||x.label||'Selected place')}</span><button type="button" data-remove-chosen="${i}" aria-label="Remove ${esc(x.name||'place')}">×</button></div>`).join('');el?.querySelectorAll('[data-remove-chosen]').forEach(b=>b.onclick=()=>{chosen.splice(+b.dataset.removeChosen,1);$('selectedCount').textContent=chosen.length+' places selected';$('buildExploreRoute').disabled=chosen.length<2;renderChosen();$('exploreResults').querySelectorAll('[data-place-index]').forEach(c=>{const x=places[+c.dataset.placeIndex];c.checked=chosen.some(y=>y.lat===x.lat&&y.lon===x.lon)})})}
   renderChosen();
  }catch(e){$('exploreResults').textContent='Place search failed: '+e.message}
  finally{loading(false)}
 };
 $('buildExploreRoute').onclick=async()=>{
  if(chosen.length<2)return;
  const approx=chosen.slice(1).reduce((sum,x,i)=>sum+km(+chosen[i].lat,+chosen[i].lon,+x.lat,+x.lon),0);
  if(approx>20&&!confirm(`These selected places are more than 20 km apart in total (approximately ${distance(approx)} straight-line distance). You can still continue, but the journey may take considerable time. Build the route?`))return;
  loading(true,'Connecting selected places…');
  try{
   let line=[],kmTotal=0,secTotal=0;
   for(let i=0;i<chosen.length-1;i++){const a=chosen[i],b=chosen[i+1],d=await api('/api/route',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:{lat:+a.lat,lon:+a.lon},to:{lat:+b.lat,lon:+b.lon},mode:$('exploreMode').value})});const pts=decodePolyline(d.shape);line.push(...(i?pts.slice(1):pts));kmTotal+=+d.distanceKm||0;secTotal+=+d.durationSec||0}
   if(!line.length)throw new Error('The routing service returned an empty route.');
   map.getSource('shade-route').setData({type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'LineString',coordinates:line},properties:{}}]});
   clearRouteEndpointMarkers();addRouteEndpoint(chosen[0],'A','start');addRouteEndpoint(chosen[chosen.length-1],'B','end');
   const bounds=new maplibregl.LngLatBounds();line.forEach(c=>bounds.extend(c));map.fitBounds(bounds,{padding:{top:70,bottom:70,left:55,right:55},maxZoom:15,duration:850});
   $('exploreSelected').querySelector('#selectedCount').textContent=`Route connects ${chosen.length} selected places · ${distance(kmTotal)} · about ${duration(secTotal)}. ${SHADE_UNAVAILABLE}`;
  }catch(e){const count=chosen.length;$('exploreSelected').querySelector('#selectedCount').textContent=`Could not build route: ${e.message}. Your ${count} selected places are still selected; retry later.`;toast('Could not build exploration route: '+e.message)}
  finally{loading(false)}
 };
})();

// ---- Phases 1-6: floating controls, mobile drawer, share, CSV export, reports, sun modes ----
(() => {
  const side = $('explorePanel'), backdrop = $('sidebarBackdrop');
  const isMobileMenu = () => window.matchMedia('(max-width: 600px)').matches;
  const closeMenu = () => { side?.classList.remove('is-mobile-open'); backdrop?.classList.add('hidden'); setTimeout(() => map && map.resize(), 240); };
  const openMenu = () => { if (!side) return; if (isMobileMenu()) { side.classList.remove('is-collapsed'); side.classList.add('is-mobile-open'); backdrop?.classList.remove('hidden'); $('appShell')?.classList.remove('sidebar-collapsed'); } else setSidebarCollapsed(false); setTimeout(() => map && map.resize(), 240); };
  $('mobileMenuBtn')?.addEventListener('click', () => { if (isMobileMenu()) { if (side?.classList.contains('is-mobile-open')) closeMenu(); else openMenu(); } else if (side?.classList.contains('is-collapsed')) openMenu(); else setSidebarCollapsed(true); });
  $('sidebarClose')?.addEventListener('click', closeMenu);
  backdrop?.addEventListener('click', closeMenu);
  $('sidebarToggle')?.addEventListener('click', () => { setTimeout(() => map && map.resize(), 240); });

  $('floatLocate')?.addEventListener('click', () => { if (watchId !== null) { stopTracking(); toast('Live location tracking stopped.'); return; } track(); });
  $('zoomInBtn')?.addEventListener('click', () => map && map.zoomIn());
  $('zoomOutBtn')?.addEventListener('click', () => map && map.zoomOut());
  $('floatModes')?.addEventListener('click', () => { if (!isMobileMenu()) setSidebarCollapsed(false); openMenu(); setTimeout(() => $('sunModeBlock')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 220); });
  $('floatTilt')?.addEventListener('click', () => {
    if (!map) return;
    const tilted = (map.getPitch() || 0) > 5;
    const next = !tilted;
    map.easeTo({ pitch: next ? 55 : 0, duration: 550 });
    updateTiltButton(next);
  });

  // ---- Sun modes (honest labels) ----
  const shade = window.ShadeCommonsShade;
  const setSunStatus = (text, animate = false) => { const el = $('sunModeStatus'); if (!el) return; if (animate) setDots(el, text, true); else { clearDots(el); el.textContent = text; } };
  const setModeButton = id => {
    ['sunModeLive', 'sunModeDaily', 'sunModeAnnual'].forEach(key => {
      const b = $(key); if (!b) return;
      const on = key === id;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('active', on);
    });
  };
  $('sunModeLive')?.addEventListener('click', async () => {
    setModeButton('sunModeLive');
    if (!shade) { setSunStatus('Sun controls are unavailable.'); return; }
    setSunStatus('Checking shadows', true);
    const res = await shade.setSunExposure(new Date());
    setSunStatus(res.available ? `${res.label}` : `${res.reason} No shadow overlay was drawn.`);
  });
  $('sunModeDaily')?.addEventListener('click', async () => {
    setModeButton('sunModeDaily');
    if (!map || !shade) { setSunStatus('Daily sun hours are unavailable.'); return; }
    const c = map.getCenter();
    const res = await shade.getHoursOfSun(c.lat, c.lng, new Date());
    if (!res.available) { setSunStatus('Daily sun hours are unavailable here.'); return; }
    setSunStatus(`Daily sun hours at map center: ${res.hours.toFixed(2)} h. ${res.label}`);
  });
  let annualController = null;
  $('sunModeAnnual')?.addEventListener('click', async () => {
    setModeButton('sunModeAnnual');
    if (!map || !shade) { setSunStatus('Annual heatmap is unavailable.'); return; }
    if (annualController) annualController.abort();
    annualController = new AbortController();
    setSunStatus('Drawing the annual heatmap', true);
    try {
      const bounds = map.getBounds();
      const res = await shade.annualHeatmap({ bounds: { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() }, year: new Date().getFullYear(), grid: 5, maxCells: 25, maxMs: 12000, signal: annualController.signal, onProgress: () => setSunStatus('Drawing the annual heatmap', true) });
      shade.showHeatmap(map, res);
      setSunStatus('Annual daylight-hours heatmap drawn. Astronomical daylight hours only; not field-verified.');
    } catch (e) { setSunStatus(`Annual heatmap unavailable: ${e.message}`); }
  });
  $('treeAwarenessToggle')?.addEventListener('change', async e => {
    if (!map || !shade) return;
    if (!e.target.checked) { shade.clear(map); setModeButton(''); setSunStatus('Tree layer off. Shadows show buildings and terrain only, not trees.'); return; }
    setModeButton('');
    setSunStatus('Loading daylight context', true);
    const bounds = map.getBounds();
    const res = await shade.annualHeatmap({ bounds: { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() }, year: new Date().getFullYear(), grid: 4, maxCells: 16, maxMs: 8000 });
    shade.showHeatmap(map, res, h => (h >= 12 ? '#8fbf7f' : h >= 10 ? '#c7d98a' : '#e6d59a'));
    setSunStatus('Daylight hours only. Astronomical daylight hours, not a shade measurement.');
  });

  // ---- Share URL (center + zoom only, validated; no GPS or history) ----
  const shareUrlForMap = () => {
    if (!map) return location.origin + '/map';
    const c = map.getCenter();
    const lat = Math.min(90, Math.max(-90, c.lat)), lon = Math.min(180, Math.max(-180, c.lng));
    const z = Math.min(20, Math.max(2, map.getZoom()));
    return `${location.origin}/map?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&z=${z.toFixed(2)}`;
  };
  const openShare = () => {
    const url = shareUrlForMap();
    const input = $('shareUrl'); if (input) input.value = url;
    const wa = $('whatsappShare'); if (wa) wa.href = 'https://wa.me/?text=' + encodeURIComponent(`Shade Commons map view: ${url}`);
    const qr = $('qrImage'); if (qr) qr.src = 'https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=' + encodeURIComponent(url);
    const st = $('shareStatus'); if (st) st.textContent = '';
    $('shareModal')?.classList.remove('hidden');
  };
  $('floatShare')?.addEventListener('click', openShare);
  $('closeShare')?.addEventListener('click', () => $('shareModal')?.classList.add('hidden'));
  $('shareModal')?.addEventListener('click', e => { if (e.target === $('shareModal')) $('shareModal').classList.add('hidden'); });
  $('copyShare')?.addEventListener('click', async () => {
    const url = $('shareUrl')?.value || shareUrlForMap();
    try { await navigator.clipboard.writeText(url); $('shareStatus').textContent = 'Link copied.'; }
    catch { $('shareUrl')?.select(); $('shareStatus').textContent = 'Copy the selected link manually.'; }
  });
  $('nativeShare')?.addEventListener('click', async () => {
    const url = $('shareUrl')?.value || shareUrlForMap();
    if (navigator.share) { try { await navigator.share({ title: 'Shade Commons', text: 'Shade Commons map view', url }); } catch {} }
    else { $('shareStatus').textContent = 'Web Share is not supported in this browser. Copy the link or use WhatsApp.'; }
  });

  // ---- CSV export (RFC4180 + formula-injection guard + OSM/ODbL attribution) ----
  const csvCell = value => {
    let text = value === undefined || value === null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
    return text;
  };
  const buildCsv = (items, generatedAt = new Date().toISOString()) => {
    const header = ['id', 'name', 'comfort_category', 'category', 'role', 'access', 'lat', 'lon', 'source_date', 'confirmed_date', 'field_verified_date'];
    const rows = items.map(x => [x.id, x.name || '', x.comfortCategory || '', x.category || '', x.role || '', x.access || '', x.lat, x.lon, x.dates?.source || '', x.dates?.confirmed || '', x.dates?.fieldVerified || ''].map(csvCell).join(','));
    const meta = ['Generated', generatedAt, 'Mapped candidates are not field-verified measurements.', '', '', '', '', '', '', '', ''].map(csvCell).join(',');
    const attribution = ['Attribution', '© OpenStreetMap contributors, ODbL 1.0 — https://www.openstreetmap.org/copyright', '', '', '', '', '', '', '', '', ''].map(csvCell).join(',');
    return [header.join(','), ...rows, meta, attribution, ''].join('\r\n');
  };
  $('floatExport')?.addEventListener('click', () => {
    if (!allItems.length) { toast('No mapped candidates to export yet. Scan an area first.'); return; }
    const csv = buildCsv(allItems);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'shade-commons-area.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('CSV exported with OpenStreetMap attribution. Mapped candidates are not field-verified.');
  });

  // ---- Comfort reports (durable storage required; disable submit when unavailable) ----
  const reportModal = $('reportModal'), reportForm = $('reportForm'), reportStatus = $('reportStatus'), reportSubmit = $('reportSubmit');
  const setReportEnabled = (enabled, message) => {
    if (reportSubmit) reportSubmit.disabled = !enabled;
    if (reportStatus && message) reportStatus.textContent = message;
  };
  const openReport = async () => {
    if (!reportModal) return;
    reportModal.classList.remove('hidden');
    setReportEnabled(true, '');
    if (map) { const c = map.getCenter(); if ($('reportLat')) $('reportLat').value = c.lat.toFixed(5); if ($('reportLon')) $('reportLon').value = c.lng.toFixed(5); }
    try {
      const r = await fetch('/api/reports');
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setReportEnabled(false, d.error || 'Reporting is unavailable: durable storage is not configured.'); return; }
      setReportEnabled(true, '');
    } catch { setReportEnabled(false, 'Reporting is unavailable right now. Check your connection and retry.'); }
  };
  $('reportBtn')?.addEventListener('click', openReport);
  $('closeReport')?.addEventListener('click', () => reportModal?.classList.add('hidden'));
  $('reportModal')?.addEventListener('click', e => { if (e.target === $('reportModal')) reportModal.classList.add('hidden'); });
  $('useMapCenter')?.addEventListener('click', () => { if (!map) return; const c = map.getCenter(); $('reportLat').value = c.lat.toFixed(5); $('reportLon').value = c.lng.toFixed(5); });
  $('reportForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const payload = {
      category: $('reportCategory')?.value || 'seating',
      access: $('reportAccess')?.value || 'unknown',
      lat: Number($('reportLat')?.value), lon: Number($('reportLon')?.value),
      name: $('reportName')?.value || '', notes: $('reportNotes')?.value || '',
      source: $('reportSource')?.value || '',
      confirmedDate: $('reportConfirmedDate')?.value || null,
      fieldVerifiedDate: $('reportFieldVerifiedDate')?.value || null
    };
    if (!Number.isFinite(payload.lat) || !Number.isFinite(payload.lon)) { setReportEnabled(true, 'Enter valid latitude and longitude, or use the map center.'); return; }
    setReportEnabled(false, '');
    setDots(reportStatus, 'Saving shade point', true);
    try {
      const r = await fetch('/api/reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const message = d.error || `Shade point could not be saved (${r.status}).`;
        clearDots(reportStatus);
        setReportEnabled(r.status !== 503, message);
        return;
      }
      clearDots(reportStatus);
      setReportEnabled(true, `Shade point saved as ${d.report?.status || 'pending review'}${d.report?.id ? ' (' + d.report.id + ')' : ''}. A moderator must approve it before it appears publicly.`);
      toast(`Shade point saved on the server as ${d.report?.status || 'pending review'}.`);
      reportForm?.reset();
    } catch {
      clearDots(reportStatus);
      setReportEnabled(true, 'Shade point could not be saved. Check your connection and retry.');
    }
  });
})();

// ---- Restroom layer with local 1-5 star rating fallback ----
const RATING_KEY='shadeCommonsRestroomRatings';
function restroomRatings(){try{return JSON.parse(localStorage.getItem(RATING_KEY)||'{}')||{}}catch{return {}}}
function saveRestroomRating(id,stars){const r=restroomRatings();r[id]=stars;try{localStorage.setItem(RATING_KEY,JSON.stringify(r))}catch{}}
function restroomAccess(tags={}){const a=String(tags.access||'').toLowerCase();if(['yes','public','permissive'].includes(a))return 'Public access';if(['private','no','customers','restricted'].includes(a))return 'Restricted access';return 'Access unverified'}
function renderRestroomMarkers(){restroomMarkers.forEach(m=>m.remove());restroomMarkers=[];if(!map)return;if(!$('restroomLayer')?.checked)return;for(const item of restroomItems){const el=document.createElement('button');el.type='button';el.className='restroom-marker';el.setAttribute('aria-label',`Restroom: ${item.name}`);el.textContent='🚻';el.onclick=()=>openRestroom(item);const marker=new maplibregl.Marker({element:el,anchor:'center'}).setLngLat([item.lon,item.lat]).addTo(map);restroomMarkers.push(marker)}}
function openRestroom(item){const ratings=restroomRatings();const current=Number(ratings[item.id])||0;const stars=[1,2,3,4,5].map(n=>`<button type="button" class="star-btn${n<=current?' active':''}" data-star="${n}" aria-label="${n} star${n>1?'s':''}">★</button>`).join('');showModal(`<div class="section-kicker">RESTROOM</div><h3>${esc(item.name)}</h3><p>${esc(item.access||'Access unverified')} · Mapped from OpenStreetMap; not field-verified for opening hours or accessibility.</p><div class="restroom-rating" id="restroomRating"><div class="star-row">${stars}</div><small id="restroomRatingNote">${current?`Your rating: ${current} of 5 (stored on this device).`:'No rating yet. Rate this restroom from 1 to 5 stars (stored on this device).'}</small></div>`);$('restroomRating')?.addEventListener('click',e=>{const b=e.target.closest('[data-star]');if(!b)return;saveRestroomRating(item.id,Number(b.dataset.star));openRestroom(item)})}
async function loadRestrooms(showToast=true){if(!map)return;const b=map.getBounds();const box=`${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;const query=`[out:json][timeout:20];nwr["amenity"="toilets"](${box});out center tags;`;const endpoints=['https://overpass-api.de/api/interpreter','https://overpass.private.coffee/api/interpreter'];let data=null;for(const ep of endpoints){try{const r=await fetch(ep,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'data='+encodeURIComponent(query)});if(!r.ok)continue;data=await r.json();break}catch{}}if(!data){if(showToast)toast('Restroom data is unavailable right now.');return}restroomItems=(data.elements||[]).map(e=>{const lat=Number(e.lat??e.center?.lat),lon=Number(e.lon??e.center?.lon);return Number.isFinite(lat)&&Number.isFinite(lon)?{id:`restroom-${e.type||'n'}-${e.id}`,lat,lon,name:e.tags?.name||'Public restroom',access:restroomAccess(e.tags)}:null}).filter(Boolean);renderRestroomMarkers();if(showToast)toast(`${restroomItems.length} mapped restroom${restroomItems.length===1?'':'s'} loaded.`)}
$('restroomLayer')?.addEventListener('change',()=>{if($('restroomLayer').checked)loadRestrooms(true).catch(()=>{});else renderRestroomMarkers()});

// ---- Bottom-right arc bubble menu and voice guide ----
(() => {
 const menu=$('arcMenu'), hub=$('arcToggle');
 const setOpen=open=>{if(!menu||!hub)return;menu.classList.toggle('open',open);hub.setAttribute('aria-expanded',String(open));hub.setAttribute('aria-label',open?'Close map tools':'Open map tools')};
 hub?.addEventListener('click',e=>{e.stopPropagation();setOpen(!menu.classList.contains('open'))});
 document.addEventListener('click',e=>{if(menu&&!menu.contains(e.target))setOpen(false)});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')setOpen(false)});
 $('voiceBtn')?.addEventListener('click',()=>voiceGuide());
 const voiceGuide=()=>{
  if(!('speechSynthesis'in window)){toast('Voice output is not supported in this browser.');return}
  if(speechSynthesis.speaking){speechSynthesis.cancel();toast('Voice guide stopped.');return}
  const area=$('areaLabel')?.textContent||'this area';
  let trees=0,parks=0,shelters=0;allItems.forEach(x=>{if(x.category==='tree')trees++;if(x.category==='park')parks++;if(['shelter','bus_shelter'].includes(x.category))shelters++});
  say(`Shade Commons voice guide. Showing ${area}. ${allItems.length} mapped candidates: ${trees} trees, ${parks} parks, ${shelters} shelters. Use the map menu for scan, weather and daylight tools.`);
  toast('Voice guide is reading the map summary.');
 };
 $('arcItems')?.addEventListener('click',e=>{
  const btn=e.target.closest('[data-arc]');if(!btn)return;
  const act=btn.dataset.arc;setOpen(false);
  if(act==='annual'){window.__shadeOpenView?.('daylightView');setTimeout(()=>$('sunModeAnnual')?.click(),260)}
  else if(act==='daily'){window.__shadeOpenView?.('daylightView');setTimeout(()=>$('sunModeDaily')?.click(),260)}
  else if(act==='heat'){window.__shadeOpenView?.('weatherView');loadWeather();setTimeout(()=>$('heatContext')?.scrollIntoView({behavior:'smooth',block:'center'}),500)}
  else if(act==='weather'){window.__shadeOpenView?.('weatherView');loadWeather()}
 });
})();
