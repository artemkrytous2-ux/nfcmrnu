/**
 * Browser-only helpers for KASSA cashier Web Push.
 * Always binds PushManager to `/kassa/sw.js` (never guest `/sw.js`).
 */

const DISMISS_KEY = "nfcmenu:kassa-push-dismiss";
const ENDPOINT_KEY = "nfcmenu:kassa-push-endpoint";
const KASSA_SW_URL = "/kassa/sw.js";
const KASSA_SW_SCOPE = "/kassa/";

export type KassaPushFailReason =
  | "unsupported"
  | "denied"
  | "vapid"
  | "sw"
  | "subscribe"
  | "save"
  | "auth"
  | "inactive";

export type KassaPushSubscribeResult =
  | { ok: true; endpoint: string }
  | { ok: false; reason: KassaPushFailReason; message: string };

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

export function kassaPushFailMessage(reason: KassaPushFailReason): string {
  switch (reason) {
    case "unsupported":
      return "Этот браузер не поддерживает push-уведомления";
    case "denied":
      return "Разрешение на уведомления отклонено в настройках браузера";
    case "vapid":
      return "Уведомления на сервере ещё не настроены";
    case "sw":
      return "Не удалось подключить Service Worker кассы. Обновите страницу";
    case "subscribe":
      return "Не удалось создать подписку push (часто на Android: сбросьте данные сайта и включите снова)";
    case "save":
      return "Подписка создана в браузере, но не сохранилась на сервере";
    case "auth":
      return "Сессия истекла — войдите в кассу снова";
    case "inactive":
      return "Подписка неактивна на сервере — включите уведомления снова";
    default:
      return "Не удалось включить уведомления";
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

function buffersEqual(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a) return false;
  const view = new Uint8Array(a);
  if (view.length !== b.length) return false;
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

async function waitForWorker(
  worker: ServiceWorker | null,
  timeoutMs = 12000,
): Promise<ServiceWorker | null> {
  if (!worker) return null;
  if (worker.state === "activated") return worker;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated") {
        window.clearTimeout(timer);
        resolve(worker);
      } else if (worker.state === "redundant") {
        window.clearTimeout(timer);
        resolve(null);
      }
    });
  });
}

/**
 * Ensure the controlling registration is exactly `/kassa/sw.js`.
 * Never uses guest `/sw.js` (scope `/`).
 */
export async function ensureKassaServiceWorkerRegistration(): Promise<
  | { ok: true; registration: ServiceWorkerRegistration }
  | { ok: false; reason: "unsupported" | "sw" }
> {
  if (!kassaPushSupported()) return { ok: false, reason: "unsupported" };

  try {
    let registration = await navigator.serviceWorker.getRegistration(KASSA_SW_SCOPE);
    const scriptOk = (reg: ServiceWorkerRegistration | undefined) => {
      const script =
        reg?.active?.scriptURL || reg?.waiting?.scriptURL || reg?.installing?.scriptURL || "";
      return script.includes("/kassa/sw.js");
    };

    if (!registration || !scriptOk(registration)) {
      registration = await navigator.serviceWorker.register(KASSA_SW_URL, {
        scope: KASSA_SW_SCOPE,
        updateViaCache: "none",
      });
    }

    const active =
      registration.active ||
      (await waitForWorker(registration.installing)) ||
      (await waitForWorker(registration.waiting)) ||
      registration.active;

    if (!active || !active.scriptURL.includes("/kassa/sw.js")) {
      return { ok: false, reason: "sw" };
    }
    // Refuse guest worker if it somehow matched.
    if (active.scriptURL.includes("/sw.js") && !active.scriptURL.includes("/kassa/sw.js")) {
      return { ok: false, reason: "sw" };
    }
    return { ok: true, registration };
  } catch {
    return { ok: false, reason: "sw" };
  }
}

async function fetchVapidPublicKey(accessToken?: string): Promise<string | null> {
  // Prefer public endpoint (safe for SW renew); fall back to cashier route.
  try {
    const publicRes = await fetch("/api/push/vapid-public-key", { cache: "no-store" });
    const publicPayload = (await publicRes.json().catch(() => null)) as
      | { ok?: boolean; publicKey?: string }
      | null;
    if (publicRes.ok && publicPayload?.ok && typeof publicPayload.publicKey === "string") {
      const key = publicPayload.publicKey.trim();
      if (key) return key;
    }
  } catch {
    // fall through
  }

  if (!accessToken) return null;
  try {
    const response = await fetch("/api/kassa/push/vapid-public-key", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; publicKey?: string }
      | null;
    if (!response.ok || !payload?.ok || typeof payload.publicKey !== "string") return null;
    return payload.publicKey.trim() || null;
  } catch {
    return null;
  }
}

async function saveSubscriptionOnServer(
  accessToken: string,
  endpoint: string,
  p256dh: string,
  auth: string,
): Promise<boolean> {
  const response = await fetch("/api/kassa/push/subscribe", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
    cache: "no-store",
  });
  return response.ok;
}

async function serverHasEndpoint(accessToken: string, endpoint: string): Promise<boolean | null> {
  try {
    const response = await fetch(
      `/api/kassa/push/status?endpoint=${encodeURIComponent(endpoint)}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
      },
    );
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; active?: boolean }
      | null;
    if (!response.ok || !payload?.ok) return null;
    return payload.active === true;
  } catch {
    return null;
  }
}

/**
 * Local + server check. `active` only when SW is kassa, permission granted,
 * PushSubscription exists, and server row is present.
 */
export async function getKassaPushStatus(accessToken: string): Promise<{
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  local: boolean;
  serverActive: boolean;
  endpoint: string | null;
  active: boolean;
}> {
  const permission = getKassaNotificationPermission();
  const supported = kassaPushSupported();
  if (!supported || !accessToken) {
    return {
      supported,
      permission,
      local: false,
      serverActive: false,
      endpoint: null,
      active: false,
    };
  }

  const sw = await ensureKassaServiceWorkerRegistration();
  if (!sw.ok) {
    return {
      supported,
      permission,
      local: false,
      serverActive: false,
      endpoint: null,
      active: false,
    };
  }

  let subscription: PushSubscription | null = null;
  try {
    subscription = await sw.registration.pushManager.getSubscription();
  } catch {
    subscription = null;
  }

  const endpoint = subscription?.endpoint ?? readRememberedKassaPushEndpoint();
  const local = Boolean(subscription?.endpoint);
  let serverActive = false;
  if (endpoint && permission === "granted") {
    const remote = await serverHasEndpoint(accessToken, endpoint);
    serverActive = remote === true;
  }

  return {
    supported,
    permission,
    local,
    serverActive,
    endpoint,
    active: permission === "granted" && local && serverActive,
  };
}

/**
 * Request permission (caller must invoke after a user gesture),
 * subscribe via Kassa PushManager only, POST to kassa subscribe API.
 */
export async function subscribeKassaPush(accessToken: string): Promise<KassaPushSubscribeResult> {
  if (!kassaPushSupported()) {
    return { ok: false, reason: "unsupported", message: kassaPushFailMessage("unsupported") };
  }
  if (!accessToken) {
    return { ok: false, reason: "auth", message: kassaPushFailMessage("auth") };
  }

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    return { ok: false, reason: "denied", message: kassaPushFailMessage("denied") };
  }

  const publicKey = await fetchVapidPublicKey(accessToken);
  if (!publicKey) {
    return { ok: false, reason: "vapid", message: kassaPushFailMessage("vapid") };
  }
  const applicationServerKey = urlBase64ToUint8Array(publicKey);

  const sw = await ensureKassaServiceWorkerRegistration();
  if (!sw.ok) {
    return { ok: false, reason: "sw", message: kassaPushFailMessage("sw") };
  }

  let subscription: PushSubscription | null = null;
  try {
    subscription = await sw.registration.pushManager.getSubscription();
    if (subscription) {
      // If key rotated, drop and recreate (Android often keeps stale FCM endpoint).
      const existingKey = subscription.options?.applicationServerKey ?? null;
      if (existingKey && !buffersEqual(existingKey, applicationServerKey)) {
        try {
          await subscription.unsubscribe();
        } catch {
          // ignore
        }
        subscription = null;
      }
    }
    if (!subscription) {
      subscription = await sw.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
  } catch {
    return { ok: false, reason: "subscribe", message: kassaPushFailMessage("subscribe") };
  }

  const json = subscription.toJSON();
  const endpoint = typeof json.endpoint === "string" ? json.endpoint : "";
  const p256dh = json.keys && typeof json.keys.p256dh === "string" ? json.keys.p256dh : "";
  const auth = json.keys && typeof json.keys.auth === "string" ? json.keys.auth : "";
  if (!endpoint || !p256dh || !auth) {
    return { ok: false, reason: "subscribe", message: kassaPushFailMessage("subscribe") };
  }

  const saved = await saveSubscriptionOnServer(accessToken, endpoint, p256dh, auth);
  if (!saved) {
    return { ok: false, reason: "save", message: kassaPushFailMessage("save") };
  }

  rememberKassaPushEndpoint(endpoint);

  const remote = await serverHasEndpoint(accessToken, endpoint);
  if (remote !== true) {
    return { ok: false, reason: "inactive", message: kassaPushFailMessage("inactive") };
  }

  return { ok: true, endpoint };
}

/** Best-effort unsubscribe current Kassa device (server row + PushManager). */
export async function unsubscribeKassaPush(accessToken: string | null): Promise<void> {
  if (typeof window === "undefined") return;

  let endpoint = readRememberedKassaPushEndpoint();

  try {
    const sw = await ensureKassaServiceWorkerRegistration();
    if (sw.ok) {
      const subscription = await sw.registration.pushManager.getSubscription();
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

/**
 * Re-save subscription after SW `pushsubscriptionchange` or wake.
 * No permission prompt (must already be granted).
 */
export async function syncKassaPushSubscription(accessToken: string): Promise<KassaPushSubscribeResult> {
  if (Notification.permission !== "granted") {
    return { ok: false, reason: "denied", message: kassaPushFailMessage("denied") };
  }
  return subscribeKassaPush(accessToken);
}

/** Listen for SW-driven subscription rotation; caller supplies access token getter. */
export function listenKassaPushSubscriptionChange(
  getAccessToken: () => Promise<string | null>,
): () => void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return () => undefined;
  }

  const onMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if ((data as { type?: unknown }).type !== "kassa-push-subscription-change") return;
    void (async () => {
      const token = await getAccessToken();
      if (!token) return;
      await syncKassaPushSubscription(token);
    })();
  };

  navigator.serviceWorker.addEventListener("message", onMessage);
  return () => navigator.serviceWorker.removeEventListener("message", onMessage);
}
