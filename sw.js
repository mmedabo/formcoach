// Service worker.
// App files (same origin): network first, so a normal reload always gets the
// latest version; the cache answers when offline. The app shell is stored at
// install, so every screen opens offline.
// Vision models and the MediaPipe library (other origins, fixed versions):
// cache first. They are stored on first use, then the coach works with no
// signal, for example at the beach.
// Bump CACHE to clear old app files. MODELS is kept across app updates.
const CACHE = "fc-cache-v2", MODELS = "fc-models-v1";
const SHELL = ["./", "index.html", "styles/main.css", "manifest.json", "icon.svg", "icon-192.png", "models/models.json",
  "js/app.js", "js/icons.js", "js/nodeCanvas.js", "js/store.js", "js/wake.js", "js/data/sports.js", "js/court/mapping.js",
  "js/pages/home.js", "js/pages/sports.js", "js/pages/train.js", "js/pages/track.js", "js/pages/builder.js", "js/pages/results.js", "js/pages/share.js",
  "js/coach/coach.js", "js/coach/form.js", "js/coach/analyze.js", "js/coach/demo.js", "js/coach/reps.js",
  "js/game/game.js", "js/game/track.js", "js/game/colour.js", "js/game/shots.js", "js/game/sports.js", "js/game/review.js"];
const MODEL_HOSTS = ["cdn.jsdelivr.net", "storage.googleapis.com"];

self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))));   // a missing file must not block the install
});

self.addEventListener("activate", e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== MODELS).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener("fetch", e => {
  const req = e.request;
  if(req.method !== "GET") return;
  let url; try{ url = new URL(req.url); }catch(_){ return; }
  if(MODEL_HOSTS.includes(url.hostname)){
    e.respondWith(caches.open(MODELS).then(c => c.match(req.url).then(hit => hit || fetch(req).then(res => {
      if(res && res.ok) c.put(req.url, res.clone());
      return res;
    }))));
    return;
  }
  if(url.origin !== self.location.origin) return;   // fonts and the rest: the network
  e.respondWith(
    fetch(req)
      .then(res => { if(res && res.ok){ const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; })
      .catch(() => caches.match(req, { ignoreSearch:true }))
  );
});
