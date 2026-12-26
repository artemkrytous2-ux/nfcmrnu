/**
 * Outbox worker for venue marketing Telegram deliveries (migration 87).
 * Shares campaigns with Web Push (83). Channel failures stay independent.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { logGuestPush, shortId } from "@/lib/guest-push-log";
import { sendVenueGuestTelegramMarketing } from "@/lib/venue-telegram-bot";

const CLAIM_TTL_SEC = 60;
const CLAIM_MAX_ATTEMPTS = 12;
export const VENUE_MARKETING_TELEGRAM_BATCH_LIMIT = 40;
const SEND_CONCURRENCY = 3;

type ClaimedTelegramDelivery = {
  id: string;
  campaignId: string;
  businessId: string;
  telegramUserId: string;
  claimToken: string;
  attemptCount: number;
};

type CampaignBodyCache = Map<string, string | null>;

export type VenueMarketingTelegramWorkerResult = {
  claimed: number;
  sent: number;
  failed: number;
  gone: number;
  skipped: number;
  moreReadyLikely: boolean;
};

export async function processVenueMarketingTelegramDeliveries(
  admin: SupabaseClient,
  options?: { limit?: number },
): Promise<VenueMarketingTelegramWorkerResult> {
  const limit = Math.max(
    1,
    Math.min(
      typeof options?.limit === "number" && Number.isFinite(options.limit)
        ? Math.floor(options.limit)
        : VENUE_MARKETING_TELEGRAM_BATCH_LIMIT,
      VENUE_MARKETING_TELEGRAM_BATCH_LIMIT,
    ),
  );

  const { data, error } = await admin.rpc("claim_business_push_campaign_telegram_deliveries", {
    p_limit: limit,
    p_ttl_seconds: CLAIM_TTL_SEC,
    p_max_attempts: CLAIM_MAX_ATTEMPTS,
  });

  if (error) {
    if (/does not exist|schema cache|Could not find/i.test(error.message)) {
      return emptyResult();
    }
    logGuestPush("venue.tg.worker.claim_failed", {
      code: error.code ?? "",
      message: error.message.slice(0, 120),
    });
    throw new Error("telegram_claim_failed");
  }

  const claimed = parseClaimed(data);
  if (claimed.length === 0) return emptyResult();

  const bodyCache: CampaignBodyCache = new Map();
  let sent = 0;
  let failed = 0;
  let gone = 0;
  let skipped = 0;

  await mapPool(claimed, SEND_CONCURRENCY, async (row) => {
    const outcome = await processOne(admin, row, bodyCache);
    if (outcome === "sent") sent += 1;
    else if (outcome === "gone") gone += 1;
    else if (outcome === "failed") failed += 1;
    else skipped += 1;
  });

  logGuestPush("venue.tg.worker.done", {
    claimed: claimed.length,
    sent,
    failed,
    gone,
    skipped,
  });

  return {
    claimed: claimed.length,
    sent,
    failed,
    gone,
    skipped,
    moreReadyLikely: claimed.length >= limit,
  };
}

async function processOne(
  admin: SupabaseClient,
  row: ClaimedTelegramDelivery,
  bodyCache: CampaignBodyCache,
): Promise<"sent" | "failed" | "gone" | "skipped"> {
  try {
    const body = await loadCampaignBody(admin, row.campaignId, row.businessId, bodyCache);
    if (!body) {
      await failDelivery(admin, row, "missing_campaign", false);
      return "failed";
    }

    const outcome = await sendVenueGuestTelegramMarketing({
      admin,
      businessId: row.businessId,
      chatId: row.telegramUserId,
      text: body,
    });

    if (outcome === "sent") {
      const completed = await completeDelivery(admin, row);
      return completed ? "sent" : "skipped";
    }

    if (outcome === "blocked") {
      await failDelivery(admin, row, "bot_blocked", true);
      return "gone";
    }

    await failDelivery(admin, row, "telegram_send_failed", false);
    return "failed";
  } catch (error) {
    logGuestPush("venue.tg.worker.delivery_throw", { deliveryId: shortId(row.id) }, error);
    try {
      await failDelivery(admin, row, "worker_throw", false);
    } catch {
      // keep going
    }
    return "failed";
  }
}

async function loadCampaignBody(
  admin: SupabaseClient,
  campaignId: string,
  businessId: string,
  cache: CampaignBodyCache,
) {
  const key = `${campaignId}:${businessId}`;
  if (cache.has(key)) return cache.get(key) ?? null;

  const { data, error } = await admin
    .from("business_push_campaigns")
    .select("body")
    .eq("id", campaignId)
    .eq("business_id", businessId)
    .maybeSingle();

  const body =
    !error && typeof data?.body === "string" && data.body.trim() ? data.body.trim().slice(0, 180) : null;
  cache.set(key, body);
  return body;
}

async function completeDelivery(admin: SupabaseClient, row: ClaimedTelegramDelivery) {
  const { data, error } = await admin.rpc("complete_business_push_campaign_telegram_delivery", {
    p_delivery_id: row.id,
    p_claim_token: row.claimToken,
    p_business_id: row.businessId,
  });
  return !error && data === true;
}

async function failDelivery(
  admin: SupabaseClient,
  row: ClaimedTelegramDelivery,
  errorCode: string,
  gone: boolean,
) {
  await admin.rpc("fail_business_push_campaign_telegram_delivery", {
    p_delivery_id: row.id,
    p_claim_token: row.claimToken,
    p_business_id: row.businessId,
    p_error: errorCode.slice(0, 500),
    p_gone: gone,
  });
}

function parseClaimed(data: unknown): ClaimedTelegramDelivery[] {
  if (!Array.isArray(data)) return [];
  const rows: ClaimedTelegramDelivery[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : "";
    const campaignId = typeof row.campaign_id === "string" ? row.campaign_id : "";
    const businessId = typeof row.business_id === "string" ? row.business_id : "";
    const telegramUserId = typeof row.telegram_user_id === "string" ? row.telegram_user_id : "";
    const claimToken = typeof row.claim_token === "string" ? row.claim_token : "";
    const attemptCount =
      typeof row.attempt_count === "number" && Number.isFinite(row.attempt_count)
        ? Math.floor(row.attempt_count)
        : 0;
    if (!id || !campaignId || !businessId || !telegramUserId || !claimToken) continue;
    rows.push({ id, campaignId, businessId, telegramUserId, claimToken, attemptCount });
  }
  return rows;
}

function emptyResult(): VenueMarketingTelegramWorkerResult {
  return { claimed: 0, sent: 0, failed: 0, gone: 0, skipped: 0, moreReadyLikely: false };
}

async function mapPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
) {
  const size = Math.max(1, concurrency);
  let index = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}
