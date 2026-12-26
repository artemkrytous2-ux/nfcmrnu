/**
 * Outbox worker for venue marketing Web Push (migration 83).
 * Isolated from guest order-ready (72) and cashier push (77).
 *
 * No external Cron: after create, batches self-chain via internal POST.
 * Delayed retry wake uses Next.js `after()` (best-effort on App Platform).
 */

import { timingSafeEqual } from "node:crypto";
import { sendNotification, setVapidDetails } from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { getWebPushVapidConfig } from "@/lib/web-push-config";
import { logGuestPush, pushEndpointHost, shortId } from "@/lib/guest-push-log";
import { VENUE_PUBLIC_ORIGIN } from "@/lib/venue-slug";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLAIM_TTL_SEC = 60;
const CLAIM_MAX_ATTEMPTS = 12;
export const VENUE_MARKETING_PUSH_BATCH_LIMIT = 40;
/** Max sequential self-POSTs from one root kick (40 * 25 = 1000 ready deliveries). */
export const VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH = 25;
const SEND_CONCURRENCY = 4;
const TRANSIENT_SEND_ATTEMPTS = 3;
/** Cap delayed after()-sleep (platform may freeze longer waits). */
const DELAYED_KICK_MAX_MS = 55_000;
const DELAYED_KICK_MIN_MS = 2_000;
const DELAYED_KICK_MAX_ROUNDS = 24;

type ClaimedDelivery = {
  id: string;
  campaignId: string;
  businessId: string;
  subscriptionId: string;
  endpoint: string;
  claimToken: string;
  attemptCount: number;
};

type CampaignMeta = {
  body: string;
  venueName: string;
  venueSlug: string;
};

export type VenueMarketingPushWorkerResult = {
  claimed: number;
  sent: number;
  failed: number;
  gone: number;
  skipped: number;
  chainDepth: number;
  chainedNext: boolean;
  delayedKickMs: number | null;
  moreReadyLikely: boolean;
};

export type VenueMarketingPushKickResult =
  | { ok: true; mode: "immediate" | "delayed"; chainDepth: number; delayMs?: number }
  | { ok: false; reason: "missing_secret" | "network" | "http"; message: string; httpStatus?: number };

/**
 * Claim one batch (≤40) and send. Expired leases are reclaimable via RPC claim.
 * Does not loop — caller schedules the next chain hop.
 */
export async function processVenueMarketingPushDeliveries(
  admin: SupabaseClient,
  options?: { limit?: number; chainDepth?: number },
): Promise<VenueMarketingPushWorkerResult> {
  const chainDepth = Math.max(0, Math.floor(options?.chainDepth ?? 0));
  const vapid = getWebPushVapidConfig();
  if (!vapid) {
    logGuestPush("venue.worker.vapid_missing");
    return emptyResult(chainDepth);
  }

  const limit = Math.max(
    1,
    Math.min(
      typeof options?.limit === "number" && Number.isFinite(options.limit)
        ? Math.floor(options.limit)
        : VENUE_MARKETING_PUSH_BATCH_LIMIT,
      VENUE_MARKETING_PUSH_BATCH_LIMIT,
    ),
  );

  const { data, error } = await admin.rpc("claim_business_push_campaign_deliveries", {
    p_limit: limit,
    p_ttl_seconds: CLAIM_TTL_SEC,
    p_max_attempts: CLAIM_MAX_ATTEMPTS,
  });

  if (error) {
    logGuestPush("venue.worker.claim_failed", {
      code: error.code ?? "",
      message: error.message.slice(0, 120),
      chainDepth,
    });
    throw new Error("claim_failed");
  }

  const claimed = parseClaimedDeliveries(data);
  if (claimed.length === 0) {
    return emptyResult(chainDepth);
  }

  setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  const campaignCache = new Map<string, CampaignMeta | null>();
  let sent = 0;
  let failed = 0;
  let gone = 0;
  let skipped = 0;

  await mapPool(claimed, SEND_CONCURRENCY, async (row) => {
    const outcome = await processOneDelivery(admin, row, campaignCache);
    if (outcome === "sent") sent += 1;
    else if (outcome === "gone") gone += 1;
    else if (outcome === "failed") failed += 1;
    else skipped += 1;
  });

  const moreReadyLikely = claimed.length >= limit;

  logGuestPush("venue.worker.done", {
    claimed: claimed.length,
    sent,
    failed,
    gone,
    skipped,
    chainDepth,
    moreReadyLikely,
  });

  return {
    claimed: claimed.length,
    sent,
    failed,
    gone,
    skipped,
    chainDepth,
    chainedNext: false,
    delayedKickMs: null,
    moreReadyLikely,
  };
}

/**
 * After a batch: chain next hop if more ready work, else best-effort delayed wake for backoff.
 */
export async function continueVenueMarketingPushAfterBatch(
  admin: SupabaseClient,
  batch: VenueMarketingPushWorkerResult,
  options?: { scheduleDelayed?: (delayMs: number, round: number) => void },
): Promise<VenueMarketingPushWorkerResult> {
  const chainDepth = batch.chainDepth;

  if (batch.moreReadyLikely && chainDepth + 1 < VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH) {
    // Fire-and-forget next hop — do not await (avoids one long HTTP spanning all batches).
    void kickVenueMarketingPushWorkerRequest({
      chainDepth: chainDepth + 1,
      mode: "immediate",
    }).then((kick) => {
      if (!kick.ok) {
        logGuestPush("venue.worker.chain_kick_failed", {
          chainDepth,
          reason: kick.reason,
          message: kick.message.slice(0, 120),
        });
        return;
      }
      logGuestPush("venue.worker.chain_scheduled", {
        chainDepth,
        nextDepth: chainDepth + 1,
      });
    });
    return { ...batch, chainedNext: true };
  }

  if (batch.moreReadyLikely && chainDepth + 1 >= VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH) {
    logGuestPush("venue.worker.chain_depth_cap", {
      chainDepth,
      max: VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH,
    });
    // Reset depth via a short delayed self-kick (new root hop at chainDepth 0).
    if (options?.scheduleDelayed) {
      options.scheduleDelayed(DELAYED_KICK_MIN_MS, 0);
      logGuestPush("venue.worker.chain_cap_requeue", {
        delayMs: DELAYED_KICK_MIN_MS,
        chainDepth,
      });
      return { ...batch, delayedKickMs: DELAYED_KICK_MIN_MS };
    }
  }

  // No more immediately-ready work (or empty claim): look for backoff wake.
  const delayMs = await computeDelayedKickMs(admin);
  if (delayMs != null && options?.scheduleDelayed) {
    options.scheduleDelayed(delayMs, 0);
    logGuestPush("venue.worker.delayed_kick_scheduled", {
      delayMs,
      chainDepth,
    });
    return { ...batch, delayedKickMs: delayMs };
  }

  return batch;
}

export async function kickVenueMarketingPushWorkerRequest(input?: {
  chainDepth?: number;
  mode?: "immediate" | "delayed";
  delayedRound?: number;
  limit?: number;
}): Promise<VenueMarketingPushKickResult> {
  const secret = process.env.VENUE_MARKETING_PUSH_CRON_SECRET?.trim() ?? "";
  if (!secret) {
    logGuestPush("venue.worker.kick_missing_secret", {
      mode: input?.mode ?? "immediate",
    });
    return {
      ok: false,
      reason: "missing_secret",
      message:
        "Не задан VENUE_MARKETING_PUSH_CRON_SECRET — worker не запущен. Кампания создана, доставка ждёт конфигурации.",
    };
  }

  const origin = VENUE_PUBLIC_ORIGIN.replace(/\/$/, "");
  const url = `${origin}/api/internal/venue-marketing-push`;
  const chainDepth = Math.max(0, Math.floor(input?.chainDepth ?? 0));
  const delayedRound = Math.max(0, Math.floor(input?.delayedRound ?? 0));

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
        "X-NFCMENU-Cron-Secret": secret,
      },
      body: JSON.stringify({
        limit: input?.limit ?? VENUE_MARKETING_PUSH_BATCH_LIMIT,
        chainDepth,
        delayedRound,
        mode: input?.mode ?? "immediate",
      }),
      cache: "no-store",
    });

    if (!response.ok) {
      const text = (await response.text().catch(() => "")).slice(0, 120);
      logGuestPush("venue.worker.kick_http_error", {
        httpStatus: response.status,
        chainDepth,
        body: text,
      });
      return {
        ok: false,
        reason: "http",
        message: `Worker HTTP ${response.status}`,
        httpStatus: response.status,
      };
    }

    return {
      ok: true,
      mode: input?.mode === "delayed" ? "delayed" : "immediate",
      chainDepth,
      delayMs: undefined,
    };
  } catch (error) {
    logGuestPush("venue.worker.kick_network", { chainDepth }, error);
    return {
      ok: false,
      reason: "network",
      message: "Не удалось вызвать worker (сеть).",
    };
  }
}

/**
 * Fire-and-forget kick with a few retries (create path). Never throws.
 */
export function kickVenueMarketingPushWorker(): void {
  void (async () => {
    let last: VenueMarketingPushKickResult | null = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      last = await kickVenueMarketingPushWorkerRequest({
        chainDepth: 0,
        mode: "immediate",
      });
      if (last.ok) return;
      if (last.reason === "missing_secret") return;
      await sleep(80 * attempt);
    }
    if (last && !last.ok) {
      logGuestPush("venue.worker.kick_exhausted", {
        reason: last.reason,
        message: last.message.slice(0, 120),
      });
    }
  })();
}

export function verifyVenueMarketingPushCronSecret(request: Request): boolean {
  const expected = process.env.VENUE_MARKETING_PUSH_CRON_SECRET?.trim() ?? "";
  if (!expected) return false;

  const headerSecret = request.headers.get("x-nfcmenu-cron-secret")?.trim() ?? "";
  const auth = request.headers.get("authorization")?.trim() ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";

  return safeEqual(expected, headerSecret) || safeEqual(expected, bearer);
}

export function createVenueMarketingPushAdmin(): SupabaseClient | null {
  return createServiceRoleClient();
}

export function hasVenueMarketingPushCronSecret(): boolean {
  return Boolean(process.env.VENUE_MARKETING_PUSH_CRON_SECRET?.trim());
}

/**
 * Earliest future next_attempt_at among pending/processing rows still under max attempts.
 * Used only to schedule a best-effort delayed self-kick (not a Cron substitute).
 */
export async function computeDelayedKickMs(admin: SupabaseClient): Promise<number | null> {
  const now = Date.now();
  const pushDelay = await probeDeliveryRetryMs(
    admin,
    "business_push_campaign_deliveries",
    now,
  );
  const telegramDelay = await probeDeliveryRetryMs(
    admin,
    "business_push_campaign_telegram_deliveries",
    now,
  );

  const candidates = [pushDelay, telegramDelay].filter(
    (value): value is number => typeof value === "number",
  );
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

async function probeDeliveryRetryMs(
  admin: SupabaseClient,
  table: "business_push_campaign_deliveries" | "business_push_campaign_telegram_deliveries",
  now: number,
): Promise<number | null> {
  const { data, error } = await admin
    .from(table)
    .select("next_attempt_at, status, claim_until, attempt_count")
    .in("status", ["pending", "processing"])
    .lt("attempt_count", CLAIM_MAX_ATTEMPTS)
    .gt("next_attempt_at", new Date(now).toISOString())
    .order("next_attempt_at", { ascending: true })
    .limit(1);

  if (error) {
    if (/does not exist|schema cache|Could not find/i.test(error.message)) return null;
    logGuestPush("venue.worker.retry_probe_failed", {
      table,
      message: error.message.slice(0, 120),
    });
    return null;
  }

  const row = Array.isArray(data) ? data[0] : null;
  if (!row || typeof row.next_attempt_at !== "string") return null;

  const target = Date.parse(row.next_attempt_at);
  if (!Number.isFinite(target)) return null;

  let waitUntil = target;
  if (
    row.status === "processing" &&
    typeof row.claim_until === "string" &&
    Date.parse(row.claim_until) > now
  ) {
    waitUntil = Math.max(waitUntil, Date.parse(row.claim_until));
  }

  const raw = waitUntil - now;
  if (raw <= 0) return DELAYED_KICK_MIN_MS;
  return Math.min(Math.max(raw, DELAYED_KICK_MIN_MS), DELAYED_KICK_MAX_MS);
}

export function scheduleDelayedVenueMarketingKick(input: {
  delayMs: number;
  delayedRound: number;
  schedule: (task: () => Promise<void>) => void;
}): void {
  const round = Math.max(0, Math.floor(input.delayedRound));
  if (round >= DELAYED_KICK_MAX_ROUNDS) {
    logGuestPush("venue.worker.delayed_round_cap", { round });
    return;
  }

  const delayMs = Math.min(
    Math.max(Math.floor(input.delayMs), DELAYED_KICK_MIN_MS),
    DELAYED_KICK_MAX_MS,
  );

  input.schedule(async () => {
    await sleep(delayMs);
    const kick = await kickVenueMarketingPushWorkerRequest({
      chainDepth: 0,
      mode: "delayed",
      delayedRound: round + 1,
    });
    if (!kick.ok) {
      logGuestPush("venue.worker.delayed_kick_failed", {
        reason: kick.reason,
        message: kick.message.slice(0, 120),
        round,
        delayMs,
      });
    } else {
      logGuestPush("venue.worker.delayed_kick_fired", { round, delayMs });
    }
  });
}

async function processOneDelivery(
  admin: SupabaseClient,
  row: ClaimedDelivery,
  campaignCache: Map<string, CampaignMeta | null>,
): Promise<"sent" | "failed" | "gone" | "skipped"> {
  try {
    const meta = await loadCampaignMeta(admin, row.campaignId, row.businessId, campaignCache);
    if (!meta) {
      await failDelivery(admin, row, "missing_campaign", false);
      return "failed";
    }

    if (!PUBLIC_MENU_SLUG_PATTERN.test(meta.venueSlug)) {
      await failDelivery(admin, row, "bad_slug", false);
      return "failed";
    }

    const keys = await loadSubscriptionKeys(admin, row.subscriptionId, row.businessId);
    if (!keys) {
      await failDelivery(admin, row, "missing_keys", true);
      return "gone";
    }

    const openPath = `/m/${encodeURIComponent(meta.venueSlug)}`;
    const payload = JSON.stringify({
      type: "venue_marketing",
      title: meta.venueName.slice(0, 80) || "NFCMENU",
      body: meta.body.slice(0, 180),
      url: openPath,
    });

    const sendResult = await sendWithTransientRetries({
      endpoint: keys.endpoint || row.endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      payload,
    });

    if (sendResult.ok) {
      const completed = await completeDelivery(admin, row);
      if (!completed) {
        logGuestPush("venue.worker.complete_stale", {
          deliveryId: shortId(row.id),
          campaignId: shortId(row.campaignId),
        });
        return "skipped";
      }
      logGuestPush("venue.worker.sent", {
        deliveryId: shortId(row.id),
        endpointHost: pushEndpointHost(keys.endpoint || row.endpoint),
      });
      return "sent";
    }

    if (sendResult.gone) {
      await failDelivery(admin, row, sendResult.errorCode || "410", true);
      logGuestPush("venue.worker.gone", {
        deliveryId: shortId(row.id),
        endpointHost: pushEndpointHost(keys.endpoint || row.endpoint),
        errorCode: sendResult.errorCode,
      });
      return "gone";
    }

    await failDelivery(admin, row, sendResult.errorCode || "transient", false);
    logGuestPush("venue.worker.failed", {
      deliveryId: shortId(row.id),
      endpointHost: pushEndpointHost(keys.endpoint || row.endpoint),
      errorCode: sendResult.errorCode,
    });
    return "failed";
  } catch (error) {
    logGuestPush(
      "venue.worker.delivery_throw",
      { deliveryId: shortId(row.id) },
      error,
    );
    try {
      await failDelivery(admin, row, "worker_throw", false);
    } catch {
      // keep going
    }
    return "failed";
  }
}

async function loadCampaignMeta(
  admin: SupabaseClient,
  campaignId: string,
  businessId: string,
  cache: Map<string, CampaignMeta | null>,
): Promise<CampaignMeta | null> {
  const cacheKey = `${campaignId}:${businessId}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey) ?? null;

  const { data: campaign, error: campaignError } = await admin
    .from("business_push_campaigns")
    .select("body, business_id")
    .eq("id", campaignId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (campaignError || !campaign || typeof campaign.body !== "string") {
    cache.set(cacheKey, null);
    return null;
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("name, slug")
    .eq("id", businessId)
    .maybeSingle();

  if (businessError || !business) {
    cache.set(cacheKey, null);
    return null;
  }

  const venueSlug =
    typeof business.slug === "string" ? business.slug.trim().toLowerCase() : "";
  const venueName =
    typeof business.name === "string" && business.name.trim()
      ? business.name.trim()
      : "NFCMENU";
  const body = campaign.body.trim();
  if (!body || !venueSlug) {
    cache.set(cacheKey, null);
    return null;
  }

  const meta: CampaignMeta = { body, venueName, venueSlug };
  cache.set(cacheKey, meta);
  return meta;
}

async function loadSubscriptionKeys(
  admin: SupabaseClient,
  subscriptionId: string,
  businessId: string,
): Promise<{ endpoint: string; p256dh: string; auth: string } | null> {
  const { data, error } = await admin
    .from("guest_venue_push_subscriptions")
    .select("endpoint, p256dh, auth")
    .eq("id", subscriptionId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (error || !data) return null;

  const endpoint = typeof data.endpoint === "string" ? data.endpoint.trim() : "";
  const p256dh = typeof data.p256dh === "string" ? data.p256dh.trim() : "";
  const auth = typeof data.auth === "string" ? data.auth.trim() : "";
  if (!endpoint || !p256dh || !auth) return null;
  return { endpoint, p256dh, auth };
}

async function completeDelivery(
  admin: SupabaseClient,
  row: ClaimedDelivery,
): Promise<boolean> {
  const { data, error } = await admin.rpc("complete_business_push_campaign_delivery", {
    p_delivery_id: row.id,
    p_claim_token: row.claimToken,
    p_business_id: row.businessId,
  });
  if (error) {
    logGuestPush("venue.worker.complete_rpc_error", {
      deliveryId: shortId(row.id),
      message: error.message.slice(0, 120),
    });
    return false;
  }
  return data === true;
}

async function failDelivery(
  admin: SupabaseClient,
  row: ClaimedDelivery,
  errorCode: string,
  gone: boolean,
): Promise<void> {
  const { error } = await admin.rpc("fail_business_push_campaign_delivery", {
    p_delivery_id: row.id,
    p_claim_token: row.claimToken,
    p_business_id: row.businessId,
    p_error: String(errorCode || "").slice(0, 500),
    p_gone: gone,
    p_delay_seconds: null,
  });
  if (error) {
    logGuestPush("venue.worker.fail_rpc_error", {
      deliveryId: shortId(row.id),
      gone,
      message: error.message.slice(0, 120),
    });
  }
}

function parseClaimedDeliveries(data: unknown): ClaimedDelivery[] {
  const rows = Array.isArray(data) ? data : data == null ? [] : [data];
  const out: ClaimedDelivery[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id : "";
    const campaignId = typeof r.campaign_id === "string" ? r.campaign_id : "";
    const businessId = typeof r.business_id === "string" ? r.business_id : "";
    const subscriptionId = typeof r.subscription_id === "string" ? r.subscription_id : "";
    const endpoint = typeof r.endpoint === "string" ? r.endpoint : "";
    const claimToken = typeof r.claim_token === "string" ? r.claim_token : "";
    const attemptCount =
      typeof r.attempt_count === "number" && Number.isFinite(r.attempt_count)
        ? Math.floor(r.attempt_count)
        : 0;
    if (
      !UUID_RE.test(id) ||
      !UUID_RE.test(campaignId) ||
      !UUID_RE.test(businessId) ||
      !UUID_RE.test(subscriptionId) ||
      !UUID_RE.test(claimToken)
    ) {
      continue;
    }
    out.push({
      id,
      campaignId,
      businessId,
      subscriptionId,
      endpoint,
      claimToken,
      attemptCount,
    });
  }
  return out;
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
          urgency: "normal",
        },
      );
      return { ok: true };
    } catch (error) {
      const statusCode = extractStatusCode(error);
      if (statusCode === 404 || statusCode === 410) {
        return { ok: false, gone: true, errorCode: String(statusCode) };
      }
      lastCode = statusCode ? `http_${statusCode}` : "network";
      const transient =
        statusCode === null ||
        statusCode === 408 ||
        statusCode === 429 ||
        statusCode >= 500;
      if (!transient || attempt >= TRANSIENT_SEND_ATTEMPTS) {
        return { ok: false, gone: false, errorCode: lastCode };
      }
      await sleep(40 * attempt);
    }
  }
  return { ok: false, gone: false, errorCode: lastCode };
}

async function mapPool<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const workers = Math.max(1, Math.min(concurrency, items.length));
  let index = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (index < items.length) {
        const current = index;
        index += 1;
        await fn(items[current]);
      }
    }),
  );
}

function extractStatusCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === "number" && Number.isFinite(statusCode)) return statusCode;
  return null;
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

function emptyResult(chainDepth: number): VenueMarketingPushWorkerResult {
  return {
    claimed: 0,
    sent: 0,
    failed: 0,
    gone: 0,
    skipped: 0,
    chainDepth,
    chainedNext: false,
    delayedKickMs: null,
    moreReadyLikely: false,
  };
}
