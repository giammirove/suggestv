const release = self.suggestvRelease;
const assetUrl = path => release?.urls[path] || path;
// Bump the version when changing the bundled app.
const scope = self.registration.scope;
const scopePath = new URL(scope).pathname;
// Old saved libraries and ZIPs may refer to local posters by relative path.
const legacyPoster = url => /^assets\/\d+-poster\.webp$/.test(new URL(url).pathname.slice(scopePath.length));
const prefix = `suggestv:${scope}:`;
const version = `${prefix}${release?.id || "75"}`;

async function downloadApp() {
  const cache = await caches.open(version);
  const url = (path) => new URL(path, scope).href;
  const files = [
    "index.html", "mobile-preview.html", "style.css", "app.js", "app.webmanifest", "assets/stats.js", "assets/viewport.js", "assets/library-scan.js",
    "assets/tv-time.js", "assets/trakt.js", "assets/backup.js", "assets/drive.js", "assets/drive-auto.js", "assets/ratings.js", "assets/related.js", "assets/vendor/fflate-0.8.1.js",
    "assets/suggestv-180.png", "assets/suggestv-192.png", "assets/suggestv-512.png", "assets/favicon.png",
  ];
  await cache.addAll(files.map(path => new Request(url(assetUrl(path)), { cache: "reload" })));
}

self.addEventListener("install", event => {
  event.waitUntil(downloadApp().then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const current = await caches.open(version);
    for (const key of await caches.keys()) {
      if (!key.startsWith(prefix) || key === version) continue;
      const previous = await caches.open(key);
      for (const request of await previous.keys()) {
        if (legacyPoster(request.url)) await current.put(request, await previous.match(request));
      }
      await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || !url.href.startsWith(scope)) return;
  const page = url.pathname.slice(new URL(scope).pathname.length) || "index.html";
  if (request.mode === "navigate" && ["index.html", "mobile-preview.html"].includes(page)) {
    event.respondWith((async () => {
      try {
        return await fetch(request, { cache: "reload" });
      } catch (error) {
        const cache = await caches.open(version);
        const offline = await cache.match(new URL(page, scope).href);
        if (offline) return offline;
        throw error;
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(version);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && legacyPoster(url)) await cache.put(request, response.clone());
    return response;
  })());
});
