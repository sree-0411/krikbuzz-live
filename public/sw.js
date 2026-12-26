// Krikbuzz Live service worker: keeps the last scorecard readable when the phone is offline,
// and shows wicket alerts (web push) for matches the fan asked to follow.
//
// How each request is handled:
//   - our own JS/CSS (/_next/static/...) and icons: from the cache first; they never change once built
//   - pages: from the network; if that fails, the saved copy of the page, else the "offline" page
//   - public match data (match list, scorecard, leaderboard, summary, chat history): from the
//     network, saving a copy; if the network fails, the saved copy
//   - everything else goes straight to the network and is never saved: logins and anything sent
//     with a login token, every POST, the live line (/ws), and balls?since= (the live connection's
//     catch-up checks must see a real failure when offline, not an old answer)
//
// Bump VERSION to throw away everything saved by older versions.
const VERSION = "v1";
const STATIC_CACHE = `krikbuzz-static-${VERSION}`;
const PAGE_CACHE = `krikbuzz-pages-${VERSION}`;
const DATA_CACHE = `krikbuzz-data-${VERSION}`;
const OFFLINE_URL = "/offline";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png"];

// Public match data worth keeping for offline reading. Anything not listed here is never saved.
const SAVED_DATA = [
  /^\/api\/matches$/,
  /^\/api\/matches\/[^/]+$/,
  /^\/api\/matches\/[^/]+\/leaderboard$/,
  /^\/api\/matches\/[^/]+\/summary$/,
  /^\/api\/matches\/[^/]+\/chat$/,
];

// Decides what to do with one request: "static", "page", "data" or "network" (leave it alone).
// Kept free of browser objects so the tests can call it directly.
function strategyFor({ method, url, origin, mode, hasAuth, isRsc }) {
  if (method !== "GET") return "network";
  const u = new URL(url);
  if (u.origin !== origin) return "network";
  if (hasAuth) return "network"; // personal answers are never stored on the phone
  const path = u.pathname;
  if (path.startsWith("/_next/static/") || path.startsWith("/icons/")) return "static";
  if (path.startsWith("/api/")) return SAVED_DATA.some((re) => re.test(path)) ? "data" : "network";
  if (mode === "navigate" && !isRsc) return "page";
  return "network";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([STATIC_CACHE, PAGE_CACHE, DATA_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith("krikbuzz-") && !keep.has(n)).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const strategy = strategyFor({
    method: req.method,
    url: req.url,
    origin: self.location.origin,
    mode: req.mode,
    hasAuth: req.headers.has("authorization"),
    isRsc: req.headers.has("rsc"),
  });
  if (strategy === "static") event.respondWith(cacheFirst(req));
  else if (strategy === "page") event.respondWith(networkFirst(req, PAGE_CACHE, true));
  else if (strategy === "data") event.respondWith(networkFirst(req, DATA_CACHE, false));
  // "network": not handled here, so the browser does what it would do without us
});

// On a fan's first visit the page loads before this helper is switched on, so nothing was saved.
// The page then sends the list of what it loaded ({ type: "save", page, urls }); we fetch and
// keep the ones our rules allow, so the very first visit already works offline afterwards.
self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "save" || !Array.isArray(msg.urls)) return;
  event.waitUntil(saveLoaded(msg.page, msg.urls.slice(0, 200)));
});

async function saveLoaded(page, urls) {
  const origin = self.location.origin;
  const jobs = [];
  const plan = (url, mode) => {
    if (typeof url !== "string") return;
    let strategy;
    try {
      strategy = strategyFor({ method: "GET", url, origin, mode, hasAuth: false, isRsc: false });
    } catch {
      return; // not a valid address
    }
    const cacheName = { static: STATIC_CACHE, page: PAGE_CACHE, data: DATA_CACHE }[strategy];
    if (!cacheName) return;
    jobs.push(
      (async () => {
        if (strategy === "static" && (await caches.match(url))) return;
        const res = await fetch(url, { credentials: "same-origin" });
        if (res.ok) await (await caches.open(cacheName)).put(url, res);
      })().catch(() => {}),
    );
  };
  plan(page, "navigate");
  for (const url of urls) plan(url, "cors");
  await Promise.all(jobs);
}

// ---------- wicket alerts ----------

// Only our own pages may be opened from a notification.
function safePath(url) {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/";
}

// A wicket alert arrived from our server. If the fan is already looking at that match, the page
// shows the wicket itself, so we stay quiet; otherwise we show a notification.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const url = safePath(data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const watching = windows.some(
        (w) => w.focused && w.visibilityState === "visible" && new URL(w.url).pathname === url,
      );
      if (watching) return;
      await self.registration.showNotification(data.title || "Krikbuzz Live", {
        body: data.body || "",
        tag: data.tag || "krikbuzz",
        renotify: true, // a new wicket buzzes again even though it replaces the last one
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        data: { url },
      });
    })(),
  );
});

// Tapping the notification brings the match page forward, or opens it.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = safePath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).pathname === url);
      if (open) return open.focus();
      return self.clients.openWindow(url);
    })(),
  );
});

async function cacheFirst(req) {
  const cached = await caches.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) {
    const cache = await caches.open(STATIC_CACHE);
    await cache.put(req, res.clone());
  }
  return res;
}

async function networkFirst(req, cacheName, isPage) {
  try {
    const res = await fetch(req);
    if (res.ok) {
      const cache = await caches.open(cacheName);
      await cache.put(req, res.clone());
    }
    return res;
  } catch (err) {
    const cached = await caches.match(req, { cacheName });
    if (cached) return cached;
    if (isPage) {
      const offline = await caches.match(OFFLINE_URL);
      if (offline) return offline;
    }
    throw err;
  }
}
