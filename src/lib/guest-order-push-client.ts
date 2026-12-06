/**
 * Browser-only helpers for guest order ready Web Push.
 * Do not import from server modules.
 */

export type GuestPushUiState = "unavailable" | "prompt" | "pending" | "subscribed" | "denied";

export function guestPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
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

export async function subscribeGuestOrderPush(input: {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  vapidPublicKey: string;
}): Promise<{ ok: true } | { ok: false; message: string; denied?: boolean }> {
  if (!guestPushSupported()) {
    return { ok: false, message: "Уведомления на этом устройстве недоступны" };
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return {
      ok: false,
      denied: true,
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
