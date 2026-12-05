import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import {
  loadPublicTransferDetailsForBusiness,
  normalizeGuestPaymentMethod,
  type GuestPaymentMethod,
  type PublicTransferDetails,
} from "@/lib/guest-payment-options";
import {
  normalizeGuestOrderStatus,
  type GuestOrderStatus,
} from "@/lib/guest-order-session";
import { computeCancelAvailableUntil } from "@/lib/guest-cancel-window";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Soft in-process guard (DB phone/venue buckets are for create, not status). */
const STATUS_RATE_MAX = 30;
const STATUS_RATE_WINDOW_MS = 60_000;
const statusRateBuckets = new Map<string, { count: number; windowStart: number }>();

export type { GuestOrderStatus };

export type GetGuestOrderStatusInput = {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  /** Optional client hint for soft rate limiting (e.g. IP). Never logged. */
  rateKey?: string;
};

export type GetGuestOrderStatusResult =
  | {
      ok: true;
      status: GuestOrderStatus;
      paymentMethod: GuestPaymentMethod | null;
      paymentStatus: string | null;
      transfer: PublicTransferDetails | null;
      /** ISO — orders.created_at from DB. */
      createdAt: string | null;
      /** ISO — created_at + 30s; UI timer only; cancel still enforced by RPC. */
      cancelAvailableUntil: string | null;
    }
  | { ok: false; status: number; message: string };

/**
 * Capability check: slug → business, then guest_order_requests (business_id +
 * idempotency_key + order_id), then orders.status for that business only.
 * Uniform not-found for wrong key / foreign order / bad ids (no existence leak).
 */
export async function getGuestOrderStatus(
  input: GetGuestOrderStatusInput,
): Promise<GetGuestOrderStatusResult> {
  const slug = input.slug.trim().toLowerCase();
  const orderId = input.orderId.trim().toLowerCase();
  const idempotencyKey = input.idempotencyKey.trim().toLowerCase();

  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug) || !UUID_RE.test(orderId) || !IDEMPOTENCY_RE.test(idempotencyKey)) {
    return notFound();
  }

  const rateKey = `${orderId}:${(input.rateKey ?? "").trim().slice(0, 64)}`;
  if (!allowStatusRequest(rateKey)) {
    return {
      ok: false,
      status: 429,
      message: "Слишком много запросов. Подождите немного.",
    };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();

  if (businessError) {
    return { ok: false, status: 503, message: "Не удалось проверить заведение" };
  }

  const businessId = typeof business?.id === "string" ? business.id : "";
  if (!businessId) {
    return notFound();
  }

  const { data: requestRow, error: requestError } = await admin
    .from("guest_order_requests")
    .select("order_id, business_id")
    .eq("business_id", businessId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (requestError) {
    if (/does not exist|schema cache|Could not find the table/i.test(requestError.message)) {
      return { ok: false, status: 503, message: "Статус заказа временно недоступен" };
    }
    return notFound();
  }

  if (
    !requestRow ||
    requestRow.business_id !== businessId ||
    typeof requestRow.order_id !== "string" ||
    requestRow.order_id.toLowerCase() !== orderId
  ) {
    return notFound();
  }

  const { data: order, error: orderError } = await admin
    .from("orders")
    .select("status, created_at")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (orderError || !order) {
    return notFound();
  }

  const status =
    typeof order.status === "string" ? normalizeGuestOrderStatus(order.status) : null;
  if (!status) {
    return notFound();
  }

  const createdAt =
    typeof order.created_at === "string" && order.created_at.trim()
      ? new Date(order.created_at).toISOString()
      : null;
  const cancelAvailableUntil = computeCancelAvailableUntil(createdAt);

  const payment = await loadLatestPayment(admin, orderId, businessId);
  const paymentMethod = payment?.method ?? null;
  const paymentStatus = payment?.status ?? null;
  const transfer =
    paymentMethod === "manual_transfer"
      ? await loadPublicTransferDetailsForBusiness(admin, businessId)
      : null;

  return {
    ok: true,
    status,
    paymentMethod,
    paymentStatus,
    transfer,
    createdAt,
    cancelAvailableUntil,
  };
}

async function loadLatestPayment(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  orderId: string,
  businessId: string,
): Promise<{ method: GuestPaymentMethod; status: string } | null> {
  const { data, error } = await admin
    .from("order_payments")
    .select("method, status")
    .eq("order_id", orderId)
    .eq("business_id", businessId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  const method = normalizeGuestPaymentMethod(data.method);
  if (method !== "on_pickup" && method !== "manual_transfer") return null;
  const paymentStatus = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  if (!paymentStatus) return null;
  return { method, status: paymentStatus };
}

function notFound(): Extract<GetGuestOrderStatusResult, { ok: false }> {
  return { ok: false, status: 404, message: "Заказ не найден" };
}

function allowStatusRequest(bucketKey: string) {
  const now = Date.now();
  const current = statusRateBuckets.get(bucketKey);
  if (!current || now - current.windowStart >= STATUS_RATE_WINDOW_MS) {
    statusRateBuckets.set(bucketKey, { count: 1, windowStart: now });
    pruneStatusRateBuckets(now);
    return true;
  }
  if (current.count >= STATUS_RATE_MAX) return false;
  current.count += 1;
  return true;
}

function pruneStatusRateBuckets(now: number) {
  if (statusRateBuckets.size < 500) return;
  for (const [key, value] of statusRateBuckets) {
    if (now - value.windowStart >= STATUS_RATE_WINDOW_MS) {
      statusRateBuckets.delete(key);
    }
  }
}
