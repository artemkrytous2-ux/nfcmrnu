type SiteverifyResponse = {
  success?: boolean;
  hostname?: string;
  challenge_ts?: string;
  action?: string;
  "error-codes"?: string[];
  cdata?: string;
};

/** Прод-хост приложения (см. next.config SITE_HOST). www не используется. */
export const TURNSTILE_ALLOWED_HOSTNAMES = new Set<string>(["nfcmenu.pro"]);

/** Только для local `next dev`: Siteverify hostname с localhost. */
const TURNSTILE_DEV_HOSTNAMES = new Set<string>(["localhost", "127.0.0.1"]);

/** Должен совпадать с `action` виджета на форме гостевого заказа. */
export const TURNSTILE_EXPECTED_ACTION = "guest_order";

const DENY = { ok: false as const, message: "Подтвердите, что вы не робот" };
const DENY_NETWORK = {
  ok: false as const,
  message: "Не удалось проверить защиту от ботов. Попробуйте ещё раз.",
};

export function isAllowedTurnstileHostname(hostname: unknown): hostname is string {
  if (typeof hostname !== "string") return false;
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (TURNSTILE_ALLOWED_HOSTNAMES.has(host)) return true;
  if (process.env.NODE_ENV === "development" && TURNSTILE_DEV_HOSTNAMES.has(host)) {
    return true;
  }
  return false;
}

export function isExpectedTurnstileAction(action: unknown): action is string {
  return typeof action === "string" && action === TURNSTILE_EXPECTED_ACTION;
}

/** Разбор уже полученного JSON Siteverify (для тестов и единой логики отказа). */
export function interpretSiteverifyPayload(payload: unknown): { ok: true } | { ok: false; message: string } {
  if (!payload || typeof payload !== "object") {
    return DENY_NETWORK;
  }

  const body = payload as SiteverifyResponse;
  if (body.success !== true) {
    return DENY;
  }

  if (!isAllowedTurnstileHostname(body.hostname)) {
    return DENY;
  }

  if (!isExpectedTurnstileAction(body.action)) {
    return DENY;
  }

  return { ok: true as const };
}

/** Серверная проверка Cloudflare Turnstile. Секрет только из ENV. */
export async function verifyTurnstileToken(token: string) {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    return { ok: false as const, message: "Проверка безопасности не настроена на сервере" };
  }

  const value = token.trim();
  if (!value || value.length > 2048) {
    return DENY;
  }

  const body = new URLSearchParams();
  body.set("secret", secret);
  body.set("response", value);
  // remoteip не передаём: клиентский X-Forwarded-For недоверен.

  let response: Response;
  try {
    response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
    });
  } catch {
    return DENY_NETWORK;
  }

  if (!response.ok) {
    return DENY_NETWORK;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return DENY_NETWORK;
  }

  return interpretSiteverifyPayload(payload);
}

export function turnstileSiteKey() {
  return process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || "";
}

export function turnstileConfigured() {
  return Boolean(process.env.TURNSTILE_SECRET_KEY?.trim() && turnstileSiteKey());
}
