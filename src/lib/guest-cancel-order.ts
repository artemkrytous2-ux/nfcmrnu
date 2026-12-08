import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import {
  normalizeGuestOrderStatus,
  type GuestOrderStatus,
} from "@/lib/guest-order-session";
export {
  GUEST_CANCEL_WINDOW_MS,
  computeCancelAvailableUntil,
  guestCancelRemainingMs,
} from "@/lib/guest-cancel-window";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CANCEL_RATE_MAX = 20;
const CANCEL_RATE_WINDOW_MS = 60_000;
const cancelRateBuckets = new Map<string, { count: number; windowStart: number }>();

export type GuestCancelOrderInput = {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  rateKey?: string;
};

export type GuestCancelOrderResult =
  | {
      ok: true;
      replay: boolean;
      status: GuestOrderStatus;
      createdAt: string | null;
      cancelAvailableUntil: string | null;
    }
  | {
      ok: false;
      status: number;
      message: string;
      orderStatus?: GuestOrderStatus | null;
      createdAt?: string | null;
      cancelAvailableUntil?: string | null;
    };

/**
 * Guest cancel via RPC guest_cancel_order (migration 70).
 * Capability: guest_order_requests (business_id + idempotency_key + order_id).
 */
export async function guestCancelOrder(
  input: GuestCancelOrderInput,
): Promise<GuestCancelOrderResult> {
  const slug = input.slug.trim().toLowerCase();
  const orderId = input.orderId.trim().toLowerCase();
  const idempotencyKey = input.idempotencyKey.trim().toLowerCase();

  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug) || !UUID_RE.test(orderId) || !IDEMPOTENCY_RE.test(idempotencyKey)) {
    return notFound();
  }

  const rateKey = `${orderId}:${(input.rateKey ?? "").trim().slice(0, 64)}`;
  if (!allowCancelRequest(rateKey)) {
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

  const { data, error } = await admin.rpc("guest_cancel_order", {
    p_business_id: businessId,
    p_order_id: orderId,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    if (/does not exist|schema cache|Could not find the function/i.test(error.message)) {
      return {
        ok: false,
        status: 503,
        message: "Отмена заказа временно недоступна: не применено обновление базы.",
      };
    }
    return { ok: false, status: 503, message: "Не удалось отменить заказ" };
  }

  return mapRpcResult(data);
}

function mapRpcResult(raw: unknown): GuestCancelOrderResult {
  if (!raw || typeof raw !== "object") {
    return { ok: false, status: 503, message: "Не удалось отменить заказ" };
  }
  const row = raw as Record<string, unknown>;
  const createdAt = asIso(row.created_at);
  const cancelAvailableUntil = asIso(row.cancel_available_until);
  const orderStatus =
    typeof row.order_status === "string" ? normalizeGuestOrderStatus(row.order_status) : null;

  if (row.ok === true) {
    return {
      ok: true,
      replay: row.replay === true,
      status: orderStatus ?? "cancelled",
      createdAt,
      cancelAvailableUntil,
    };
  }

  const code = typeof row.code === "string" ? row.code : "";
  if (code === "not_found") {
    return notFound();
  }
  if (code === "window_expired") {
    return {
      ok: false,
      status: 409,
      message: "Время на отмену заказа истекло.",
      orderStatus,
      createdAt,
      cancelAvailableUntil,
    };
  }
  if (code === "already_paid") {
    return {
      ok: false,
      status: 409,
      message: "Оплаченный заказ нельзя отменить.",
      orderStatus,
      createdAt,
      cancelAvailableUntil,
    };
  }
  if (code === "online_not_supported") {
    return {
      ok: false,
      status: 409,
      message: "Онлайн-оплату этим способом отменить нельзя.",
      orderStatus,
      createdAt,
      cancelAvailableUntil,
    };
  }
  if (code === "not_cancellable") {
    const statusHint =
      orderStatus === "accepted"
        ? "Заказ уже принят в работу."
        : orderStatus === "done"
          ? "Заказ уже готов."
          : orderStatus === "issued"
            ? "Заказ уже выдан."
            : "Заказ больше нельзя отменить.";
    return {
      ok: false,
      status: 409,
      message: statusHint,
      orderStatus,
      createdAt,
      cancelAvailableUntil,
    };
  }

  return { ok: false, status: 503, message: "Не удалось отменить заказ" };
}

function asIso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function notFound(): Extract<GuestCancelOrderResult, { ok: false }> {
  return { ok: false, status: 404, message: "Заказ не найден" };
}

function allowCancelRequest(bucketKey: string) {
  const now = Date.now();
  const current = cancelRateBuckets.get(bucketKey);
  if (!current || now - current.windowStart >= CANCEL_RATE_WINDOW_MS) {
    cancelRateBuckets.set(bucketKey, { count: 1, windowStart: now });
    pruneCancelRateBuckets(now);
    return true;
  }
  if (current.count >= CANCEL_RATE_MAX) return false;
  current.count += 1;
  return true;
}

function pruneCancelRateBuckets(now: number) {
  if (cancelRateBuckets.size < 500) return;
  for (const [key, value] of cancelRateBuckets) {
    if (now - value.windowStart >= CANCEL_RATE_WINDOW_MS) {
      cancelRateBuckets.delete(key);
    }
  }
}
