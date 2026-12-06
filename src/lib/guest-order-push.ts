import { randomUUID } from "crypto";
import * as webpush from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { getWebPushVapidConfig, isWebPushConfigured } from "@/lib/web-push-config";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const READY_TITLE = "ВАШ ЗАКАЗ ГОТОВ";
const READY_BODY = "Можно забирать!";
const CLAIM_TTL_SEC = 120;
const TRANSIENT_SEND_ATTEMPTS = 3;
const MAX_DELIVER_ATTEMPTS = 12;
const MARK_NOTIFIED_RETRIES = 3;

export type GuestPushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type SaveGuestOrderPushResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

export type ProcessReadyPushRetriesResult = {
  scanned: number;
  delivered: number;
  failed: number;
  gone: number;
  skipped: number;
};

type SubscriptionRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  menu_slug: string;
  order_id: string;
  ready_notified_at: string | null;
};

/**
 * Bind a Web Push subscription to a guest order (multi-device).
 * Capability: guest_order_requests (business_id + idempotency_key + order_id).
 * If order already `done`, delivers ready-push to undelivered devices after save.
 */
export async function saveGuestOrderPushSubscription(input: {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  subscription: GuestPushSubscriptionInput;
}): Promise<SaveGuestOrderPushResult> {
  if (!isWebPushConfigured()) {
    return {
      ok: false,
      status: 503,
      message: "Push-уведомления на сервере ещё не настроены",
    };
  }

  const slug = input.slug.trim().toLowerCase();
  const orderId = input.orderId.trim().toLowerCase();
  const idempotencyKey = input.idempotencyKey.trim().toLowerCase();
  const endpoint = input.subscription.endpoint.trim();
  const p256dh = input.subscription.keys.p256dh.trim();
  const auth = input.subscription.keys.auth.trim();

  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug) || !UUID_RE.test(orderId) || !IDEMPOTENCY_RE.test(idempotencyKey)) {
    return notFound();
  }
  if (!isValidPushEndpoint(endpoint) || p256dh.length < 8 || auth.length < 8) {
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }
  if (endpoint.length > 2048 || p256dh.length > 512 || auth.length > 512) {
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер временно недоступен" };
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
  if (!businessId) return notFound();

  const { data: requestRow, error: requestError } = await admin
    .from("guest_order_requests")
    .select("order_id, business_id")
    .eq("business_id", businessId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (requestError) {
    if (/does not exist|schema cache|Could not find the table/i.test(requestError.message)) {
      return { ok: false, status: 503, message: "Подписка временно недоступна" };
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
    .select("id, status")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (orderError || !order) return notFound();

  const status = typeof order.status === "string" ? order.status.trim().toLowerCase() : "";
  if (status === "cancelled") {
    return {
      ok: false,
      status: 409,
      message: "Для отменённого заказа уведомление недоступно",
    };
  }
  if (status !== "new" && status !== "accepted" && status !== "done") {
    return notFound();
  }

  const saved = await upsertSubscriptionByEndpoint(admin, {
    businessId,
    orderId,
    menuSlug: slug,
    endpoint,
    p256dh,
    auth,
  });

  if (!saved.ok) return saved;

  if (status === "done") {
    await deliverGuestOrderReadyPushes(admin, orderId, { forceSchedule: true });
  }

  return { ok: true };
}

/**
 * Event-driven deliver (Telegram «Готов» / late subscribe).
 * Resets next_deliver_at so due-gate does not block immediate attempts.
 * Replay is safe: ready_notified_at skips already-acked devices.
 */
export async function notifyGuestOrderReady(orderIdRaw: string): Promise<void> {
  const orderId = orderIdRaw.trim().toLowerCase();
  if (!UUID_RE.test(orderId)) return;
  if (!isWebPushConfigured()) return;

  const admin = createServiceRoleClient();
  if (!admin) return;

  const { data: order, error } = await admin
    .from("orders")
    .select("id, status")
    .eq("id", orderId)
    .maybeSingle();

  if (error || !order) return;
  if ((order.status ?? "").trim().toLowerCase() !== "done") return;

  await deliverGuestOrderReadyPushes(admin, orderId, { forceSchedule: true });
}

/**
 * Cron/backup worker: due undelivered subscriptions for orders in status=done.
 * Auth is enforced by the internal route (cron secret).
 */
export async function processGuestOrderReadyPushRetries(
  admin: SupabaseClient,
  options?: { limit?: number },
): Promise<ProcessReadyPushRetriesResult> {
  const empty: ProcessReadyPushRetriesResult = {
    scanned: 0,
    delivered: 0,
    failed: 0,
    gone: 0,
    skipped: 0,
  };
  if (!isWebPushConfigured()) return empty;

  const limit = clampInt(options?.limit, 40, 1, 100);
  const { data, error } = await admin.rpc("list_due_guest_order_ready_push", {
    p_limit: limit,
    p_max_attempts: MAX_DELIVER_ATTEMPTS,
  });

  if (error || !data) return empty;

  const rows = Array.isArray(data) ? data : [data];
  const vapid = getWebPushVapidConfig();
  if (!vapid) return empty;
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  const result = { ...empty, scanned: rows.length };

  for (const raw of rows) {
    if (!raw || typeof raw !== "object") {
      result.skipped += 1;
      continue;
    }
    const subscriptionId =
      typeof (raw as { subscription_id?: unknown }).subscription_id === "string"
        ? (raw as { subscription_id: string }).subscription_id
        : "";
    if (!subscriptionId) {
      result.skipped += 1;
      continue;
    }

    const outcome = await deliverToSubscriptionId(admin, subscriptionId);
    if (outcome === "delivered") result.delivered += 1;
    else if (outcome === "gone") result.gone += 1;
    else if (outcome === "failed") result.failed += 1;
    else result.skipped += 1;
  }

  return result;
}

async function upsertSubscriptionByEndpoint(
  admin: SupabaseClient,
  input: {
    businessId: string;
    orderId: string;
    menuSlug: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  },
): Promise<SaveGuestOrderPushResult> {
  const now = new Date().toISOString();

  const { data: existing, error: existingError } = await admin
    .from("guest_order_push_subscriptions")
    .select("id, order_id, ready_notified_at")
    .eq("endpoint", input.endpoint)
    .maybeSingle();

  if (existingError) {
    if (/does not exist|schema cache|Could not find the table/i.test(existingError.message)) {
      return {
        ok: false,
        status: 503,
        message: "Подписки push ещё не включены в базе (миграция 72)",
      };
    }
    return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
  }

  if (existing && typeof existing.id === "string") {
    const sameOrder =
      typeof existing.order_id === "string" &&
      existing.order_id.toLowerCase() === input.orderId;
    const { error: updateError } = await admin
      .from("guest_order_push_subscriptions")
      .update({
        business_id: input.businessId,
        order_id: input.orderId,
        menu_slug: input.menuSlug,
        p256dh: input.p256dh,
        auth: input.auth,
        updated_at: now,
        ...(sameOrder
          ? {}
          : {
              ready_notified_at: null,
              deliver_claim_token: null,
              deliver_claim_until: null,
              deliver_attempt_count: 0,
              next_deliver_at: now,
              last_deliver_error: "",
            }),
      })
      .eq("id", existing.id);

    if (updateError) {
      return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
    }
    return { ok: true };
  }

  const { error: insertError } = await admin.from("guest_order_push_subscriptions").insert({
    business_id: input.businessId,
    order_id: input.orderId,
    menu_slug: input.menuSlug,
    endpoint: input.endpoint,
    p256dh: input.p256dh,
    auth: input.auth,
    ready_notified_at: null,
    deliver_claim_token: null,
    deliver_claim_until: null,
    deliver_attempt_count: 0,
    next_deliver_at: now,
    last_deliver_error: "",
    created_at: now,
    updated_at: now,
  });

  if (insertError) {
    if (/does not exist|schema cache|Could not find the table/i.test(insertError.message)) {
      return {
        ok: false,
        status: 503,
        message: "Подписки push ещё не включены в базе (миграция 72)",
      };
    }
    if (/duplicate|unique|23505/i.test(insertError.message)) {
      const { data: raced, error: racedSelectError } = await admin
        .from("guest_order_push_subscriptions")
        .select("id, order_id")
        .eq("endpoint", input.endpoint)
        .maybeSingle();
      if (racedSelectError || !raced || typeof raced.id !== "string") {
        return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
      }
      const sameOrder =
        typeof raced.order_id === "string" &&
        raced.order_id.toLowerCase() === input.orderId;
      const { error: retryError } = await admin
        .from("guest_order_push_subscriptions")
        .update({
          business_id: input.businessId,
          order_id: input.orderId,
          menu_slug: input.menuSlug,
          p256dh: input.p256dh,
          auth: input.auth,
          updated_at: now,
          ...(sameOrder
            ? {}
            : {
                ready_notified_at: null,
                deliver_claim_token: null,
                deliver_claim_until: null,
                deliver_attempt_count: 0,
                next_deliver_at: now,
                last_deliver_error: "",
              }),
        })
        .eq("id", raced.id)
        .eq("endpoint", input.endpoint);
      if (retryError) {
        return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
      }
      return { ok: true };
    }
    return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
  }

  return { ok: true };
}

async function deliverGuestOrderReadyPushes(
  admin: SupabaseClient,
  orderId: string,
  options?: { forceSchedule?: boolean },
): Promise<void> {
  const vapid = getWebPushVapidConfig();
  if (!vapid) return;

  if (options?.forceSchedule) {
    const now = new Date().toISOString();
    await admin
      .from("guest_order_push_subscriptions")
      .update({ next_deliver_at: now, updated_at: now })
      .eq("order_id", orderId)
      .is("ready_notified_at", null)
      .lt("deliver_attempt_count", MAX_DELIVER_ATTEMPTS);
  }

  const { data: rows, error } = await admin
    .from("guest_order_push_subscriptions")
    .select("id, endpoint, p256dh, auth, menu_slug, order_id, ready_notified_at")
    .eq("order_id", orderId)
    .is("ready_notified_at", null)
    .lt("deliver_attempt_count", MAX_DELIVER_ATTEMPTS);

  if (error || !rows || rows.length === 0) return;

  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  for (const raw of rows) {
    const sub = asSubscriptionRow(raw);
    if (!sub) continue;
    await deliverToSubscriptionId(admin, sub.id);
  }
}

async function deliverToSubscriptionId(
  admin: SupabaseClient,
  subscriptionId: string,
): Promise<"delivered" | "failed" | "gone" | "skipped"> {
  const claimed = await claimSubscriptionForDelivery(admin, subscriptionId);
  if (!claimed) return "skipped";

  const menuSlug = claimed.menu_slug.trim().toLowerCase();
  if (!PUBLIC_MENU_SLUG_PATTERN.test(menuSlug)) {
    const scheduled = await failDeliveryWithClaim(
      admin,
      claimed.id,
      claimed.deliverClaimToken,
      "bad_slug",
    );
    return scheduled ? "failed" : "skipped";
  }

  const openPath = `/m/${encodeURIComponent(menuSlug)}?order=${encodeURIComponent(claimed.order_id)}`;
  const payload = JSON.stringify({
    title: READY_TITLE,
    body: READY_BODY,
    url: openPath,
  });

  const sendResult = await sendWithTransientRetries({
    endpoint: claimed.endpoint,
    p256dh: claimed.p256dh,
    auth: claimed.auth,
    payload,
  });

  if (sendResult.ok) {
    const marked = await completeDeliveryWithClaim(admin, claimed.id, claimed.deliverClaimToken);
    if (marked === "ok") return "delivered";
    if (marked === "stale") {
      // Lease taken by another worker — do not touch their claim / schedule.
      return "skipped";
    }
    // Still own claim but DB mark failed — schedule quick retry under our token.
    await failDeliveryWithClaim(admin, claimed.id, claimed.deliverClaimToken, "mark_failed", {
      forceDelaySec: 30,
    });
    return "failed";
  }

  if (sendResult.gone) {
    const deleted = await deleteSubscriptionIfClaimed(admin, claimed.id, claimed.deliverClaimToken);
    return deleted ? "gone" : "skipped";
  }

  const scheduled = await failDeliveryWithClaim(
    admin,
    claimed.id,
    claimed.deliverClaimToken,
    sendResult.errorCode || "transient",
  );
  return scheduled ? "failed" : "skipped";
}

async function claimSubscriptionForDelivery(
  admin: SupabaseClient,
  subscriptionId: string,
): Promise<(SubscriptionRow & { deliverClaimToken: string }) | null> {
  const token = randomUUID();
  const { data, error } = await admin.rpc("claim_guest_order_push_delivery", {
    p_subscription_id: subscriptionId,
    p_claim_token: token,
    p_ttl_seconds: CLAIM_TTL_SEC,
    p_max_attempts: MAX_DELIVER_ATTEMPTS,
  });

  if (error || data == null) return null;
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== "object") return null;
  const storedToken =
    typeof (raw as { deliver_claim_token?: unknown }).deliver_claim_token === "string"
      ? (raw as { deliver_claim_token: string }).deliver_claim_token
      : "";
  // Reject if RPC did not store our unique non-empty claim token.
  if (!storedToken || storedToken.toLowerCase() !== token.toLowerCase()) return null;
  const claimUntilRaw = (raw as { deliver_claim_until?: unknown }).deliver_claim_until;
  const claimUntilMs =
    typeof claimUntilRaw === "string" ? Date.parse(claimUntilRaw) : Number.NaN;
  if (!Number.isFinite(claimUntilMs) || claimUntilMs <= Date.now()) return null;
  const row = asSubscriptionRow(raw);
  if (!row) return null;
  return { ...row, deliverClaimToken: token };
}

type ClaimMutationResult = "ok" | "stale" | "error";

/**
 * Mark delivered only while this worker still owns deliver_claim_token.
 */
async function completeDeliveryWithClaim(
  admin: SupabaseClient,
  subscriptionId: string,
  claimToken: string,
): Promise<ClaimMutationResult> {
  if (!subscriptionId.trim() || !isNonEmptyClaimToken(claimToken)) return "stale";

  for (let attempt = 1; attempt <= MARK_NOTIFIED_RETRIES; attempt += 1) {
    const { data, error } = await admin.rpc("complete_guest_order_push_delivery", {
      p_subscription_id: subscriptionId,
      p_claim_token: claimToken,
    });
    if (!error && data === true) return "ok";
    if (!error && data === false) return "stale";
    await sleep(40 * attempt);
  }
  // Ambiguous after retries — treat as error while possibly still owning claim.
  return "error";
}

async function failDeliveryWithClaim(
  admin: SupabaseClient,
  subscriptionId: string,
  claimToken: string,
  errorCode: string,
  options?: { forceDelaySec?: number },
): Promise<boolean> {
  if (!subscriptionId.trim() || !isNonEmptyClaimToken(claimToken)) return false;

  const { data, error } = await admin.rpc("fail_guest_order_push_delivery", {
    p_subscription_id: subscriptionId,
    p_claim_token: claimToken,
    p_delay_seconds:
      typeof options?.forceDelaySec === "number" ? options.forceDelaySec : null,
    p_error_code: sanitizeErrorCode(errorCode),
  });

  if (error) return false;
  return data === true;
}

async function deleteSubscriptionIfClaimed(
  admin: SupabaseClient,
  subscriptionId: string,
  claimToken: string,
): Promise<boolean> {
  if (!subscriptionId.trim() || !isNonEmptyClaimToken(claimToken)) return false;

  const { data, error } = await admin.rpc("delete_guest_order_push_if_claimed", {
    p_subscription_id: subscriptionId,
    p_claim_token: claimToken,
  });
  if (error) return false;
  return data === true;
}

function isNonEmptyClaimToken(value: string) {
  return typeof value === "string" && value.trim().length > 0;
}

async function sendWithTransientRetries(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  payload: string;
}): Promise<{ ok: true } | { ok: false; gone: boolean; errorCode?: string }> {
  for (let attempt = 1; attempt <= TRANSIENT_SEND_ATTEMPTS; attempt += 1) {
    try {
      await webpush.sendNotification(
        {
          endpoint: input.endpoint,
          keys: { p256dh: input.p256dh, auth: input.auth },
        },
        input.payload,
        {
          TTL: 60 * 60,
          urgency: "high",
        },
      );
      return { ok: true };
    } catch (error) {
      const statusCode = readPushStatusCode(error);
      if (statusCode === 404 || statusCode === 410) {
        return { ok: false, gone: true, errorCode: String(statusCode) };
      }
      const transient =
        !Number.isFinite(statusCode) ||
        statusCode === 429 ||
        statusCode >= 500 ||
        statusCode === 408;
      const code = Number.isFinite(statusCode) ? `http_${statusCode}` : "network";
      if (!transient || attempt >= TRANSIENT_SEND_ATTEMPTS) {
        return { ok: false, gone: false, errorCode: code };
      }
      await sleep(150 * attempt);
    }
  }

  return { ok: false, gone: false, errorCode: "exhausted" };
}

function sanitizeErrorCode(value: string) {
  return value.trim().slice(0, 80).replace(/[^\w.-]/g, "_") || "error";
}

function asSubscriptionRow(raw: unknown): SubscriptionRow | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id : "";
  const endpoint = typeof row.endpoint === "string" ? row.endpoint : "";
  const p256dh = typeof row.p256dh === "string" ? row.p256dh : "";
  const auth = typeof row.auth === "string" ? row.auth : "";
  const menuSlug = typeof row.menu_slug === "string" ? row.menu_slug : "";
  const orderId = typeof row.order_id === "string" ? row.order_id.toLowerCase() : "";
  if (!id || !endpoint || !p256dh || !auth || !orderId) return null;
  return {
    id,
    endpoint,
    p256dh,
    auth,
    menu_slug: menuSlug,
    order_id: orderId,
    ready_notified_at: typeof row.ready_notified_at === "string" ? row.ready_notified_at : null,
  };
}

function readPushStatusCode(error: unknown): number {
  if (!error || typeof error !== "object") return NaN;
  if (!("statusCode" in error)) return NaN;
  return Number((error as { statusCode?: number }).statusCode);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isValidPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function notFound(): SaveGuestOrderPushResult {
  return { ok: false, status: 404, message: "Заказ не найден" };
}
