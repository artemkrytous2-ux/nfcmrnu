/**
 * Browser-only helpers for KASSA cashier Web Push.
 * Do not import server/service-role modules from here.
 */

const DISMISS_KEY = "nfcmenu:kassa-push-dismiss";
const ENDPOINT_KEY = "nfcmenu:kassa-push-endpoint";

export function kassaPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function getKassaNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return Notification.permission;
}

export function isKassaPushPromptDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissKassaPushPrompt() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // ignore
  }
}

export function rememberKassaPushEndpoint(endpoint: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ENDPOINT_KEY, endpoint);
  } catch {
    // ignore
  }
}

export function readRememberedKassaPushEndpoint(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ENDPOINT_KEY);
  } catch {
    return null;
  }
}

export function clearRememberedKassaPushEndpoint() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ENDPOINT_KEY);
  } catch {
    // ignore
  }
}

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

async function fetchKassaVapidPublicKey(accessToken: string): Promise<string | null> {
  const response = await fetch("/api/kassa/push/vapid-public-key", {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; publicKey?: string }
    | null;
  if (!response.ok || !payload?.ok || typeof payload.publicKey !== "string") return null;
  const key = payload.publicKey.trim();
  return key || null;
}

/**
 * Request permission (only when caller invokes after a user gesture),
 * subscribe via PushManager, POST to kassa subscribe API.
 */
export async function subscribeKassaPush(accessToken: string): Promise<
  | { ok: true; endpoint: string }
  | { ok: false; reason: "unsupported" | "denied" | "vapid" | "subscribe" | "save" | "auth" }
> {
  if (!kassaPushSupported()) return { ok: false, reason: "unsupported" };
  if (!accessToken) return { ok: false, reason: "auth" };

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") return { ok: false, reason: "denied" };

  const publicKey = await fetchKassaVapidPublicKey(accessToken);
  if (!publicKey) return { ok: false, reason: "vapid" };

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    } catch {
      return { ok: false, reason: "subscribe" };
    }
  }

  const json = subscription.toJSON();
  const endpoint = typeof json.endpoint === "string" ? json.endpoint : "";
  const p256dh = json.keys && typeof json.keys.p256dh === "string" ? json.keys.p256dh : "";
  const auth = json.keys && typeof json.keys.auth === "string" ? json.keys.auth : "";
  if (!endpoint || !p256dh || !auth) return { ok: false, reason: "subscribe" };

  const response = await fetch("/api/kassa/push/subscribe", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
    cache: "no-store",
  });

  if (!response.ok) return { ok: false, reason: "save" };

  rememberKassaPushEndpoint(endpoint);
  return { ok: true, endpoint };
}

/** Best-effort unsubscribe current device (server row + PushManager). */
export async function unsubscribeKassaPush(accessToken: string | null): Promise<void> {
  if (typeof window === "undefined") return;

  let endpoint = readRememberedKassaPushEndpoint();

  try {
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        endpoint = subscription.endpoint || endpoint;
        try {
          await subscription.unsubscribe();
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }

  if (accessToken && endpoint) {
    try {
      await fetch("/api/kassa/push/subscribe", {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ endpoint }),
        cache: "no-store",
      });
    } catch {
      // best-effort
    }
  }

  clearRememberedKassaPushEndpoint();
}
