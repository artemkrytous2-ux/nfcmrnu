/**
 * Browser-only helpers for guest venue marketing Web Push (migration 83).
 * Do not import from server modules.
 *
 * Unified Push model: reuses the existing PushManager subscription created by
 * order-ready opt-in. Never calls Notification.requestPermission or
 * PushManager.subscribe / unsubscribe.
 */

import { logGuestPush, pushEndpointHost } from "@/lib/guest-push-log";

const MARKETING_CONSENT_PREFIX = "nfcmenu:guest-venue-marketing-ok:";

export type GuestVenuePushClientResult =
  | { ok: true }
  | { ok: false; message: string; denied?: boolean; missingSubscription?: boolean };

/** Device+venue flag set only after the guest taps «Подключить» and marketing upsert succeeds. */
export function isGuestVenueMarketingOptedIn(slug: string): boolean {
  if (typeof window === "undefined") return false;
  const clean = slug.trim().toLowerCase();
  if (!clean) return false;
  try {
    return window.localStorage.getItem(`${MARKETING_CONSENT_PREFIX}${clean}`) === "1";
  } catch {
    return false;
  }
}

export function markGuestVenueMarketingOptedIn(slug: string) {
  if (typeof window === "undefined") return;
  const clean = slug.trim().toLowerCase();
  if (!clean) return;
  try {
    window.localStorage.setItem(`${MARKETING_CONSENT_PREFIX}${clean}`, "1");
  } catch {
    // ignore quota / private mode
  }
}

export function guestVenuePushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/**
 * Register marketing consent for this venue using the existing browser Push
 * subscription (same endpoint/keys as order-ready). Does not create a new
 * PushManager subscription or request permission.
 */
export async function subscribeGuestVenueMarketingPush(input: {
  slug: string;
}): Promise<GuestVenuePushClientResult> {
  if (!guestVenuePushSupported()) {
    return { ok: false, message: "Уведомления на этом устройстве недоступны" };
  }

  const slug = input.slug.trim().toLowerCase();
  if (!slug) {
    return { ok: false, message: "Некорректный адрес страницы" };
  }

  const permission = Notification.permission;
  if (permission === "denied") {
    return {
      ok: false,
      denied: true,
      message: "Уведомления выключены в настройках браузера",
    };
  }
  if (permission !== "granted") {
    return {
      ok: false,
      missingSubscription: true,
      message: "Сначала включите уведомления о готовности заказа",
    };
  }

  const keys = await readExistingPushSubscriptionKeys();
  if (!keys) {
    return {
      ok: false,
      missingSubscription: true,
      message: "Сначала включите уведомления о готовности заказа",
    };
  }

  let response: Response;
  try {
    response = await fetch(`/api/m/${encodeURIComponent(slug)}/venue-push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subscription: {
          endpoint: keys.endpoint,
          keys: { p256dh: keys.p256dh, auth: keys.auth },
        },
      }),
      cache: "no-store",
    });
  } catch (error) {
    logGuestPush("venue.client.subscribe_network", { slugLen: slug.length }, error);
    return { ok: false, message: "Не удалось сохранить подписку" };
  }

  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; message?: string }
    | null;

  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      message: payload?.message?.trim() || "Не удалось сохранить подписку",
    };
  }

  markGuestVenueMarketingOptedIn(slug);
  logGuestPush("venue.client.subscribe_ok", {
    slugLen: slug.length,
    endpointHost: pushEndpointHost(keys.endpoint),
  });
  return { ok: true };
}

/**
 * Soft-unsubscribe marketing for this venue on the server.
 * Does NOT call PushManager.unsubscribe — the same browser subscription may
 * still be used for order-ready notifications.
 */
export async function unsubscribeGuestVenueMarketingPush(input: {
  slug: string;
}): Promise<GuestVenuePushClientResult> {
  if (!guestVenuePushSupported()) {
    return { ok: false, message: "Уведомления на этом устройстве недоступны" };
  }

  const slug = input.slug.trim().toLowerCase();
  if (!slug) {
    return { ok: false, message: "Некорректный адрес страницы" };
  }

  const keys = await readExistingPushSubscriptionKeys();
  if (!keys) {
    return {
      ok: false,
      missingSubscription: true,
      message: "Подписка на этом устройстве не найдена",
    };
  }

  let response: Response;
  try {
    response = await fetch(`/api/m/${encodeURIComponent(slug)}/venue-push/unsubscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: keys.endpoint }),
      cache: "no-store",
    });
  } catch (error) {
    logGuestPush("venue.client.unsub_network", { slugLen: slug.length }, error);
    return { ok: false, message: "Не удалось отписаться" };
  }

  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; message?: string }
    | null;

  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      message: payload?.message?.trim() || "Не удалось отписаться",
    };
  }

  logGuestPush("venue.client.unsub_ok", {
    slugLen: slug.length,
    endpointHost: pushEndpointHost(keys.endpoint),
  });
  return { ok: true };
}

/**
 * Read endpoint/keys from an existing PushManager subscription only.
 * Never creates or replaces a subscription.
 */
async function readExistingPushSubscriptionKeys(): Promise<{
  endpoint: string;
  p256dh: string;
  auth: string;
} | null> {
  try {
    const registration =
      (await navigator.serviceWorker.getRegistration("/")) ??
      (await navigator.serviceWorker.ready);
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return null;

    const json = subscription.toJSON();
    const endpoint =
      (typeof json.endpoint === "string" && json.endpoint) || subscription.endpoint || "";
    const p256dh =
      (json.keys && typeof json.keys.p256dh === "string" && json.keys.p256dh) ||
      encodePushKey(subscription.getKey("p256dh"));
    const auth =
      (json.keys && typeof json.keys.auth === "string" && json.keys.auth) ||
      encodePushKey(subscription.getKey("auth"));
    if (!endpoint || !p256dh || !auth) return null;

    return { endpoint, p256dh, auth };
  } catch (error) {
    logGuestPush("venue.client.read_subscription_failed", {}, error);
    return null;
  }
}

function encodePushKey(buffer: ArrayBuffer | null): string {
  if (!buffer) return "";
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
