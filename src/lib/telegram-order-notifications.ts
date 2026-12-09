import type { SupabaseClient } from "@supabase/supabase-js";
import { sendTelegramMessage } from "@/lib/telegram-bot-api";
import {
  buildOrderInlineKeyboard,
  paymentMethodLabel,
} from "@/lib/telegram-order-keyboards";

const TELEGRAM_TEXT_MAX = 3900;
const DEFAULT_LIMIT = 40;
const DEFAULT_TIMEOUT_SEC = 60;
const DEFAULT_MAX_ATTEMPTS = 8;

type ClaimedJob = {
  job_id: string;
  claim_token: string;
  business_id: string;
  order_id: string;
  recipient_id: string;
  event_type: string;
  attempt_count: number;
};

type OrderRow = {
  id: string;
  business_id: string;
  status: string;
  pickup: string;
  pickup_time: string | null;
  customer_name: string;
  customer_phone: string;
  comment: string;
  channel: string;
  total: number;
};

type PaymentRow = {
  method: string;
  status: string;
};

type OrderItemRow = {
  product_name: string;
  unit_price: number;
  quantity: number;
};

type RecipientRow = {
  id: string;
  external_chat_id: string;
  active: boolean;
  label: string;
};

export type TelegramOrderNotifyRunResult = {
  claimed: number;
  sent: number;
  failed: number;
  retried: number;
  stale: number;
};

/**
 * Claim pending outbox jobs and deliver Telegram notifications.
 * Never throws for per-job Telegram failures; never logs PII or bot token.
 */
export async function processTelegramOrderNotificationJobs(
  admin: SupabaseClient,
  options?: { limit?: number },
): Promise<TelegramOrderNotifyRunResult> {
  const limit = clampInt(options?.limit, 1, 200, DEFAULT_LIMIT);

  const { data, error } = await admin.rpc("claim_telegram_order_notification_jobs", {
    p_limit: limit,
    p_processing_timeout_seconds: DEFAULT_TIMEOUT_SEC,
    p_max_attempts: DEFAULT_MAX_ATTEMPTS,
  });

  if (error) {
    throw new Error("claim_failed");
  }

  const jobs = Array.isArray(data) ? data.filter(isClaimedJob) : [];
  const result: TelegramOrderNotifyRunResult = {
    claimed: jobs.length,
    sent: 0,
    failed: 0,
    retried: 0,
    stale: 0,
  };

  for (const job of jobs) {
    const outcome = await processOneJob(admin, job);
    if (outcome === "sent") result.sent += 1;
    else if (outcome === "failed") result.failed += 1;
    else if (outcome === "retried") result.retried += 1;
    else result.stale += 1;
  }

  // Редкая очистка terminal-строк outbox (sent/failed). Ошибки игнорируем.
  if (Math.random() < 0.05) {
    try {
      await admin.rpc("cleanup_telegram_order_notification_outbox", {
        p_sent_retention_days: 14,
        p_failed_retention_days: 30,
        p_limit: 500,
      });
    } catch {
      // migration 67 may be pending; never fail delivery run
    }
  }

  return result;
}

async function processOneJob(
  admin: SupabaseClient,
  job: ClaimedJob,
): Promise<"sent" | "failed" | "retried" | "stale"> {
  const recipient = await loadRecipient(admin, job.recipient_id, job.business_id);
  if (!recipient || !recipient.active) {
    return markFailed(admin, job, "recipient inactive", false);
  }

  const chatId = recipient.external_chat_id.trim();
  if (!chatId) {
    return markFailed(admin, job, "recipient chat missing", false);
  }

  // Доставка определяется подключённым recipient (бот), не telegram_enabled
  // (тот флаг — только клиентская кнопка «Связаться с кассиром»).

  const order = await loadOrder(admin, job.order_id, job.business_id);
  if (!order) {
    return markFailed(admin, job, "order missing", false);
  }

  const venueName = await loadBusinessName(admin, job.business_id);
  const payment = await loadLatestPayment(admin, job.order_id, job.business_id);
  const items = await loadOrderItems(admin, job.order_id);
  const eventType = job.event_type.trim().toLowerCase();

  // Late create after guest cancel: never send "новый заказ".
  if (eventType === "order_created" && order.status.trim().toLowerCase() === "cancelled") {
    const ok = await markSent(admin, job);
    return ok ? "sent" : "stale";
  }

  const text =
    eventType === "order_cancelled_by_guest"
      ? formatCancelOrderMessage(order, items, venueName)
      : formatOrderMessage(order, items, recipient.label, payment, venueName);

  const replyMarkup =
    eventType === "order_cancelled_by_guest"
      ? null
      : buildOrderInlineKeyboard(order.id, {
          orderStatus: order.status,
          paymentMethod: payment?.method ?? null,
          paymentStatus: payment?.status ?? null,
        });

  // Heartbeat lease right before HTTP send. If stale, do not send.
  const alive = await touchClaim(admin, job);
  if (!alive) return "stale";

  // Shrink TOCTOU for order_created: re-check order status + claim ownership
  // immediately before Telegram HTTP (guest_cancel may have run after the first load).
  if (eventType === "order_created") {
    const latest = await loadOrder(admin, job.order_id, job.business_id);
    const claimOwned = await isOutboxClaimOwned(admin, job);
    const gate = decideOrderCreatedPreSend({
      orderStatus: latest?.status,
      claimOwned,
    });
    if (gate === "skip_stale_claim") return "stale";
    if (gate === "skip_cancelled") {
      // Terminal: mark sent if claim still valid; if already superseded → stale (stays failed).
      const ok = await markSent(admin, job);
      return ok ? "sent" : "stale";
    }
    // Claim may have been cleared between status read and now — refuse send.
    const stillAlive = await touchClaim(admin, job);
    if (!stillAlive) return "stale";
  }

  const sent = await sendTelegramMessage(
    chatId,
    text,
    replyMarkup ? { replyMarkup } : undefined,
  );
  if (sent.ok) {
    const ok = await markSent(admin, job);
    return ok ? "sent" : "stale";
  }

  const retryable = sent.retryable === true;
  const errorCode = typeof sent.code === "number" ? ` code=${sent.code}` : "";
  const errorLabel = `${sent.status}${errorCode}`;
  return markFailed(admin, job, errorLabel, retryable);
}

/** Pure pre-send gate for order_created (exported for isolation checks). */
export type OrderCreatedPreSendDecision = "send" | "skip_cancelled" | "skip_stale_claim";

export function decideOrderCreatedPreSend(input: {
  orderStatus: string | null | undefined;
  claimOwned: boolean;
}): OrderCreatedPreSendDecision {
  if (!input.claimOwned) return "skip_stale_claim";
  if (String(input.orderStatus ?? "").trim().toLowerCase() === "cancelled") {
    return "skip_cancelled";
  }
  return "send";
}

async function isOutboxClaimOwned(admin: SupabaseClient, job: ClaimedJob): Promise<boolean> {
  const { data, error } = await admin
    .from("telegram_order_notification_outbox")
    .select("status, claim_token")
    .eq("id", job.job_id)
    .maybeSingle();

  if (error || !data) return false;
  const status = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  const token = typeof data.claim_token === "string" ? data.claim_token : "";
  return status === "processing" && token === job.claim_token;
}

async function markSent(admin: SupabaseClient, job: ClaimedJob) {
  const { data, error } = await admin.rpc("mark_telegram_order_notification_sent", {
    p_job_id: job.job_id,
    p_claim_token: job.claim_token,
  });
  if (error) return false;
  return data === true;
}

async function touchClaim(admin: SupabaseClient, job: ClaimedJob) {
  const { data, error } = await admin.rpc("touch_telegram_order_notification_claim", {
    p_job_id: job.job_id,
    p_claim_token: job.claim_token,
  });
  if (error) return false;
  return data === true;
}

async function markFailed(
  admin: SupabaseClient,
  job: ClaimedJob,
  errorText: string,
  retryable: boolean,
): Promise<"failed" | "retried" | "stale"> {
  const { data, error } = await admin.rpc("mark_telegram_order_notification_failed", {
    p_job_id: job.job_id,
    p_claim_token: job.claim_token,
    p_error: errorText.slice(0, 500),
    p_retryable: retryable,
    p_max_attempts: DEFAULT_MAX_ATTEMPTS,
    p_base_backoff_seconds: 30,
    p_max_backoff_seconds: 3600,
  });

  if (error || !data || typeof data !== "object") return "stale";
  const status = (data as { status?: unknown }).status;
  if (status === "pending") return "retried";
  if (status === "failed") return "failed";
  return "stale";
}

async function loadRecipient(
  admin: SupabaseClient,
  recipientId: string,
  businessId: string,
): Promise<RecipientRow | null> {
  const { data, error } = await admin
    .from("business_notification_recipients")
    .select("id, external_chat_id, active, label")
    .eq("id", recipientId)
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .maybeSingle();

  if (error || !data || typeof data.id !== "string") return null;
  return {
    id: data.id,
    external_chat_id: typeof data.external_chat_id === "string" ? data.external_chat_id : "",
    active: data.active === true,
    label: typeof data.label === "string" ? data.label : "",
  };
}

async function loadOrder(
  admin: SupabaseClient,
  orderId: string,
  businessId: string,
): Promise<OrderRow | null> {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, business_id, status, pickup, pickup_time, customer_name, customer_phone, comment, channel, total",
    )
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (error || !data || typeof data.id !== "string") return null;
  if (typeof data.total !== "number") return null;

  return {
    id: data.id,
    business_id: String(data.business_id ?? ""),
    status: String(data.status ?? ""),
    pickup: String(data.pickup ?? ""),
    pickup_time: typeof data.pickup_time === "string" ? data.pickup_time : null,
    customer_name: String(data.customer_name ?? ""),
    customer_phone: String(data.customer_phone ?? ""),
    comment: String(data.comment ?? ""),
    channel: String(data.channel ?? ""),
    total: data.total,
  };
}

async function loadBusinessName(admin: SupabaseClient, businessId: string): Promise<string> {
  const { data, error } = await admin
    .from("businesses")
    .select("name")
    .eq("id", businessId)
    .maybeSingle();

  if (error || !data || typeof data.name !== "string") return "Заведение";
  const name = data.name.trim();
  return name || "Заведение";
}

async function loadLatestPayment(
  admin: SupabaseClient,
  orderId: string,
  businessId: string,
): Promise<PaymentRow | null> {
  const { data, error } = await admin
    .from("order_payments")
    .select("method, status")
    .eq("order_id", orderId)
    .eq("business_id", businessId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  if (typeof data.method !== "string" || typeof data.status !== "string") return null;
  return { method: data.method, status: data.status };
}

async function loadOrderItems(admin: SupabaseClient, orderId: string): Promise<OrderItemRow[]> {
  const { data, error } = await admin
    .from("order_items")
    .select("product_name, unit_price, quantity")
    .eq("order_id", orderId)
    .order("product_name", { ascending: true });

  if (error || !Array.isArray(data)) return [];
  return data.map((row) => ({
    product_name: String(row.product_name ?? "").trim() || "Позиция",
    unit_price: Number(row.unit_price) || 0,
    quantity: Number(row.quantity) || 0,
  }));
}

/** Status markers flanking (NFCMENU) in cashier Telegram copy. */
export type CashierOrderStatusMarker = "🔴" | "🟡" | "🟢" | "✅";

/**
 * Single source of truth for Telegram order status markers.
 * new → 🔴, accepted (Готовится) → 🟡, done (Готов) → 🟢, issued (Выдан) → ✅.
 * cancelled / unknown → 🔴.
 */
export function cashierOrderStatusMarker(status: string): CashierOrderStatusMarker {
  const value = status.trim().toLowerCase();
  if (value === "accepted") return "🟡";
  if (value === "done") return "🟢";
  if (value === "issued") return "✅";
  return "🔴";
}

/** @deprecated Prefer cashierOrderStatusMarker — kept as alias for existing imports/checks. */
export function cashierOrderIssueIndicator(status: string): CashierOrderStatusMarker {
  return cashierOrderStatusMarker(status);
}

/** Brand line: «🔴 (NFCMENU) 🔴» (markers on both sides). */
export function cashierOrderBrandLine(status: string): string {
  const marker = cashierOrderStatusMarker(status);
  return `${marker} (NFCMENU) ${marker}`;
}

/** Status headline under the brand line (order # code, no UUID). */
export function cashierOrderStatusHeadline(status: string, orderCode: string): string {
  const value = status.trim().toLowerCase();
  if (value === "accepted") return `Готовится #${orderCode}`;
  if (value === "done") return `Готов #${orderCode}`;
  if (value === "issued") return `Выдан #${orderCode}`;
  return `Новый заказ #${orderCode}`;
}

/** Pure formatter for order Telegram text (exported for isolation checks). */
export function formatOrderMessage(
  order: OrderRow,
  items: OrderItemRow[],
  recipientLabel: string,
  payment: PaymentRow | null,
  venueName: string,
) {
  const code = shortOrderCode(order.id);
  const lines: string[] = [];
  const venue = clip(venueName.trim() || "Заведение", 80);
  // Brand markers must be the first line (before venue / order #).
  lines.push(cashierOrderBrandLine(order.status));
  lines.push(`🏪 Заведение: ${venue}`);
  lines.push(cashierOrderStatusHeadline(order.status, code));
  if (recipientLabel.trim()) lines.push(`Чат: ${clip(recipientLabel.trim(), 80)}`);
  lines.push(`Самовывоз: ${pickupLabel(order.pickup, order.pickup_time)}`);
  lines.push(`Гость: ${clip(order.customer_name, 80)}`);
  lines.push(`Телефон: ${clip(order.customer_phone, 40)}`);
  // orders.channel — служебная метка клиентской связи, не канал outbox.
  if (order.channel === "max") lines.push("Клиентская связь: MAX");
  else if (order.channel === "telegram") lines.push("Клиентская связь: Telegram");
  // channel=none — клиентские мессенджеры выключены; строку не добавляем.
  const payLabel = paymentMethodLabel(payment?.method ?? null);
  if (payLabel) lines.push(`Оплата: ${payLabel}`);
  lines.push("");
  lines.push("Состав:");

  for (const item of items.slice(0, 30)) {
    lines.push(
      `• ${clip(item.product_name, 80)} × ${item.quantity} — ${formatRub(item.unit_price * item.quantity)}`,
    );
  }
  if (items.length > 30) lines.push(`… и ещё ${items.length - 30} поз.`);

  lines.push("");
  lines.push(`Итого: ${formatRub(order.total)}`);

  const comment = order.comment.trim();
  if (comment) {
    lines.push("");
    lines.push(`Комментарий: ${clip(comment, 400)}`);
  }

  return clip(lines.join("\n"), TELEGRAM_TEXT_MAX);
}

/** Guest-cancel notification — no inline buttons (caller must not attach keyboard). */
export function formatCancelOrderMessage(
  order: OrderRow,
  items: OrderItemRow[],
  venueName: string,
) {
  const code = shortOrderCode(order.id);
  const lines: string[] = [];
  const venue = clip(venueName.trim() || "Заведение", 80);
  // Cancelled → red brand markers (same rule as new / unknown).
  lines.push(cashierOrderBrandLine(order.status));
  lines.push(`🏪 Заведение: ${venue}`);
  lines.push(`❌ Заказ №${code} отменён клиентом`);
  lines.push("");
  lines.push(`Сумма: ${formatRub(order.total)}`);
  lines.push("Состав заказа:");
  for (const item of items.slice(0, 30)) {
    lines.push(
      `• ${clip(item.product_name, 80)} × ${item.quantity} — ${formatRub(item.unit_price * item.quantity)}`,
    );
  }
  if (items.length > 30) lines.push(`… и ещё ${items.length - 30} поз.`);
  return clip(lines.join("\n"), TELEGRAM_TEXT_MAX);
}

/**
 * Rebuild cashier order message body after status changes (acc / rdy / iss).
 * Uses current DB status so markers flip 🔴→🟡→🟢→✅ on editMessageText.
 */
export async function buildCashierOrderTelegramText(
  admin: SupabaseClient,
  orderId: string,
  options?: { recipientLabel?: string },
): Promise<string | null> {
  const id = orderId.trim().toLowerCase();
  if (!id) return null;

  const { data, error } = await admin
    .from("orders")
    .select(
      "id, business_id, status, pickup, pickup_time, customer_name, customer_phone, comment, channel, total",
    )
    .eq("id", id)
    .maybeSingle();

  if (error || !data || typeof data.id !== "string" || typeof data.total !== "number") {
    return null;
  }

  const order: OrderRow = {
    id: data.id,
    business_id: String(data.business_id ?? ""),
    status: String(data.status ?? ""),
    pickup: String(data.pickup ?? ""),
    pickup_time: typeof data.pickup_time === "string" ? data.pickup_time : null,
    customer_name: String(data.customer_name ?? ""),
    customer_phone: String(data.customer_phone ?? ""),
    comment: String(data.comment ?? ""),
    channel: String(data.channel ?? ""),
    total: data.total,
  };

  if (!order.business_id) return null;

  const venueName = await loadBusinessName(admin, order.business_id);
  const payment = await loadLatestPayment(admin, order.id, order.business_id);
  const items = await loadOrderItems(admin, order.id);
  return formatOrderMessage(
    order,
    items,
    options?.recipientLabel ?? "",
    payment,
    venueName,
  );
}

function pickupLabel(pickup: string, pickupTime: string | null) {
  if (pickup === "now") return "как можно скорее";
  if (pickup === "soon") return "через 15–20 минут";
  if (pickup === "time") return pickupTime?.trim() ? `ко времени ${pickupTime.trim()}` : "ко времени";
  return pickup || "—";
}

function shortOrderCode(orderId: string) {
  return orderId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function formatRub(value: number) {
  return `${Math.max(0, Math.round(value)).toLocaleString("ru-RU")} ₽`;
}

function clip(value: string, max: number) {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function isClaimedJob(row: unknown): row is ClaimedJob {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.job_id === "string" &&
    typeof value.claim_token === "string" &&
    typeof value.business_id === "string" &&
    typeof value.order_id === "string" &&
    typeof value.recipient_id === "string" &&
    typeof value.event_type === "string" &&
    typeof value.attempt_count === "number"
  );
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}
