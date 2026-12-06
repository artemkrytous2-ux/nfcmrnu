/**
 * Browser-only helpers for guest order ready Web Push.
 * Do not import from server modules.
 */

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
    if (!response.ok || !payload?.ok || typeof payload.publicKey !== "string") return null;
    const key = payload.publicKey.trim();
    return key || null;
  } catch {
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
    return { ok: false, message: "Уведомления на этом устройстве недоступны" };
  }

  const current: NotificationPermission = Notification.permission;
  if (current === "denied") {
    return {
      ok: false,
      denied: true,
      message: "Уведомления выключены в настройках браузера",
    };
  }

  let permission: NotificationPermission = current;
  if (permission !== "granted") {
    if (input.silentIfGranted) {
      return { ok: false, message: "Нет разрешения на уведомления" };
    }
    permission = await Notification.requestPermission();
  }

  if (permission !== "granted") {
    return {
      ok: false,
      denied: permission === "denied",
      message: "Разрешение на уведомления не получено",
    };
  }

  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(input.vapidPublicKey),
    }));

  const json = subscription.toJSON();
  const endpoint = typeof json.endpoint === "string" ? json.endpoint : "";
  const p256dh = json.keys && typeof json.keys.p256dh === "string" ? json.keys.p256dh : "";
  const auth = json.keys && typeof json.keys.auth === "string" ? json.keys.auth : "";
  if (!endpoint || !p256dh || !auth) {
    return { ok: false, message: "Не удалось создать подписку" };
  }

  const response = await fetch(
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

  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; message?: string }
    | null;

  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      message: payload?.message?.trim() || "Не удалось сохранить подписку",
    };
  }

  markDeviceGuestPushOptedIn();
  return { ok: true };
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
