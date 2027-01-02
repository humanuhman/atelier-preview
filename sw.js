// Lets Atelier open without a connection. It keeps copies of the app's own
// files, and of the small pictures of your own clothes (see photo). Anything else
// from another address (your data, the shops, looks others share) passes
// straight through and is never stored here.
//
// Files whose address names their version never change: kept copy first.
// Everything else (the page itself above all): network first, so a new release
// is used at once, and the kept copy only when the network doesn't answer.
const CACHE = "atelier-app-1";
const PHOTOS = "atelier-photos"; // emptied at sign-out: photo_cache_web.dart
const PAGE = new URL("./", self.registration.scope).href;
const WAIT_MS = 4000;

const versioned = (url) => /\.[0-9a-f]{8}(\.|$)/.test(url.pathname) || url.searchParams.has("v");

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("atelier-app-") && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

async function save(request, response) {
  if (response.ok && response.type === "basic") {
    // A full disk must never stop the app.
    try { await (await caches.open(CACHE)).put(request, response.clone()); } catch (_) { /* not kept */ }
  }
  return response;
}

async function keptFirst(request) {
  return await caches.match(request) ?? save(request, await fetch(request));
}

async function networkFirst(event, key) {
  const fresh = fetch(event.request).then((r) => save(key, r));
  event.waitUntil(fresh.catch(() => {}));
  const kept = await caches.match(key);
  if (!kept) return fresh;
  const late = new Promise((done) => setTimeout(() => done(kept), WAIT_MS));
  return Promise.race([fresh.then((r) => (r.status >= 500 ? kept : r), () => kept), late]);
}

// The app marks the small pictures of the owner's own clothes with keep=1
// (signed_urls.dart). Without a connection it asks for them by their plain
// address, which has no key in it. A picture is always fetched when it can be.
async function photo(request, url) {
  const [, signed, path] = url.pathname.match(OWN_PHOTO);
  const key = new URL(`photo/${path}`, PAGE).href;
  if (!signed) return await (await caches.open(PHOTOS)).match(key) ?? fetch(request);
  // Opened before the request: if they sign out meanwhile, this copy goes nowhere.
  const cache = await caches.open(PHOTOS);
  try {
    const r = await fetch(request);
    if (r.ok && r.type === "cors") await cache.put(key, r.clone()).catch(() => {});
    return r;
  } catch (e) {
    const kept = await cache.match(key);
    if (kept) return kept;
    throw e;
  }
}
const OWN_PHOTO = /\/storage\/v1\/object\/(sign\/)?wardrobe\/(.+_thumb\.\w+)$/;

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const own = url.pathname.match(OWN_PHOTO);
  if (own && e.request.method === "GET" && (!own[1] || url.searchParams.get("keep") === "1")) return e.respondWith(photo(e.request, url));
  if (e.request.method !== "GET" || !url.href.startsWith(PAGE) || e.request.headers.has("range")) return;
  if (e.request.mode === "navigate") return e.respondWith(networkFirst(e, PAGE));
  e.respondWith(versioned(url) ? keptFirst(e.request) : networkFirst(e, e.request));
});

// The first visit loads before this worker runs, so the page then says what it
// used. Versioned files of an older release that are no longer used go.
self.addEventListener("message", (e) => {
  if (e.data?.type !== "used") return;
  e.waitUntil((async () => {
    const used = new Set([PAGE, ...e.data.urls].filter((u) => typeof u === "string" && u.startsWith(PAGE)));
    const cache = await caches.open(CACHE);
    for (const u of used) {
      if (!await cache.match(u)) await fetch(u).then((r) => save(u, r)).catch(() => {});
    }
    for (const r of await cache.keys()) {
      if (!used.has(r.url) && versioned(new URL(r.url))) await cache.delete(r);
    }
    e.source?.postMessage({ type: "kept" });
  })());
});
