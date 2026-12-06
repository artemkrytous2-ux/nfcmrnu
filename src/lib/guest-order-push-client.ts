/**
 * Browser-only helpers for guest order ready Web Push.
 * Do not import from server modules.
 */

import { logGuestPush, pushEndpointHost, shortId } from "@/lib/guest-push-log";

export type GuestPushUiState = "unavailable" | "prompt" | "pending" | "subscribed" | "denied";

const DEVICE_OPTED_IN_KEY = "nfcmenu:guest-push-device-ok";
const ORDER_DISMISS_PREFIX = "nfcmenu:guest-push-dismiss:";

export function guestPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function getNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return Notification.permission;
}

/** Rough iOS / iPadOS detection for install / settings copy (not for security). */
export function isLikelyIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  // iPadOS 13+ may report as Mac with touch.
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === "undefined") return false;
  const media = window.matchMedia?.("(display-mode: standalone)")?.matches === true;
  const iosStandalone =
    "standalone" in navigator &&
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return media || iosStandalone;
}

export function isDeviceGuestPushOptedIn(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DEVICE_OPTED_IN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markDeviceGuestPushOptedIn() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEVICE_OPTED_IN_KEY, "1");
  } catch {
    // ignore quota / private mode
  }
}

export function isGuestPushPromptDismissedForOrder(orderId: string): boolean {
  if (typeof window === "undefined") return false;
  const id = orderId.trim().toLowerCase();
  if (!id) return false;
  try {
    return window.sessionStorage.getItem(`${ORDER_DISMISS_PREFIX}${id}`) === "1";
  } catch {
    return false;
  }
}

export function dismissGuestPushPromptForOrder(orderId: string) {
  if (typeof window === "undefined") return;
  const id = orderId.trim().toLowerCase();
  if (!id) return;
  try {
    window.sessionStorage.setItem(`${ORDER_DISMISS_PREFIX}${id}`, "1");
  } catch {
    // ignore
  }
}

export async function fetchVapidPublicKey(): Promise<string | null> {
  try {
    const response = await fetch("/api/push/vapid-public-key", { cache: "no-store" });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; publicKey?: string }
      | null;
    if (!response.ok || !payload?.ok || typeof payload.publicKey !== "string") {
      logGuestPush("client.vapid_fetch_failed", {
        httpStatus: response.status,
        ok: Boolean(payload?.ok),
      });
      return null;
    }
    const key = payload.publicKey.trim();
    if (!key) {
      logGuestPush("client.vapid_empty");
      return null;
    }
    logGuestPush("client.vapid_ok", { publicKeyLen: key.length });
    return key;
  } catch (error) {
    logGuestPush("client.vapid_fetch_error", {}, error);
    return null;
  }
}

/**
 * Create or reuse PushManager subscription and bind it to the order (capability key).
 * Does not call requestPermission when already granted/denied.
 */
export async function subscribeGuestOrderPush(input: {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  vapidPublicKey: string;
  /** When true, never call requestPermission — only bind if already granted. */
  silentIfGranted?: boolean;
}): Promise<{ ok: true } | { ok: false; message: string; denied?: boolean }> {
  if (!guestPushSupported()) {
    logGuestPush("client.unsupported");
    return { ok: false, message: "Уведомления на этом устройстве недоступны" };
  }

  const orderId = input.orderId.trim().toLowerCase();
  const slug = input.slug.trim().toLowerCase();
  logGuestPush("client.subscribe_start", {
    orderId: shortId(orderId),
    slugLen: slug.length,
    silent: Boolean(input.silentIfGranted),
    permission: Notification.permission,
  });

  const current: NotificationPermission = Notification.permission;
  if (current === "denied") {
    logGuestPush("client.permission_denied", { orderId: shortId(orderId) });
    return {
      ok: false,
      denied: true,
      message: "Уведомления выключены в настройках браузера",
    };
  }

  let permission: NotificationPermission = current;
  if (permission !== "granted") {
    if (input.silentIfGranted) {
      logGuestPush("client.silent_skip_not_granted", {
        orderId: shortId(orderId),
        permission,
      });
      return { ok: false, message: "Нет разрешения на уведомления" };
    }
    permission = await Notification.requestPermission();
  }

  if (permission !== "granted") {
    logGuestPush("client.permission_result", {
      orderId: shortId(orderId),
      permission,
    });
    return {
      ok: false,
      denied: permission === "denied",
      message: "Разрешение на уведомления не получено",
    };
  }

  let registration: ServiceWorkerRegistration;
  try {
    registration = await ensurePushServiceWorker();
  } catch (error) {
    logGuestPush("client.sw_ready_failed", { orderId: shortId(orderId) }, error);
    return { ok: false, message: "Не удалось подготовить уведомления" };
  }

  const applicationServerKey = urlBase64ToUint8Array(input.vapidPublicKey);
  let subscription: PushSubscription;
  try {
    subscription = await getOrCreatePushSubscription(registration, applicationServerKey);
  } catch (error) {
    logGuestPush("client.push_subscribe_failed", { orderId: shortId(orderId) }, error);
    return { ok: false, message: "Не удалось создать подписку" };
  }

  const json = subscription.toJSON();
  const endpoint = typeof json.endpoint === "string" ? json.endpoint : "";
  const p256dh = json.keys && typeof json.keys.p256dh === "string" ? json.keys.p256dh : "";
  const auth = json.keys && typeof json.keys.auth === "string" ? json.keys.auth : "";
  if (!endpoint || !p256dh || !auth) {
    logGuestPush("client.subscription_incomplete", {
      orderId: shortId(orderId),
      hasEndpoint: Boolean(endpoint),
      hasP256dh: Boolean(p256dh),
      hasAuth: Boolean(auth),
    });
    return { ok: false, message: "Не удалось создать подписку" };
  }

  logGuestPush("client.post_bind_start", {
    orderId: shortId(orderId),
    endpointHost: pushEndpointHost(endpoint),
  });

  let response: Response;
  try {
    response = await fetch(
      `/api/m/${encodeURIComponent(input.slug)}/orders/${encodeURIComponent(input.orderId)}/push`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: input.idempotencyKey,
          subscription: {
            endpoint,
            keys: { p256dh, auth },
          },
        }),
        cache: "no-store",
      },
    );
  } catch (error) {
    logGuestPush("client.post_bind_network", { orderId: shortId(orderId) }, error);
    return { ok: false, message: "Не удалось сохранить подписку" };
  }

  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; message?: string }
    | null;

  if (!response.ok || payload?.ok !== true) {
    logGuestPush("client.post_bind_failed", {
      orderId: shortId(orderId),
      httpStatus: response.status,
      message: (payload?.message || "").slice(0, 80),
    });
    return {
      ok: false,
      message: payload?.message?.trim() || "Не удалось сохранить подписку",
    };
  }

  markDeviceGuestPushOptedIn();
  logGuestPush("client.subscribe_ok", {
    orderId: shortId(orderId),
    endpointHost: pushEndpointHost(endpoint),
  });
  return { ok: true };
}

async function ensurePushServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (!existing) {
    logGuestPush("client.sw_register");
    await navigator.serviceWorker.register("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  }
  const ready = await navigator.serviceWorker.ready;
  logGuestPush("client.sw_ready", {
    active: Boolean(ready.active),
    controlling: Boolean(navigator.serviceWorker.controller),
  });
  return ready;
}

async function getOrCreatePushSubscription(
  registration: ServiceWorkerRegistration,
  applicationServerKey: BufferSource,
): Promise<PushSubscription> {
  const existing = await registration.pushManager.getSubscription();
  if (existing) {
    if (applicationServerKeysMatch(existing, applicationServerKey)) {
      logGuestPush("client.reuse_subscription", {
        endpointHost: pushEndpointHost(existing.endpoint),
      });
      return existing;
    }
    logGuestPush("client.vapid_mismatch_resubscribe", {
      endpointHost: pushEndpointHost(existing.endpoint),
    });
    await existing.unsubscribe().catch(() => false);
  }

  const created = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey,
  });
  logGuestPush("client.created_subscription", {
    endpointHost: pushEndpointHost(created.endpoint),
  });
  return created;
}

function applicationServerKeysMatch(
  subscription: PushSubscription,
  expected: BufferSource,
): boolean {
  const options = subscription.options as PushSubscriptionOptions & {
    applicationServerKey?: BufferSource | null;
  };
  const current = options.applicationServerKey;
  if (!current) {
    // Some browsers omit the key — keep existing subscription rather than force churn.
    return true;
  }
  return bufferSourcesEqual(current, expected);
}

function bufferSourcesEqual(a: BufferSource, b: BufferSource): boolean {
  const left = toUint8Array(a);
  const right = toUint8Array(b);
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function toUint8Array(value: BufferSource): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

function urlBase64ToUint8Array(base64String: string): BufferSource {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    output[index] = raw.charCodeAt(index);
  }
  return output;
}
