import { timingSafeEqual } from "node:crypto";
import { sendNotification, setVapidDetails } from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logKassaPush, pushEndpointHost, shortId } from "@/lib/kassa-push-log";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { getWebPushVapidConfig, isWebPushConfigured } from "@/lib/web-push-config";

function shortOrderCode(orderId: string) {
  return orderId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Consecutive transient failures before terminal failed (reset after successful wave). */
const MAX_JOB_ATTEMPTS = 8;
const TRANSIENT_SEND_ATTEMPTS = 3;
const CLAIM_TIMEOUT_SEC = 90;
/** Planned remind interval while order.status === "new" (server-side). */
export const KASSA_PUSH_REMIND_INTERVAL_SEC = 30;

export type KassaPushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type SaveKassaPushResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

type OutboxJob = {
  jobId: string;
  claimToken: string;
  businessId: string;
  orderId: string;
  attemptCount: number;
};

type SubRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  kind: "cashier" | "owner";
};

/**
 * Upsert device subscription for the asserted cashier only.
 * business_id / cashier_id never taken from client.
 */
export async function saveKassaPushSubscription(input: {
  cashierId: string;
  businessId: string;
  subscription: KassaPushSubscriptionInput;
  userAgent?: string;
}): Promise<SaveKassaPushResult> {
  if (!isWebPushConfigured()) {
    return { ok: false, status: 503, message: "Push-уведомления на сервере ещё не настроены" };
  }

  const endpoint = input.subscription.endpoint.trim();
  const p256dh = input.subscription.keys.p256dh.trim();
  const auth = input.subscription.keys.auth.trim();
  const userAgent = (input.userAgent ?? "").trim().slice(0, 240);

  if (!UUID_RE.test(input.cashierId) || !UUID_RE.test(input.businessId)) {
    return { ok: false, status: 400, message: "Некорректный запрос" };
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

  const now = new Date().toISOString();
  const { data: existing, error: existingError } = await admin
    .from("cashier_push_subscriptions")
    .select("id, cashier_id")
    .eq("endpoint", endpoint)
    .maybeSingle();

  if (existingError) {
    if (/does not exist|schema cache|Could not find the table/i.test(existingError.message)) {
      return {
        ok: false,
        status: 503,
        message: "Подписки push ещё не включены в базе (миграция 77)",
      };
    }
    return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
  }

  if (existing && typeof existing.id === "string") {
    // Endpoint may move to this cashier (device re-login as another cashier of same venue is rare).
    const { error: updateError } = await admin
      .from("cashier_push_subscriptions")
      .update({
        cashier_id: input.cashierId,
        business_id: input.businessId,
        p256dh,
        auth,
        user_agent: userAgent,
        updated_at: now,
        last_seen_at: now,
      })
      .eq("id", existing.id);

    if (updateError) {
      return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
    }
    logKassaPush("subscribe.updated", {
      cashierId: shortId(input.cashierId),
      endpointHost: pushEndpointHost(endpoint),
    });
    void nudgeKassaOrderPushAfterSubscribe(admin, input.businessId);
    return { ok: true };
  }

  const { error: insertError } = await admin.from("cashier_push_subscriptions").insert({
    cashier_id: input.cashierId,
    business_id: input.businessId,
    endpoint,
    p256dh,
    auth,
    user_agent: userAgent,
    created_at: now,
    updated_at: now,
    last_seen_at: now,
  });

  if (insertError) {
    if (/does not exist|schema cache|Could not find the table/i.test(insertError.message)) {
      return {
        ok: false,
        status: 503,
        message: "Подписки push ещё не включены в базе (миграция 77)",
      };
    }
    if (/duplicate|unique|23505/i.test(insertError.message)) {
      const { error: retryError } = await admin
        .from("cashier_push_subscriptions")
        .update({
          cashier_id: input.cashierId,
          business_id: input.businessId,
          p256dh,
          auth,
          user_agent: userAgent,
          updated_at: now,
          last_seen_at: now,
        })
        .eq("endpoint", endpoint);
      if (retryError) {
        return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
      }
      void nudgeKassaOrderPushAfterSubscribe(admin, input.businessId);
      return { ok: true };
    }
    return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
  }

  logKassaPush("subscribe.created", {
    cashierId: shortId(input.cashierId),
    endpointHost: pushEndpointHost(endpoint),
  });
  void nudgeKassaOrderPushAfterSubscribe(admin, input.businessId);
  return { ok: true };
}

/**
 * After a cashier enables push: reactivate outbox for still-new orders and run a worker wave.
 * Does not notify accepted/done/issued (status re-check in processOneJob).
 * Dedup: UNIQUE(order_id) + claim lock unchanged.
 */
export async function nudgeKassaOrderPushAfterSubscribe(
  admin: SupabaseClient,
  businessId: string,
): Promise<void> {
  if (!UUID_RE.test(businessId)) return;
  try {
    const { data: newOrders, error } = await admin
      .from("orders")
      .select("id")
      .eq("business_id", businessId)
      .eq("status", "new")
      .order("created_at", { ascending: false })
      .limit(80);

    if (error) {
      logKassaPush("nudge.list_failed", { code: error.code ?? "" }, "error");
      return;
    }

    const orderIds = (Array.isArray(newOrders) ? newOrders : [])
      .map((row) => (typeof row.id === "string" ? row.id : ""))
      .filter((id) => UUID_RE.test(id));

    if (orderIds.length === 0) {
      logKassaPush("nudge.no_new_orders", { businessId: shortId(businessId) });
      return;
    }

    const now = new Date().toISOString();
    // Revive jobs previously stopped for «no recipients» while order is still new.
    const { error: reviveError } = await admin
      .from("cashier_order_push_outbox")
      .update({
        status: "pending",
        next_attempt_at: now,
        attempt_count: 0,
        claim_token: null,
        processing_started_at: null,
        last_error: "",
        updated_at: now,
      })
      .eq("business_id", businessId)
      .in("order_id", orderIds)
      .in("status", ["pending", "sent", "failed"]);

    if (reviveError) {
      logKassaPush("nudge.revive_failed", { code: reviveError.code ?? "" }, "error");
    }

    for (const orderId of orderIds) {
      try {
        await admin.rpc("enqueue_cashier_order_push", {
          p_business_id: businessId,
          p_order_id: orderId,
        });
      } catch {
        // enqueue optional if RPC missing — revive/update may still cover
      }
    }

    logKassaPush("nudge.run", {
      businessId: shortId(businessId),
      newOrders: orderIds.length,
    });
    await processKassaOrderPushJobs(admin, { limit: Math.min(40, orderIds.length) });
  } catch {
    logKassaPush("nudge.exception", { businessId: shortId(businessId) }, "error");
  }
}

/** Delete only the asserted cashier's own endpoint. */
export async function deleteKassaPushSubscription(input: {
  cashierId: string;
  endpoint: string;
}): Promise<SaveKassaPushResult> {
  const endpoint = input.endpoint.trim();
  if (!UUID_RE.test(input.cashierId) || !isValidPushEndpoint(endpoint)) {
    return { ok: false, status: 400, message: "Некорректный запрос" };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер временно недоступен" };
  }

  const { error, count } = await admin
    .from("cashier_push_subscriptions")
    .delete({ count: "exact" })
    .eq("endpoint", endpoint)
    .eq("cashier_id", input.cashierId);

  if (error) {
    if (/does not exist|schema cache|Could not find the table/i.test(error.message)) {
      return { ok: true };
    }
    return { ok: false, status: 503, message: "Не удалось удалить подписку" };
  }

  logKassaPush("subscribe.deleted", {
    cashierId: shortId(input.cashierId),
    endpointHost: pushEndpointHost(endpoint),
    deleted: typeof count === "number" ? count : 0,
  });
  return { ok: true };
}

/** Best-effort wipe used from owner disable path (service_role). */
export async function deleteAllKassaPushSubscriptionsForCashier(
  admin: SupabaseClient,
  cashierId: string,
): Promise<number> {
  if (!UUID_RE.test(cashierId)) return 0;
  const { error, count } = await admin
    .from("cashier_push_subscriptions")
    .delete({ count: "exact" })
    .eq("cashier_id", cashierId);
  if (error) {
    logKassaPush(
      "disable.delete_failed",
      { cashierId: shortId(cashierId), code: error.code ?? "" },
      "error",
    );
    return 0;
  }
  return typeof count === "number" ? count : 0;
}

export async function processKassaOrderPushJobs(
  admin: SupabaseClient,
  options?: { limit?: number },
): Promise<{
  claimed: number;
  stopped: number;
  rescheduled: number;
  failed: number;
  delivered: number;
  gone: number;
}> {
  const vapid = getWebPushVapidConfig();
  if (!vapid) {
    logKassaPush("worker.vapid_missing");
    return { claimed: 0, stopped: 0, rescheduled: 0, failed: 0, delivered: 0, gone: 0 };
  }

  const limit = Math.max(1, Math.min(options?.limit ?? 40, 200));
  const { data, error } = await admin.rpc("claim_cashier_order_push_jobs", {
    p_limit: limit,
    p_processing_timeout_seconds: CLAIM_TIMEOUT_SEC,
    p_max_attempts: MAX_JOB_ATTEMPTS,
  });

  if (error) {
    logKassaPush(
      "worker.claim_failed",
      { code: error.code ?? "", message: error.message.slice(0, 120) },
      "error",
    );
    throw new Error("claim_failed");
  }

  const jobs = parseClaimedJobs(data);
  if (jobs.length === 0) {
    return { claimed: 0, stopped: 0, rescheduled: 0, failed: 0, delivered: 0, gone: 0 };
  }

  setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  let stopped = 0;
  let rescheduled = 0;
  let failed = 0;
  let delivered = 0;
  let gone = 0;

  for (const job of jobs) {
    const result = await processOneJob(admin, job);
    if (result.outcome === "stopped") {
      stopped += 1;
      delivered += result.delivered;
      gone += result.gone;
    } else if (result.outcome === "rescheduled") {
      rescheduled += 1;
      delivered += result.delivered;
      gone += result.gone;
    } else {
      failed += 1;
    }
  }

  logKassaPush("worker.done", {
    claimed: jobs.length,
    stopped,
    rescheduled,
    failed,
    delivered,
    gone,
  });

  return { claimed: jobs.length, stopped, rescheduled, failed, delivered, gone };
}

export function verifyKassaOrderPushCronSecret(request: Request): boolean {
  const expected = process.env.KASSA_ORDER_PUSH_CRON_SECRET?.trim() ?? "";
  if (!expected) return false;

  const headerSecret = request.headers.get("x-nfcmenu-cron-secret")?.trim() ?? "";
  const auth = request.headers.get("authorization")?.trim() ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";

  return safeEqual(expected, headerSecret) || safeEqual(expected, bearer);
}

type JobOutcome =
  | { outcome: "stopped" | "rescheduled"; delivered: number; gone: number }
  | { outcome: "failed" };

async function processOneJob(admin: SupabaseClient, job: OutboxJob): Promise<JobOutcome> {
  // Always re-check live order status + business before any send.
  const orderStatus = await loadOrderStatusForJob(admin, job.orderId, job.businessId);
  if (orderStatus !== "new") {
    const stopped = await markJobStopped(admin, job);
    logKassaPush("worker.stop_not_new", {
      orderId: shortId(job.orderId),
      status: orderStatus || "missing",
      marked: stopped,
    });
    return { outcome: "stopped", delivered: 0, gone: 0 };
  }

  const cashierSubs = await loadActiveSubscriptions(admin, job.businessId);
  const ownerSubs = await loadOwnerSubscriptions(admin, job.businessId);
  const subs = [...cashierSubs, ...ownerSubs];
  if (subs.length === 0) {
    // Keep reminding while status=new: cashier/owner may enable push later.
    // Stop only when order leaves new (trigger + status re-check above/below).
    const { data: rescheduled } = await admin.rpc("mark_cashier_order_push_reschedule", {
      p_job_id: job.jobId,
      p_claim_token: job.claimToken,
      p_reschedule_seconds: KASSA_PUSH_REMIND_INTERVAL_SEC,
    });
    logKassaPush("worker.wait_no_recipients", {
      orderId: shortId(job.orderId),
      rescheduled: rescheduled === true,
      nextInSec: KASSA_PUSH_REMIND_INTERVAL_SEC,
    });
    if (rescheduled !== true) {
      return { outcome: "stopped", delivered: 0, gone: 0 };
    }
    return { outcome: "rescheduled", delivered: 0, gone: 0 };
  }

  const code = shortOrderCode(job.orderId);
  // No name/phone/comment/items — navigation + short code only.
  const kassaPath = `/kassa/?order=${encodeURIComponent(job.orderId)}`;
  const adminPath = `/admin?order=${encodeURIComponent(job.orderId)}`;

  let delivered = 0;
  let gone = 0;
  let softFail = false;

  for (const sub of subs) {
    const openPath = sub.kind === "owner" ? adminPath : kassaPath;
    const payload = JSON.stringify({
      url: openPath,
      orderId: job.orderId,
      code,
      audience: sub.kind,
    });

    const sendResult = await sendWithTransientRetries({
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
      payload,
    });

    if (sendResult.ok) {
      delivered += 1;
      continue;
    }

    if (sendResult.gone) {
      const table =
        sub.kind === "owner" ? "owner_order_push_subscriptions" : "cashier_push_subscriptions";
      const deleted = await admin.from(table).delete().eq("id", sub.id);
      if (!deleted.error) gone += 1;
      logKassaPush("send.gone", {
        subscriptionId: shortId(sub.id),
        orderId: shortId(job.orderId),
        endpointHost: pushEndpointHost(sub.endpoint),
        kind: sub.kind,
      });
      continue;
    }

    softFail = true;
    logKassaPush("send.failed", {
      subscriptionId: shortId(sub.id),
      orderId: shortId(job.orderId),
      endpointHost: pushEndpointHost(sub.endpoint),
      errorCode: sendResult.errorCode || "transient",
      kind: sub.kind,
    });
  }

  // All recipients transient-failed → backoff (not a tight loop).
  if (softFail && delivered === 0) {
    await admin.rpc("mark_cashier_order_push_failed", {
      p_job_id: job.jobId,
      p_claim_token: job.claimToken,
      p_error: "transient_send",
      p_retryable: true,
      p_max_attempts: MAX_JOB_ATTEMPTS,
      p_base_backoff_seconds: KASSA_PUSH_REMIND_INTERVAL_SEC,
    });
    return { outcome: "failed" };
  }

  // Re-check after send: accept/cancel during the wave must stop reminders.
  const statusAfter = await loadOrderStatusForJob(admin, job.orderId, job.businessId);
  if (statusAfter !== "new") {
    const stopped = await markJobStopped(admin, job);
    logKassaPush("worker.stop_after_send", {
      orderId: shortId(job.orderId),
      status: statusAfter || "missing",
      marked: stopped,
      delivered,
      gone,
    });
    return { outcome: "stopped", delivered, gone };
  }

  const { data: rescheduled } = await admin.rpc("mark_cashier_order_push_reschedule", {
    p_job_id: job.jobId,
    p_claim_token: job.claimToken,
    p_reschedule_seconds: KASSA_PUSH_REMIND_INTERVAL_SEC,
  });

  if (rescheduled !== true) {
    // Likely stopped by status trigger / parallel worker — treat as stop.
    logKassaPush("worker.reschedule_stale", { orderId: shortId(job.orderId) });
    return { outcome: "stopped", delivered, gone };
  }

  logKassaPush("worker.rescheduled", {
    orderId: shortId(job.orderId),
    recipients: subs.length,
    delivered,
    gone,
    nextInSec: KASSA_PUSH_REMIND_INTERVAL_SEC,
  });

  return { outcome: "rescheduled", delivered, gone };
}

async function loadOrderStatusForJob(
  admin: SupabaseClient,
  orderId: string,
  businessId: string,
): Promise<string | null> {
  const { data, error } = await admin
    .from("orders")
    .select("status, business_id")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (error || !data) return null;
  if (typeof data.business_id === "string" && data.business_id !== businessId) return null;
  return typeof data.status === "string" ? data.status.trim().toLowerCase() : null;
}

async function markJobStopped(admin: SupabaseClient, job: OutboxJob): Promise<boolean> {
  const { data } = await admin.rpc("mark_cashier_order_push_sent", {
    p_job_id: job.jobId,
    p_claim_token: job.claimToken,
  });
  return data === true;
}

async function loadActiveSubscriptions(
  admin: SupabaseClient,
  businessId: string,
): Promise<SubRow[]> {
  const { data, error } = await admin
    .from("cashier_push_subscriptions")
    .select("id, endpoint, p256dh, auth, cashier_id, cashier_accounts!inner(active, business_id)")
    .eq("business_id", businessId)
    .eq("cashier_accounts.active", true)
    .eq("cashier_accounts.business_id", businessId);

  if (error) {
    // Fallback without embed if FK hint unsupported — filter in two queries.
    logKassaPush("recipients.embed_failed", { code: error.code ?? "" });
    return loadActiveSubscriptionsFallback(admin, businessId);
  }

  const rows: SubRow[] = [];
  for (const raw of Array.isArray(data) ? data : []) {
    if (typeof raw.id !== "string") continue;
    if (typeof raw.endpoint !== "string") continue;
    if (typeof raw.p256dh !== "string" || typeof raw.auth !== "string") continue;
    rows.push({
      id: raw.id,
      endpoint: raw.endpoint,
      p256dh: raw.p256dh,
      auth: raw.auth,
      kind: "cashier",
    });
  }
  return rows;
}

async function loadActiveSubscriptionsFallback(
  admin: SupabaseClient,
  businessId: string,
): Promise<SubRow[]> {
  const { data: cashiers } = await admin
    .from("cashier_accounts")
    .select("id")
    .eq("business_id", businessId)
    .eq("active", true);

  const cashierIds = (Array.isArray(cashiers) ? cashiers : [])
    .map((row) => (typeof row.id === "string" ? row.id : ""))
    .filter(Boolean);
  if (cashierIds.length === 0) return [];

  const { data: subs } = await admin
    .from("cashier_push_subscriptions")
    .select("id, endpoint, p256dh, auth, cashier_id")
    .eq("business_id", businessId)
    .in("cashier_id", cashierIds);

  const rows: SubRow[] = [];
  for (const raw of Array.isArray(subs) ? subs : []) {
    if (typeof raw.id !== "string") continue;
    if (typeof raw.endpoint !== "string") continue;
    if (typeof raw.p256dh !== "string" || typeof raw.auth !== "string") continue;
    rows.push({
      id: raw.id,
      endpoint: raw.endpoint,
      p256dh: raw.p256dh,
      auth: raw.auth,
      kind: "cashier",
    });
  }
  return rows;
}

/** Owner cabinet devices (migration 88). Missing table → empty list, never throws. */
async function loadOwnerSubscriptions(
  admin: SupabaseClient,
  businessId: string,
): Promise<SubRow[]> {
  const { data, error } = await admin
    .from("owner_order_push_subscriptions")
    .select("id, endpoint, p256dh, auth, owner_user_id, businesses!inner(owner_id)")
    .eq("business_id", businessId);

  if (error) {
    if (/does not exist|schema cache|Could not find the table/i.test(error.message)) {
      return [];
    }
    // Fallback without embed: filter owner_user_id against businesses.owner_id
    return loadOwnerSubscriptionsFallback(admin, businessId);
  }

  const rows: SubRow[] = [];
  for (const raw of Array.isArray(data) ? data : []) {
    if (typeof raw.id !== "string") continue;
    if (typeof raw.endpoint !== "string") continue;
    if (typeof raw.p256dh !== "string" || typeof raw.auth !== "string") continue;
    const biz = raw.businesses as { owner_id?: unknown } | { owner_id?: unknown }[] | null;
    const ownerId = Array.isArray(biz)
      ? biz[0]?.owner_id
      : biz && typeof biz === "object"
        ? biz.owner_id
        : null;
    const rowOwner = typeof raw.owner_user_id === "string" ? raw.owner_user_id : "";
    if (typeof ownerId === "string" && rowOwner && ownerId !== rowOwner) continue;
    rows.push({
      id: raw.id,
      endpoint: raw.endpoint,
      p256dh: raw.p256dh,
      auth: raw.auth,
      kind: "owner",
    });
  }
  return rows;
}

async function loadOwnerSubscriptionsFallback(
  admin: SupabaseClient,
  businessId: string,
): Promise<SubRow[]> {
  const { data: business } = await admin
    .from("businesses")
    .select("owner_id")
    .eq("id", businessId)
    .maybeSingle();
  const ownerId =
    business && typeof business.owner_id === "string" ? business.owner_id : "";
  if (!ownerId) return [];

  const { data: subs, error } = await admin
    .from("owner_order_push_subscriptions")
    .select("id, endpoint, p256dh, auth, owner_user_id")
    .eq("business_id", businessId)
    .eq("owner_user_id", ownerId);

  if (error) return [];

  const rows: SubRow[] = [];
  for (const raw of Array.isArray(subs) ? subs : []) {
    if (typeof raw.id !== "string") continue;
    if (typeof raw.endpoint !== "string") continue;
    if (typeof raw.p256dh !== "string" || typeof raw.auth !== "string") continue;
    rows.push({
      id: raw.id,
      endpoint: raw.endpoint,
      p256dh: raw.p256dh,
      auth: raw.auth,
      kind: "owner",
    });
  }
  return rows;
}

function parseClaimedJobs(raw: unknown): OutboxJob[] {
  if (!Array.isArray(raw)) return [];
  const jobs: OutboxJob[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const jobId = typeof r.job_id === "string" ? r.job_id : "";
    const claimToken = typeof r.claim_token === "string" ? r.claim_token : "";
    const businessId = typeof r.business_id === "string" ? r.business_id : "";
    const orderId = typeof r.order_id === "string" ? r.order_id : "";
    const attemptCount = typeof r.attempt_count === "number" ? r.attempt_count : 0;
    if (!UUID_RE.test(jobId) || !UUID_RE.test(claimToken)) continue;
    if (!UUID_RE.test(businessId) || !UUID_RE.test(orderId)) continue;
    jobs.push({ jobId, claimToken, businessId, orderId, attemptCount });
  }
  return jobs;
}

async function sendWithTransientRetries(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  payload: string;
}): Promise<{ ok: true } | { ok: false; gone: boolean; errorCode: string }> {
  let lastCode = "transient";
  for (let attempt = 1; attempt <= TRANSIENT_SEND_ATTEMPTS; attempt += 1) {
    try {
      await sendNotification(
        {
          endpoint: input.endpoint,
          keys: { p256dh: input.p256dh, auth: input.auth },
        },
        input.payload,
        {
          TTL: 60 * 60,
          urgency: "high",
          headers: {},
        },
      );
      return { ok: true };
    } catch (error) {
      const statusCode = extractStatusCode(error);
      if (statusCode === 404 || statusCode === 410) {
        return { ok: false, gone: true, errorCode: String(statusCode) };
      }
      lastCode = statusCode ? String(statusCode) : "transient";
      if (statusCode === 429 || (statusCode !== null && statusCode >= 500) || statusCode === null) {
        await sleep(40 * attempt);
        continue;
      }
      return { ok: false, gone: false, errorCode: lastCode };
    }
  }
  return { ok: false, gone: false, errorCode: lastCode };
}

function extractStatusCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === "number" && Number.isFinite(statusCode)) return statusCode;
  return null;
}

function isValidPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function safeEqual(expected: string, provided: string) {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
