const CACHE_NAME = "qut-ocr-v1";
const MODELS = new URL("./models/", self.location).href;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = request.url;
  if (!url.startsWith("https://cdn.jsdelivr.net/npm/") && !url.startsWith(MODELS)) return;
  e.respondWith(caches.match(url, { cacheName: CACHE_NAME }).then((hit) => hit || fetch(request)));
});
