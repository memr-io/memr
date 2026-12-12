// memr's service worker: just enough to make the app installable and to show a page when there is no network.
// It answers page navigations only, network first, and falls back to offline.html when the network fails. It caches nothing
// fetched at run time: no API answer (they are private and change), and no app build (so nobody is stuck on an old one).
const CACHE = "memr-offline-v2";
const OFFLINE = ["offline.html", "offline.css", "icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(OFFLINE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method === "GET" && req.mode !== "navigate" && OFFLINE.some((f) => new URL(f, self.registration.scope).href === req.url)) {
    // The offline page's own files, so it renders while offline.
    event.respondWith(caches.match(req).then((r) => r ?? fetch(req)));
    return;
  }
  if (req.mode !== "navigate") return;
  event.respondWith((async () => {
    try {
      return (await event.preloadResponse) ?? (await fetch(req));
    } catch {
      const page = await caches.match(new URL("offline.html", self.registration.scope).href);
      // A fresh copy: a host may have redirected offline.html (Cloudflare sends it to /offline), and a browser refuses to
      // answer a navigation with a response that says it was redirected.
      return page ? new Response(await page.blob(), { status: 200, headers: page.headers }) : Response.error();
    }
  })());
});
