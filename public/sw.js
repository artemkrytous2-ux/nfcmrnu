const STATIC_CACHE = "nfcmenu-static-v1";
const OFFLINE_CACHE = "nfcmenu-offline-v1";
const VENUE_ICON_CACHE = "nfcmenu-venue-icons-v1";
/** Optimized menu dish/banner responses from `/_next/image` (AVIF/WebP). Bump on strategy change. */
const MENU_IMAGE_CACHE = "nfcmenu-menu-images-v1";
const CURRENT_CACHES = new Set([STATIC_CACHE, OFFLINE_CACHE, VENUE_ICON_CACHE, MENU_IMAGE_CACHE]);

/** Cap entries so iOS/Android PWA storage does not grow without bound. */
const MENU_IMAGE_CACHE_MAX_ENTRIES = 80;

const PRECACHE = [
  "/offline.html",
  "/icons/icon-180.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(OFFLINE_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("nfcmenu-") && !CURRENT_CACHES.has(key))
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (hasCredentialHeaders(request)) return;
  if (isPrivatePath(url.pathname)) return;
  if (isNextDataRequest(request, url)) return;

  // Menu photo optimizer only — other /_next/image (if any) stays on the network.
  if (isMenuPhotoImageRequest(url)) {
    event.respondWith(cacheFirstMenuImage(request));
    return;
  }
  if (isNextImageOptimizer(url.pathname)) return;

  if (isVersionedStatic(url.pathname)) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  if (isDefaultPwaIcon(url.pathname)) {
    event.respondWith(cacheFirst(request, OFFLINE_CACHE));
    return;
  }

  // Per-slug icon URLs: network-first so icon updates are not stuck forever in SW cache.
  // Cache match uses the full request URL (slug + search), so venues stay isolated.
  if (isVenuePwaIcon(url.pathname)) {
    event.respondWith(networkFirst(request, VENUE_ICON_CACHE));
    return;
  }

  if (isPublicDocument(request)) {
    // Navigate network-only with offline shell — do not cache /m/[slug] HTML.
    event.respondWith(networkOrOffline(request));
  }
});

function hasCredentialHeaders(request) {
  return request.headers.has("authorization") || request.headers.has("cookie");
}

function isPrivatePath(pathname) {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/superadmin" ||
    pathname.startsWith("/superadmin/") ||
    pathname === "/api" ||
    pathname.startsWith("/api/")
  );
}

function isNextDataRequest(request, url) {
  if (url.searchParams.has("_rsc")) return true;
  if (request.headers.has("rsc")) return true;
  if (request.headers.has("next-router-prefetch")) return true;
  if (request.headers.has("next-router-segment-prefetch")) return true;
  const purpose = `${request.headers.get("purpose") || ""} ${request.headers.get("sec-purpose") || ""}`;
  if (purpose.toLowerCase().includes("prefetch")) return true;
  const accept = request.headers.get("accept") || "";
  return accept.includes("text/x-component");
}

function isVersionedStatic(pathname) {
  return pathname.startsWith("/_next/static/");
}

function isNextImageOptimizer(pathname) {
  return pathname === "/_next/image";
}

/**
 * Same-origin `/_next/image` for public menu-photos only.
 * Full request URL (including `url`, `w`, `q`) is the cache key — sizes stay distinct.
 */
function isMenuPhotoImageRequest(url) {
  if (!isNextImageOptimizer(url.pathname)) return false;
  const w = url.searchParams.get("w");
  const q = url.searchParams.get("q");
  const src = url.searchParams.get("url");
  if (!w || !q || !src) return false;
  if (!/^\d+$/.test(w) || !/^\d+$/.test(q)) return false;
  return isMenuPhotosPublicUrl(src);
}

function isMenuPhotosPublicUrl(raw) {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return false;
  }
  if (decoded.includes("..")) return false;
  if (!decoded.includes("/storage/v1/object/public/menu-photos/")) return false;
  try {
    if (decoded.startsWith("/sb/storage/v1/object/public/menu-photos/")) return true;
    const parsed = new URL(decoded);
    if (parsed.protocol !== "https:") return false;
    if (parsed.hostname.endsWith(".supabase.co")) return true;
    if (parsed.hostname === "nfcmenu.pro" && parsed.pathname.startsWith("/sb/storage/v1/object/public/menu-photos/")) {
      return true;
    }
    return false;
  } catch {
    // Relative /sb/... already handled; reject anything else unparseable as absolute.
    return decoded.startsWith("/sb/storage/v1/object/public/menu-photos/");
  }
}

function isDefaultPwaIcon(pathname) {
  return /^\/icons\/icon-(180|192|512)\.png$/.test(pathname);
}

function isVenuePwaIcon(pathname) {
  return /^\/m\/[a-z0-9]+(?:-[a-z0-9]+)*\/(icon|apple-icon)\/?$/.test(pathname);
}

function isPublicDocument(request) {
  return request.mode === "navigate" || request.destination === "document";
}

function canStore(request, response) {
  if (!response || response.ok !== true || response.type !== "basic") return false;
  if (hasCredentialHeaders(request)) return false;
  if (response.headers.has("set-cookie")) return false;
  return true;
}

function canStoreMenuImage(request, response) {
  if (!canStore(request, response)) return false;
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("image/")) return false;
  // Reject empty bodies when length is known (opaque/missing length still allowed if type is image/*).
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null && lengthHeader !== undefined && lengthHeader !== "") {
    const length = Number(lengthHeader);
    if (!Number.isFinite(length) || length <= 0) return false;
  }
  return true;
}

async function cacheFirstMenuImage(request) {
  const cache = await caches.open(MENU_IMAGE_CACHE);
  // Default match uses the full URL (search params) and respects Vary (e.g. Accept → AVIF vs WebP).
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (canStoreMenuImage(request, response)) {
    await cache.put(request, response.clone());
    await trimCache(cache, MENU_IMAGE_CACHE_MAX_ENTRIES);
  }
  return response;
}

/** Drop oldest entries (Cache.keys insertion order) when over the cap. */
async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const excess = keys.length - maxEntries;
  for (let index = 0; index < excess; index += 1) {
    await cache.delete(keys[index]);
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (canStore(request, response)) await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (canStore(request, response)) await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error("offline");
  }
}

async function networkOrOffline(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(OFFLINE_CACHE);
    const offline = await cache.match("/offline.html");
    if (offline) return offline;
    throw new Error("offline");
  }
}

/** Guest push: order-ready (default) or venue_marketing (typed payload). Plain text only. */
self.addEventListener("push", (event) => {
  event.waitUntil(handlePushEvent(event));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = resolveNotificationUrl(event.notification);
  event.waitUntil(openOrFocusClient(targetUrl));
});

async function handlePushEvent(event) {
  // Default: order-ready — fixed RU copy (do not surface arbitrary payload title/body).
  let title = "ВАШ ЗАКАЗ ГОТОВ";
  let body = "Можете забирать!";
  let url = "/";
  let parsedJson = false;
  let kind = "order-ready";

  if (event.data) {
    try {
      const payload = event.data.json();
      parsedJson = true;
      if (payload && typeof payload === "object") {
        if (typeof payload.url === "string" && payload.url.trim()) {
          url = sanitizeOpenPath(payload.url);
        }

        if (payload.type === "venue_marketing") {
          kind = "venue_marketing";
          // Old payload keeps venue name in title and promo in body. Chrome/PWA
          // already shows the venue as the app signature, so use promo as title
          // and leave body empty. Empty payload title is not used: old SW maps
          // a missing title to "NFCMENU", and showNotification requires a string.
          title = sanitizeNotificationText(
            firstString(payload.body, payload.text, payload.title),
            180,
            "Специальное предложение",
          );
          body = "";
        }
        // Missing / unknown / non-string type → keep order-ready title/body.
      }
    } catch {
      // Ignore non-JSON / text payloads for visible copy; URL stays default.
    }
  }

  // Safe diagnostics only — no payload body / full path query with secrets.
  console.info("[guest-push-sw]", {
    stage: "push.received",
    kind,
    hasData: Boolean(event.data),
    parsedJson,
    openPathOk: url.startsWith("/m/"),
  });

  const tag =
    kind === "venue_marketing"
      ? `nfcmenu-venue-marketing:${url}`
      : `nfcmenu-order-ready:${url}`;

  // Same options as before (no HTML); tag separates marketing from order-ready.
  await self.registration.showNotification(title, {
    body,
    data: { url },
    lang: "ru",
    renotify: false,
    tag,
  });
}

/** First non-empty string among candidates (plain values only). */
function firstString() {
  for (let index = 0; index < arguments.length; index += 1) {
    const value = arguments[index];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/**
 * Plain-text only for notification title/body — strip tags, control chars, harden length.
 * Never interpret HTML or execute code from the payload.
 */
function sanitizeNotificationText(raw, maxLen, fallback) {
  const limit = typeof maxLen === "number" && maxLen > 0 ? maxLen : 120;
  const safeFallback =
    typeof fallback === "string" && fallback.trim() ? fallback.trim() : "NFCMENU";
  let text = typeof raw === "string" ? raw : "";
  text = text.replace(/<[^>]*>/g, " ");
  text = text.replace(/[\u0000-\u001F\u007F]/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return safeFallback;
  if (text.length > limit) text = text.slice(0, limit).trim();
  return text || safeFallback;
}

function resolveNotificationUrl(notification) {
  const raw =
    notification && notification.data && typeof notification.data.url === "string"
      ? notification.data.url
      : "/";
  return sanitizeOpenPath(raw);
}

function sanitizeOpenPath(raw) {
  const value = String(raw || "").trim().split("#")[0];
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("://")) return "/";
  const pathOnly = value.split("?")[0];
  if (!/^\/m\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/i.test(pathOnly)) return "/";
  return value;
}

async function openOrFocusClient(targetUrl) {
  const absolute = new URL(targetUrl, self.location.origin).href;
  const target = new URL(absolute);
  const clientsList = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  const sameOrigin = [];
  for (const client of clientsList) {
    if (!client || typeof client.url !== "string") continue;
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin !== self.location.origin) continue;
      sameOrigin.push({ client, clientUrl });
    } catch {
      // skip
    }
  }

  // 1) Exact order tracker page already open.
  const exact = sameOrigin.find(({ clientUrl }) => urlsMatchOrderPage(clientUrl, target));
  if (exact && "focus" in exact.client) {
    await exact.client.focus();
    return;
  }

  // 2) Prefer public menu windows (/m/...) over /admin|/superadmin.
  const menuClient =
    sameOrigin.find(({ clientUrl }) => isPublicMenuPath(clientUrl.pathname)) ||
    sameOrigin.find(({ clientUrl }) => !isPrivateAppPath(clientUrl.pathname)) ||
    null;

  if (menuClient && "focus" in menuClient.client) {
    await menuClient.client.focus();
    if ("navigate" in menuClient.client && typeof menuClient.client.navigate === "function") {
      try {
        await menuClient.client.navigate(absolute);
        return;
      } catch {
        // fall through to openWindow
      }
    }
  }

  if (self.clients.openWindow) {
    await self.clients.openWindow(absolute);
  }
}

function isPublicMenuPath(pathname) {
  return /^\/m\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/i.test(pathname);
}

function isPrivateAppPath(pathname) {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/superadmin" ||
    pathname.startsWith("/superadmin/")
  );
}

function urlsMatchOrderPage(clientUrl, targetUrl) {
  if (clientUrl.origin !== targetUrl.origin) return false;
  const clientPath = clientUrl.pathname.replace(/\/$/, "") || "/";
  const targetPath = targetUrl.pathname.replace(/\/$/, "") || "/";
  if (clientPath !== targetPath) return false;
  return clientUrl.searchParams.get("order") === targetUrl.searchParams.get("order");
}
