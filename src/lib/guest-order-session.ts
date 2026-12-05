/**
 * Client-safe helpers for guest order status capability + labels.
 * Never store phone, name, comment, or message text.
 * Do not import server/service-role modules from here.
 */

export type GuestOrderStatus = "new" | "accepted" | "done" | "cancelled";

export type GuestOrderSessionRecord = {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  orderCode: string;
  /** on_pickup | manual_transfer — без PII. */
  paymentMethod?: "on_pickup" | "manual_transfer" | "";
  /** @deprecated один канал; предпочтите contactChannels. */
  contactChannel?: "telegram" | "max" | "";
  /** Включённые каналы связи с кассиром на момент заказа. */
  contactChannels?: Array<"telegram" | "max">;
  /**
   * Optional hint from place response (ISO). Not authoritative —
   * always refresh cancelAvailableUntil via status API after reload.
   */
  createdAt?: string;
};

export function guestOrderStatusLabel(status: string): string {
  const value = status.trim().toLowerCase();
  if (value === "new") return "Заказ отправлен";
  if (value === "accepted") return "Готовится";
  if (value === "done") return "Готов";
  if (value === "cancelled") return "Заказ отменён";
  return "Заказ отправлен";
}

export function normalizeGuestOrderStatus(value: string): GuestOrderStatus | null {
  const status = value.trim().toLowerCase();
  if (status === "new" || status === "accepted" || status === "done" || status === "cancelled") {
    return status;
  }
  return null;
}

const ORDER_KEY_PREFIX = "nfcmenu:guest-order:";
const LATEST_KEY_PREFIX = "nfcmenu:guest-order-latest:";

export function guestOrderSessionKey(slug: string, orderId: string) {
  return `${ORDER_KEY_PREFIX}${slug.trim().toLowerCase()}:${orderId.trim().toLowerCase()}`;
}

export function guestOrderLatestSessionKey(slug: string) {
  return `${LATEST_KEY_PREFIX}${slug.trim().toLowerCase()}`;
}

export function saveGuestOrderSession(record: GuestOrderSessionRecord) {
  if (typeof window === "undefined") return;
  const slug = record.slug.trim().toLowerCase();
  const orderId = record.orderId.trim().toLowerCase();
  const idempotencyKey = record.idempotencyKey.trim().toLowerCase();
  const orderCode = record.orderCode.trim();
  if (!slug || !orderId || !idempotencyKey || !orderCode) return;

  const paymentMethod =
    record.paymentMethod === "on_pickup" || record.paymentMethod === "manual_transfer"
      ? record.paymentMethod
      : "";
  const contactChannels = normalizeContactChannels(
    record.contactChannels,
    record.contactChannel,
  );
  const contactChannel = contactChannels[0] ?? "";
  const createdAt =
    typeof record.createdAt === "string" && Number.isFinite(Date.parse(record.createdAt))
      ? new Date(record.createdAt).toISOString()
      : undefined;

  const payload: GuestOrderSessionRecord = {
    slug,
    orderId,
    idempotencyKey,
    orderCode,
    paymentMethod,
    contactChannel,
    contactChannels,
    ...(createdAt ? { createdAt } : {}),
  };

  try {
    window.sessionStorage.setItem(guestOrderSessionKey(slug, orderId), JSON.stringify(payload));
    window.sessionStorage.setItem(guestOrderLatestSessionKey(slug), orderId);
  } catch {
    // Quota / private mode — status restore is best-effort.
  }
}

export function loadLatestGuestOrderSession(slug: string): GuestOrderSessionRecord | null {
  if (typeof window === "undefined") return null;
  const normalizedSlug = slug.trim().toLowerCase();
  if (!normalizedSlug) return null;

  try {
    const latestOrderId = window.sessionStorage.getItem(guestOrderLatestSessionKey(normalizedSlug));
    if (!latestOrderId) return null;
    return loadGuestOrderSession(normalizedSlug, latestOrderId);
  } catch {
    return null;
  }
}

export function loadGuestOrderSession(slug: string, orderId: string): GuestOrderSessionRecord | null {
  if (typeof window === "undefined") return null;
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedOrderId = orderId.trim().toLowerCase();
  if (!normalizedSlug || !normalizedOrderId) return null;

  try {
    const raw = window.sessionStorage.getItem(guestOrderSessionKey(normalizedSlug, normalizedOrderId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GuestOrderSessionRecord>;
    if (
      typeof parsed.slug !== "string" ||
      typeof parsed.orderId !== "string" ||
      typeof parsed.idempotencyKey !== "string" ||
      typeof parsed.orderCode !== "string"
    ) {
      return null;
    }
    if (parsed.slug.trim().toLowerCase() !== normalizedSlug) return null;
    if (parsed.orderId.trim().toLowerCase() !== normalizedOrderId) return null;
    const paymentMethod =
      parsed.paymentMethod === "on_pickup" || parsed.paymentMethod === "manual_transfer"
        ? parsed.paymentMethod
        : "";
    const contactChannels = normalizeContactChannels(
      parsed.contactChannels,
      parsed.contactChannel,
    );
    const contactChannel = contactChannels[0] ?? "";
    const createdAt =
      typeof parsed.createdAt === "string" && Number.isFinite(Date.parse(parsed.createdAt))
        ? new Date(parsed.createdAt).toISOString()
        : undefined;
    return {
      slug: normalizedSlug,
      orderId: normalizedOrderId,
      idempotencyKey: parsed.idempotencyKey.trim().toLowerCase(),
      orderCode: parsed.orderCode.trim(),
      paymentMethod,
      contactChannel,
      contactChannels,
      ...(createdAt ? { createdAt } : {}),
    };
  } catch {
    return null;
  }
}

function normalizeContactChannels(
  channels: unknown,
  legacy: unknown,
): Array<"telegram" | "max"> {
  const list: Array<"telegram" | "max"> = [];
  if (Array.isArray(channels)) {
    for (const value of channels) {
      if (value === "telegram" || value === "max") {
        if (!list.includes(value)) list.push(value);
      }
    }
  }
  if (list.length === 0 && (legacy === "telegram" || legacy === "max")) {
    list.push(legacy);
  }
  return list;
}

export function clearGuestOrderSession(slug: string, orderId: string) {
  if (typeof window === "undefined") return;
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedOrderId = orderId.trim().toLowerCase();
  if (!normalizedSlug || !normalizedOrderId) return;

  try {
    window.sessionStorage.removeItem(guestOrderSessionKey(normalizedSlug, normalizedOrderId));
    const latest = window.sessionStorage.getItem(guestOrderLatestSessionKey(normalizedSlug));
    if (latest && latest.toLowerCase() === normalizedOrderId) {
      window.sessionStorage.removeItem(guestOrderLatestSessionKey(normalizedSlug));
    }
  } catch {
    // ignore
  }
}
