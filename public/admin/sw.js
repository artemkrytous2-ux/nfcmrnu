/**
 * NFCMENU owner cabinet Service Worker — scope `/admin/` only.
 * Isolated from guest `/sw.js` and kassa `/kassa/sw.js`.
 * Handles owner new-order Web Push only (not marketing / guest ready).
 */
const ADMIN_HOME = "/admin";
const ICON_192 = "/icons/icon-192.png";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  event.waitUntil(handleOwnerPushEvent(event));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = resolveOwnerNotificationUrl(event.notification);
  event.waitUntil(openOrFocusAdminClient(targetUrl));
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(handleOwnerPushSubscriptionChange(event));
});

async function handleOwnerPushEvent(event) {
  const title = "Новый заказ";
  let body = "Откройте кассу";
  let url = ADMIN_HOME;
  let code = "";

  if (event.data) {
    try {
      const payload = event.data.json();
      if (payload && typeof payload === "object") {
        if (typeof payload.url === "string" && payload.url.trim()) {
          url = sanitizeOwnerOpenPath(payload.url);
        }
        if (typeof payload.code === "string" && /^[0-9A-Fa-f]{6,12}$/.test(payload.code.trim())) {
          code = payload.code.trim().toUpperCase();
        }
      }
    } catch {
      // ignore
    }
  }

  if (code) body = `#${code}`;

  const iconUrl = new URL(ICON_192, self.location.origin).href;

  await self.registration.showNotification(title, {
    body,
    data: { url },
    lang: "ru",
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200],
    icon: iconUrl,
    badge: iconUrl,
    tag: `nfcmenu-owner-order:${url}`,
  });
}

async function handleOwnerPushSubscriptionChange(event) {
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

  let subscriptionJson = null;
  if (publicKey) {
    try {
      const applicationServerKey = urlBase64ToUint8Array(publicKey);
      const subscription =
        event.newSubscription ||
        (await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        }));
      subscriptionJson = subscription ? subscription.toJSON() : null;
    } catch {
      subscriptionJson = null;
    }
  }

  const clientsList = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of clientsList) {
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin !== self.location.origin) continue;
      if (!clientUrl.pathname.startsWith("/admin")) continue;
      client.postMessage({
        type: "owner-push-subscription-change",
        subscription: subscriptionJson,
      });
    } catch {
      // next
    }
  }
}

function resolveOwnerNotificationUrl(notification) {
  const raw =
    notification && notification.data && typeof notification.data.url === "string"
      ? notification.data.url
      : ADMIN_HOME;
  return sanitizeOwnerOpenPath(raw);
}

/** Allow /admin or /kassa/?order=uuid (deep link into касса). */
function sanitizeOwnerOpenPath(raw) {
  const value = String(raw || "").trim().split("#")[0];
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("://")) {
    return ADMIN_HOME;
  }

  let pathname = "/";
  let orderId = "";
  try {
    const parsed = new URL(value, self.location.origin);
    pathname = parsed.pathname || "/";
    orderId = (parsed.searchParams.get("order") || "").trim().toLowerCase();
  } catch {
    return ADMIN_HOME;
  }

  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  if (pathname === "/kassa" || pathname === "/kassa/") {
    if (orderId && uuidRe.test(orderId)) return `/kassa/?order=${orderId}`;
    return "/kassa/";
  }

  if (pathname === "/admin" || pathname === "/admin/") {
    if (orderId && uuidRe.test(orderId)) return `/admin?order=${orderId}`;
    return ADMIN_HOME;
  }

  return ADMIN_HOME;
}

async function openOrFocusAdminClient(targetUrl) {
  const absolute = new URL(targetUrl, self.location.origin).href;
  const clientsList = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  for (const client of clientsList) {
    if (!client || typeof client.url !== "string") continue;
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin !== self.location.origin) continue;
      if (
        !clientUrl.pathname.startsWith("/admin") &&
        !clientUrl.pathname.startsWith("/kassa")
      ) {
        continue;
      }
      await client.focus();
      if ("navigate" in client && typeof client.navigate === "function") {
        await client.navigate(absolute);
      } else {
        client.postMessage({ type: "owner-open-order", url: targetUrl });
      }
      return;
    } catch {
      // next
    }
  }

  if (self.clients.openWindow) {
    await self.clients.openWindow(absolute);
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
