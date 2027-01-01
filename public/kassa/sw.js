/**
 * NFCMENU «КАССА» service worker — separate from guest `/sw.js`.
 * Registered with scope `/kassa/` only (does not control `/`, `/m/*`, `/admin`).
 * Cache namespace: nfcmenu-kassa-*. Never caches /api/* or auth/order payloads.
 */
const STATIC_CACHE = "nfcmenu-kassa-static-v3";
const CURRENT_CACHES = new Set([STATIC_CACHE]);
const KASSA_HOME = "/kassa/";
const OFFLINE_URL = "/kassa-offline.html";
const ICON_192 = "/icons/icon-192.png";
const ICON_512 = "/icons/icon-512.png";

const PRECACHE = [OFFLINE_URL, "/icons/icon-180.png", ICON_192, ICON_512];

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
  // Scope is /kassa/, but still refuse API / credentialed / non-kassa paths.
  if (!url.pathname.startsWith("/kassa")) return;
  if (url.pathname.startsWith("/api/")) return;
  if (hasCredentialHeaders(request)) return;

  if (request.mode === "navigate" || (request.headers.get("accept") || "").includes("text/html")) {
    event.respondWith(networkOrOffline(request));
  }
});

function hasCredentialHeaders(request) {
  return Boolean(request.headers.get("authorization") || request.headers.get("cookie"));
}

async function networkOrOffline(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(STATIC_CACHE);
    const offline = await cache.match(OFFLINE_URL);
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

/**
 * FCM/Android may rotate the subscription. Resubscribe on this registration only
 * (`/kassa/sw.js`) and ask open clients to re-save with auth.
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(handleKassaPushSubscriptionChange(event));
});

async function handleKassaPushEvent(event) {
  const title = "Новый заказ";
  let body = "Откройте кассу";
  let url = KASSA_HOME;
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

  const iconUrl = new URL(ICON_192, self.location.origin).href;
  const badgeUrl = new URL(ICON_192, self.location.origin).href;

  await self.registration.showNotification(title, {
    body,
    data: { url },
    lang: "ru",
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200],
    icon: iconUrl,
    badge: badgeUrl,
    tag: `nfcmenu-kassa-order:${url}`,
  });
}

async function handleKassaPushSubscriptionChange(event) {
  let publicKey = "";
  try {
    const res = await fetch(new URL("/api/push/vapid-public-key", self.location.origin).href, {
      cache: "no-store",
    });
    const payload = await res.json().catch(() => null);
    if (res.ok && payload && payload.ok && typeof payload.publicKey === "string") {
      publicKey = payload.publicKey.trim();
    }
  } catch {
    publicKey = "";
  }

  if (!publicKey) {
    await notifyClientsSubscriptionChange(null);
    return;
  }

  let subscription = null;
  try {
    const applicationServerKey = urlBase64ToUint8Array(publicKey);
    const options = { userVisibleOnly: true, applicationServerKey };
    if (event.newSubscription) {
      subscription = event.newSubscription;
    } else {
      subscription = await self.registration.pushManager.subscribe(options);
    }
  } catch {
    subscription = null;
  }

  await notifyClientsSubscriptionChange(subscription ? subscription.toJSON() : null);
}

async function notifyClientsSubscriptionChange(subscriptionJson) {
  const clientsList = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of clientsList) {
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin !== self.location.origin) continue;
      if (!clientUrl.pathname.startsWith("/kassa")) continue;
      client.postMessage({
        type: "kassa-push-subscription-change",
        subscription: subscriptionJson,
      });
    } catch {
      // try next
    }
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

function resolveKassaNotificationUrl(notification) {
  const raw =
    notification && notification.data && typeof notification.data.url === "string"
      ? notification.data.url
      : KASSA_HOME;
  return sanitizeKassaOpenPath(raw);
}

/** Only relative /kassa with optional ?order=<uuid>. */
function sanitizeKassaOpenPath(raw) {
  const value = String(raw || "").trim().split("#")[0];
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("://")) {
    return KASSA_HOME;
  }

  let pathname = "/";
  let orderId = "";
  try {
    const parsed = new URL(value, self.location.origin);
    pathname = parsed.pathname || "/";
    orderId = (parsed.searchParams.get("order") || "").trim().toLowerCase();
  } catch {
    return KASSA_HOME;
  }

  if (pathname !== "/kassa" && pathname !== "/kassa/") {
    return KASSA_HOME;
  }

  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (orderId && uuidRe.test(orderId)) {
    return `/kassa/?order=${orderId}`;
  }
  return KASSA_HOME;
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
      if (!clientUrl.pathname.startsWith("/kassa")) continue;
      await client.focus();
      if ("navigate" in client && typeof client.navigate === "function") {
        await client.navigate(absolute);
      } else {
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
