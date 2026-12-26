/* Offline cache v18 (2026-12-26: Aurum Depth theme + fx layer)
   v17 (2026-12-23): network-first for shell + manifest so a
   new deploy always reaches the user (old cache-first SW served two
   alternating builds); stale-while-revalidate only for data shards/photos. */
const VERSION = "trex-archive-v21";
const SHELL = ["./", "index.html", "styles.css?v=20261226-21",
  "app.js?v=20261226-21", "features.js?v=20261226-21", "theme-2026.css?v=20261226-21", "fx.js?v=20261226-21", "manifest-lite.json", "llms.txt"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION + "-shell")
    .then((c) => Promise.all(SHELL.map((u) =>
      fetch(u, {cache: "reload"}).then((r) => r.ok && c.put(u, r)).catch(() => {}))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => !k.startsWith(VERSION))
      .map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
const isShell = (url, req) => req.mode === "navigate" ||
  /\/(index\.html|styles\.css|theme-2026\.css|app\.js|features\.js|fx\.js|manifest(-lite)?\.json|authors\.json|llms\.txt|sw\.js)$/.test(url.pathname) ||
  url.pathname.endsWith("/");
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (isShell(url, e.request)) {
    // network-first: latest build wins; cache only as offline fallback
    e.respondWith(fetch(e.request, {cache: "no-cache"}).then((r) => {
      if (r.ok) {
        const copy = r.clone();
        caches.open(VERSION + "-shell").then((c) => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request, {ignoreSearch: true})
      .then((hit) => hit || caches.match("index.html"))));
    return;
  }
  const cacheName = url.pathname.includes("/photos/")
    ? VERSION + "-img" : VERSION + "-data";
  e.respondWith(caches.open(cacheName).then(async (cache) => {
    const hit = await cache.match(e.request);
    const net = fetch(e.request).then(async (r) => {
      if (r.ok) {
        await cache.put(e.request, r.clone());
        // bound offline cache growth (photos especially)
        const keys = await cache.keys();
        const cap = cacheName.endsWith("-img") ? 300 : 120;
        for (let i = 0; i < keys.length - cap; i++) cache.delete(keys[i]);
      }
      return r;
    }).catch(() => hit);
    return hit || net;
  }));
});
