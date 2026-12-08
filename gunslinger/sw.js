/* Gunslinger service worker, hand-written (docs/decisions/0003-ui-and-pwa.md, "PWA").
 *
 * Paths: all relative. Relative URLs here resolve against this script's URL, and
 * the page registers it as "./sw.js", so its scope is the game's own folder. The
 * same build works at the domain root and under any subfolder (GitHub Pages).
 *
 * Caching:
 * - Install precaches the app shell (index.html, manifest, icons, fonts) plus every
 *   file of the current build. The build list comes from sw-build.js, which the
 *   Vite plugin in vite.config.ts writes on `pnpm build`. Without it, Vite's hashed
 *   JS (including chunks Pixi loads lazily) would only be cached once requested.
 * - Navigations: network first, so a new deploy's index.html (and through it the new
 *   hashed assets/*) is picked up whenever the player is online. Offline, the cached
 *   index.html (stored under the scope URL) is served; the hash router does the rest.
 * - Other same-origin GETs: stale-while-revalidate. Hashed assets never change, so
 *   serving them from cache is safe; unhashed files (fonts, icons) refresh in the
 *   background and are current on the next load.
 *
 * Cache names carry a hash of the scope, because every project page on one
 * github.io account shares an origin (and so the Cache Storage). Activate only
 * deletes old caches of this scope, never another copy's.
 *
 * Updates: every build writes a new sw-build.js. The browser compares imported
 * scripts during its update check, so a deploy installs a new worker with a new
 * cache name. It activates immediately (skipWaiting + clients.claim) and deletes
 * the old caches. A page that is already open keeps running the JS it loaded and
 * gets the new build on its next navigation or reload, so nobody stays on stale JS.
 */
importScripts("sw-build.js");

/** @type {{ version: string, assets: string[] }} */
const BUILD = self.GUNSLINGER_BUILD;
/** Absolute URL of the game's folder, ending in "/". Cache key of index.html. */
const SCOPE = self.registration.scope;
const CACHE_PREFIX = `gunslinger-${hash(SCOPE)}-`;
const CACHE = CACHE_PREFIX + BUILD.version;
const SHELL = [
    "./",
    "manifest.webmanifest",
    "icons/icon.svg",
    "icons/favicon-32.png",
    "icons/icon-192.png",
    "icons/icon-512.png",
    "icons/icon-maskable-512.png",
    "icons/apple-touch-icon.png",
    "fonts/rye-400.woff2",
    "fonts/barlow-condensed-500.woff2",
    "fonts/barlow-condensed-600.woff2",
    "fonts/barlow-condensed-700.woff2",
];

/** Short djb2 hash, base 36. */
function hash(text) {
    let h = 5381;
    for (let i = 0; i < text.length; i++)
        h = Math.imul(h, 33) ^ text.charCodeAt(i);
    return (h >>> 0).toString(36);
}

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches
            .open(CACHE)
            .then((cache) =>
                cache.addAll(
                    [...SHELL, ...BUILD.assets].map(
                        (url) => new Request(url, { cache: "reload" }),
                    ),
                ),
            )
            .then(() => self.skipWaiting()),
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter(
                            (k) => k.startsWith(CACHE_PREFIX) && k !== CACHE,
                        )
                        .map((k) => caches.delete(k)),
                ),
            )
            .then(() => self.clients.claim()),
    );
});

self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.method !== "GET") return;
    const url = new URL(req.url);
    if (url.origin !== location.origin) return;

    if (req.mode === "navigate") {
        event.respondWith(networkFirst(req));
    } else {
        event.respondWith(staleWhileRevalidate(req, event));
    }
});

async function networkFirst(req) {
    const cache = await caches.open(CACHE);
    try {
        const res = await fetch(req);
        const url = new URL(req.url);
        const page = url.origin + url.pathname;
        if (res.ok && (page === SCOPE || page === SCOPE + "index.html"))
            await cache.put(SCOPE, res.clone());
        return res;
    } catch {
        const cached = await cache.match(SCOPE, { ignoreVary: true });
        if (cached) return cached;
        throw new Error("offline and no cached index.html");
    }
}

async function staleWhileRevalidate(req, event) {
    const cache = await caches.open(CACHE);
    // ignoreVary: servers may send `Vary: Origin` (Vite does), and module
    // scripts and fonts carry an Origin header that precache requests don't.
    // These are static same-origin files, so the variant doesn't matter.
    const cached = await cache.match(req, { ignoreVary: true });
    const update = fetch(req).then((res) => {
        if (res.ok) return cache.put(req, res.clone()).then(() => res);
        return res;
    });
    if (cached) {
        event.waitUntil(update.catch(() => {}));
        return cached;
    }
    return update;
}
