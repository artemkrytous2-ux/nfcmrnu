import { createHash } from "crypto";

export type GuestOrderHashInput = {
  pickup: string;
  pickupTime: string;
  customerName: string;
  customerPhone: string;
  comment: string;
  channel: string;
  /** on_pickup | manual_transfer | "" если способ не применим. */
  paymentMethod: string;
  items: { productId: string; quantity: number }[];
};

/** Стабильный хэш содержимого заказа для сверки повторного idempotency key. IP не входит. */
export function guestOrderRequestHash(input: GuestOrderHashInput) {
  const items = [...input.items]
    .map((item) => ({
      productId: item.productId.trim().toLowerCase(),
      quantity: item.quantity,
    }))
    .sort((a, b) => a.productId.localeCompare(b.productId));

  const paymentMethod = (input.paymentMethod ?? "").trim().toLowerCase();

  const payload = JSON.stringify({
    pickup: input.pickup,
    pickupTime: input.pickup === "time" ? input.pickupTime.trim() : "",
    customerName: input.customerName.trim(),
    customerPhone: input.customerPhone.trim(),
    comment: input.comment.trim(),
    channel: input.channel,
    paymentMethod,
    items,
  });

  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Основной bucket rate limit: телефон + slug.
 * Не зависит от поддельного X-Forwarded-For (Timeweb Apps не документирует
 * гарантированную перезапись клиентских IP-заголовков).
 */
export function guestOrderRateBucketKey(phone: string, slug: string) {
  const digits = phone.replace(/\D/g, "");
  const raw = `${digits}|${slug.trim().toLowerCase()}`;
  return createHash("sha256").update(raw).digest("hex");
}

/** Лимит на заведение: смена телефона не снимает потолок create/мин. */
export function guestOrderVenueRateBucketKey(businessId: string) {
  return createHash("sha256").update(`venue|${businessId.trim().toLowerCase()}`).digest("hex");
}

/**
 * Диагностика/будущий soft-limit. Не использовать как единственный ключ лимита:
 * при одном trusted proxy, который ДОПИСЫВАЕТ XFF, надёжнее последний hop;
 * если прокси не затирает клиентский XFF — значение недоверенное.
 */
export function clientIpHintFromRequest(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    // Последний hop ближе к edge-прокси, чем клиентский prefix.
    const last = parts[parts.length - 1];
    if (last) return last.slice(0, 64);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return "unknown";
}
