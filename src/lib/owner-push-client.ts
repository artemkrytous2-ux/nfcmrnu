/**
 * Browser-only owner cabinet Web Push (`/admin/sw.js` scope `/admin/`).
 * Never uses guest `/sw.js` or kassa `/kassa/sw.js`.
 */

const ENDPOINT_KEY = "nfcmenu:owner-push-endpoint";
const ADMIN_SW_URL = "/admin/sw.js";
const ADMIN_SW_SCOPE = "/admin/";

export type OwnerPushFailReason =
  | "unsupported"
  | "denied"
  | "vapid"
  | "sw"
  | "subscribe"
  | "save"
  | "auth"
  | "inactive";

export type OwnerPushResult =
  | { ok: true; endpoint: string }
  | { ok: false; reason: OwnerPushFailReason; message: string };

export function ownerPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function ownerPushFailMessage(reason: OwnerPushFailReason): string {
  switch (reason) {
    case "unsupported":
      return "Этот браузер не поддерживает push-уведомления";
    case "denied":
      return "Разрешение на уведомления отклонено в настройках браузера";
    case "vapid":
      return "Уведомления на сервере ещё не настроены";
    case "sw":
      return "Не удалось подключить Service Worker кабинета. Обновите страницу";
    case "subscribe":
      return "Не удалось создать подписку (на Android попробуйте сбросить данные сайта)";
    case "save":
      return "Подписка не сохранилась на сервере (нужна миграция 88?)";
    case "auth":
      return "Сессия истекла — войдите снова";
    case "inactive":
      return "Подписка неактивна на сервере";
    default:
      return "Не удалось включить уведомления";
  }
}

function rememberEndpoint(endpoint: string) {
  try {
    window.localStorage.setItem(ENDPOINT_KEY, endpoint);
  } catch {
    // ignore
  }
}

function readEndpoint(): string | null {
  try {
    return window.localStorage.getItem(ENDPOINT_KEY);
  } catch {
    return null;
  }
}

function clearEndpoint() {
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

function buffersEqual(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a) return false;
  const view = new Uint8Array(a);
  if (view.length !== b.length) return false;
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

async function waitForWorker(worker: ServiceWorker | null, timeoutMs = 12000) {
  if (!worker) return null;
  if (worker.state === "activated") return worker;
  return new Promise<ServiceWorker | null>((resolve) => {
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

export async function ensureOwnerAdminServiceWorker(): Promise<
  | { ok: true; registration: ServiceWorkerRegistration }
  | { ok: false; reason: "unsupported" | "sw" }
> {
  if (!ownerPushSupported()) return { ok: false, reason: "unsupported" };
  try {
    let registration = await navigator.serviceWorker.getRegistration(ADMIN_SW_SCOPE);
    const script =
      registration?.active?.scriptURL ||
      registration?.waiting?.scriptURL ||
      registration?.installing?.scriptURL ||
      "";
    if (!registration || !script.includes("/admin/sw.js")) {
      registration = await navigator.serviceWorker.register(ADMIN_SW_URL, {
        scope: ADMIN_SW_SCOPE,
        updateViaCache: "none",
      });
    }
    const active =
      registration.active ||
      (await waitForWorker(registration.installing)) ||
      (await waitForWorker(registration.waiting)) ||
      registration.active;
    if (!active || !active.scriptURL.includes("/admin/sw.js")) {
      return { ok: false, reason: "sw" };
    }
    return { ok: true, registration };
  } catch {
    return { ok: false, reason: "sw" };
  }
}

async function fetchVapidPublicKey(): Promise<string | null> {
  try {
    const response = await fetch("/api/push/vapid-public-key", { cache: "no-store" });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; publicKey?: string }
      | null;
    if (!response.ok || !payload?.ok || typeof payload.publicKey !== "string") return null;
    return payload.publicKey.trim() || null;
  } catch {
    return null;
  }
}

export async function getOwnerPushStatus(accessToken: string): Promise<{
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  local: boolean;
  serverActive: boolean;
  active: boolean;
  endpoint: string | null;
}> {
  const permission =
    typeof Notification === "undefined" ? "unsupported" : Notification.permission;
  if (!ownerPushSupported() || !accessToken) {
    return {
      supported: ownerPushSupported(),
      permission,
      local: false,
      serverActive: false,
      active: false,
      endpoint: null,
    };
  }

  const sw = await ensureOwnerAdminServiceWorker();
  if (!sw.ok) {
    return {
      supported: true,
      permission,
      local: false,
      serverActive: false,
      active: false,
      endpoint: null,
    };
  }

  let subscription: PushSubscription | null = null;
  try {
    subscription = await sw.registration.pushManager.getSubscription();
  } catch {
    subscription = null;
  }
  const endpoint = subscription?.endpoint ?? readEndpoint();
  const local = Boolean(subscription?.endpoint);
  let serverActive = false;
  if (endpoint && permission === "granted") {
    try {
      const response = await fetch(
        `/api/owner/push/status?endpoint=${encodeURIComponent(endpoint)}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: "no-store",
        },
      );
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; active?: boolean }
        | null;
      serverActive = response.ok && payload?.ok === true && payload.active === true;
    } catch {
      serverActive = false;
    }
  }

  return {
    supported: true,
    permission,
    local,
    serverActive,
    endpoint,
    active: permission === "granted" && local && serverActive,
  };
}

export async function subscribeOwnerPush(accessToken: string): Promise<OwnerPushResult> {
  if (!ownerPushSupported()) {
    return { ok: false, reason: "unsupported", message: ownerPushFailMessage("unsupported") };
  }
  if (!accessToken) {
    return { ok: false, reason: "auth", message: ownerPushFailMessage("auth") };
  }

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    return { ok: false, reason: "denied", message: ownerPushFailMessage("denied") };
  }

  const publicKey = await fetchVapidPublicKey();
  if (!publicKey) {
    return { ok: false, reason: "vapid", message: ownerPushFailMessage("vapid") };
  }
  const applicationServerKey = urlBase64ToUint8Array(publicKey);

  const sw = await ensureOwnerAdminServiceWorker();
  if (!sw.ok) {
    return { ok: false, reason: "sw", message: ownerPushFailMessage("sw") };
  }

  let subscription: PushSubscription | null = null;
  try {
    subscription = await sw.registration.pushManager.getSubscription();
    if (subscription) {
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
    return { ok: false, reason: "subscribe", message: ownerPushFailMessage("subscribe") };
  }

  const json = subscription.toJSON();
  const endpoint = typeof json.endpoint === "string" ? json.endpoint : "";
  const p256dh = json.keys && typeof json.keys.p256dh === "string" ? json.keys.p256dh : "";
  const auth = json.keys && typeof json.keys.auth === "string" ? json.keys.auth : "";
  if (!endpoint || !p256dh || !auth) {
    return { ok: false, reason: "subscribe", message: ownerPushFailMessage("subscribe") };
  }

  const response = await fetch("/api/owner/push/subscribe", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
    cache: "no-store",
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    return {
      ok: false,
      reason: "save",
      message:
        typeof payload?.message === "string" ? payload.message : ownerPushFailMessage("save"),
    };
  }

  rememberEndpoint(endpoint);
  const status = await getOwnerPushStatus(accessToken);
  if (!status.active) {
    return { ok: false, reason: "inactive", message: ownerPushFailMessage("inactive") };
  }
  return { ok: true, endpoint };
}

export async function unsubscribeOwnerPush(accessToken: string | null): Promise<void> {
  if (typeof window === "undefined") return;
  let endpoint = readEndpoint();
  try {
    const sw = await ensureOwnerAdminServiceWorker();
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
      await fetch("/api/owner/push/subscribe", {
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
  clearEndpoint();
}

export function listenOwnerPushSubscriptionChange(
  getAccessToken: () => Promise<string | null>,
): () => void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return () => undefined;
  }
  const onMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if ((data as { type?: unknown }).type !== "owner-push-subscription-change") return;
    void (async () => {
      const token = await getAccessToken();
      if (!token) return;
      await subscribeOwnerPush(token);
    })();
  };
  navigator.serviceWorker.addEventListener("message", onMessage);
  return () => navigator.serviceWorker.removeEventListener("message", onMessage);
}
