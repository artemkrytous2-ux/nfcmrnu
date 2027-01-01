/**
 * NFCMENU owner cabinet Service Worker — scope `/admin/` only.
 * Isolated from guest `/sw.js` and kassa `/kassa/sw.js`.
 * New-order Web Push for the owner cabinet is disabled (kassa handles alerts).
 * Push events are acknowledged without showing a notification so leftover
 * subscriptions cannot surface duplicate order alerts.
 */
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  // Consume the push without UI — owner cabinet must not alert on new orders.
  event.waitUntil(Promise.resolve());
});

self.addEventListener("pushsubscriptionchange", (event) => {
  // Do not re-subscribe or notify clients to re-enable owner order push.
  event.waitUntil(
    (async () => {
      try {
        const existing = await self.registration.pushManager.getSubscription();
        if (existing) await existing.unsubscribe();
      } catch {
        // ignore
      }
    })(),
  );
});
