/**
 * NFCMENU «КАССА» service worker — separate from guest `/sw.js`.
 * Cache namespace: nfcmenu-kassa-*. Never caches /api/* or auth/order payloads.
 */
const STATIC_CACHE = "nfcmenu-kassa-static-v1";
const CURRENT_CACHES = new Set([STATIC_CACHE]);

const PRECACHE = [
  "/kassa-offline.html",
  "/icons/icon-180.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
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
          .filter((key) => key.startsWith("nfcmenu-kassa-") && !CURRENT_CACHES.has(key))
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
  if (url.pathname.startsWith("/api/")) return;
  if (hasCredentialHeaders(request)) return;
  if (isPrivatePath(url.pathname)) return;

  if (isVersionedStatic(url.pathname) || isDefaultIcon(url.pathname)) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  if (request.mode === "navigate" || (request.headers.get("accept") || "").includes("text/html")) {
    event.respondWith(networkOrOffline(request));
  }
});

function hasCredentialHeaders(request) {
  return Boolean(request.headers.get("authorization") || request.headers.get("cookie"));
}

function isPrivatePath(pathname) {
  return (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/admin") ||
    pathname.startsWith("/superadmin") ||
    pathname.startsWith("/sb/")
  );
}

function isVersionedStatic(pathname) {
  return pathname.startsWith("/_next/static/");
}

function isDefaultIcon(pathname) {
  return (
    pathname === "/icons/icon-180.png" ||
    pathname === "/icons/icon-192.png" ||
    pathname === "/icons/icon-512.png" ||
    pathname === "/favicon.ico"
  );
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    void cache.put(request, response.clone());
  }
  return response;
}

async function networkOrOffline(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(STATIC_CACHE);
    const offline = await cache.match("/kassa-offline.html");
    return offline || new Response("Касса недоступна офлайн", { status: 503 });
  }
}

/** KASSA new-order push — fixed RU copy; payload may carry url + code only (no guest PII). */
self.addEventListener("push", (event) => {
  event.waitUntil(handleKassaPushEvent(event));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = resolveKassaNotificationUrl(event.notification);
  event.waitUntil(openOrFocusKassaClient(targetUrl));
});

async function handleKassaPushEvent(event) {
  const title = "Новый заказ";
  let body = "Откройте кассу";
  let url = "/";
  let code = "";

  if (event.data) {
    try {
      const payload = event.data.json();
      if (payload && typeof payload === "object") {
        if (typeof payload.url === "string" && payload.url.trim()) {
          url = sanitizeKassaOpenPath(payload.url);
        }
        if (typeof payload.code === "string" && /^[0-9A-Fa-f]{6,12}$/.test(payload.code.trim())) {
          code = payload.code.trim().toUpperCase();
        }
      }
    } catch {
      // ignore non-JSON
    }
  }

  if (code) body = `#${code}`;

  await self.registration.showNotification(title, {
    body,
    data: { url },
    lang: "ru",
    renotify: true,
    tag: `nfcmenu-kassa-order:${url}`,
  });
}

function resolveKassaNotificationUrl(notification) {
  const raw =
    notification && notification.data && typeof notification.data.url === "string"
      ? notification.data.url
      : "/";
  return sanitizeKassaOpenPath(raw);
}

/** Only relative / or /kassa with optional ?order=<uuid>. */
function sanitizeKassaOpenPath(raw) {
  const value = String(raw || "").trim().split("#")[0];
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("://")) return "/";

  let pathname = "/";
  let orderId = "";
  try {
    const parsed = new URL(value, self.location.origin);
    pathname = parsed.pathname || "/";
    orderId = (parsed.searchParams.get("order") || "").trim().toLowerCase();
  } catch {
    return "/";
  }

  if (pathname !== "/" && pathname !== "/kassa" && pathname !== "/kassa/") {
    return "/";
  }

  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (orderId && uuidRe.test(orderId)) {
    return `/?order=${orderId}`;
  }
  return "/";
}

async function openOrFocusKassaClient(targetUrl) {
  const absolute = new URL(targetUrl, self.location.origin).href;
  const target = new URL(absolute);
  const clientsList = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  for (const client of clientsList) {
    if (!client || typeof client.url !== "string") continue;
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin !== self.location.origin) continue;
      await client.focus();
      if ("navigate" in client && typeof client.navigate === "function") {
        await client.navigate(absolute);
      } else {
        // Fallback: postMessage so open SPA can apply ?order=
        client.postMessage({ type: "kassa-open-order", url: target.pathname + target.search });
      }
      return;
    } catch {
      // try next
    }
  }

  if (self.clients.openWindow) {
    await self.clients.openWindow(absolute);
  }
}
