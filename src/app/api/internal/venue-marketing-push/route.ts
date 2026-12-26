import { after } from "next/server";
import {
  continueVenueMarketingPushAfterBatch,
  createVenueMarketingPushAdmin,
  processVenueMarketingPushDeliveries,
  scheduleDelayedVenueMarketingKick,
  verifyVenueMarketingPushCronSecret,
  VENUE_MARKETING_PUSH_BATCH_LIMIT,
  VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH,
} from "@/lib/venue-marketing-push-server";
import { processVenueMarketingTelegramDeliveries } from "@/lib/venue-marketing-telegram-server";
import { logGuestPush } from "@/lib/guest-push-log";

/**
 * Outbox worker for venue marketing campaigns (Web Push 83 + Telegram 87).
 * Triggered by: kick after campaign create + self-chain / delayed after() wakes.
 * Auth: Bearer / X-NFCMENU-Cron-Secret = VENUE_MARKETING_PUSH_CRON_SECRET
 * Channel failures stay independent. No external Cron required for ready batches.
 */
export async function POST(request: Request) {
  if (!verifyVenueMarketingPushCronSecret(request)) {
    return Response.json({ ok: false }, { status: 401 });
  }

  const admin = createVenueMarketingPushAdmin();
  if (!admin) {
    return Response.json({ ok: false, status: "config" }, { status: 503 });
  }

  let limit = VENUE_MARKETING_PUSH_BATCH_LIMIT;
  let chainDepth = 0;
  let delayedRound = 0;

  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const body = (await request.json()) as {
        limit?: unknown;
        chainDepth?: unknown;
        delayedRound?: unknown;
        mode?: unknown;
      };
      if (typeof body.limit === "number" && Number.isFinite(body.limit)) {
        limit = Math.max(1, Math.min(Math.floor(body.limit), VENUE_MARKETING_PUSH_BATCH_LIMIT));
      }
      if (typeof body.chainDepth === "number" && Number.isFinite(body.chainDepth)) {
        chainDepth = Math.max(0, Math.floor(body.chainDepth));
      }
      if (typeof body.delayedRound === "number" && Number.isFinite(body.delayedRound)) {
        delayedRound = Math.max(0, Math.floor(body.delayedRound));
      }
      void body.mode;
    } catch {
      // empty body is fine
    }
  }

  if (chainDepth >= VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH) {
    logGuestPush("venue.worker.chain_rejected", {
      chainDepth,
      max: VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH,
    });
    return Response.json(
      {
        ok: false,
        status: "chain_cap",
        message: "Достигнут лимит цепочки партий",
        chainDepth,
      },
      { status: 429 },
    );
  }

  try {
    const batch = await processVenueMarketingPushDeliveries(admin, {
      limit,
      chainDepth,
    });

    let telegram = {
      claimed: 0,
      sent: 0,
      failed: 0,
      gone: 0,
      skipped: 0,
      moreReadyLikely: false,
    };
    try {
      telegram = await processVenueMarketingTelegramDeliveries(admin, { limit });
    } catch (error) {
      // Web Push batch already progressed — Telegram errors must not undo it.
      logGuestPush("venue.tg.worker.route_error", {}, error);
    }

    const continued = await continueVenueMarketingPushAfterBatch(
      admin,
      {
        ...batch,
        moreReadyLikely: batch.moreReadyLikely || telegram.moreReadyLikely,
      },
      {
        scheduleDelayed: (delayMs) => {
          scheduleDelayedVenueMarketingKick({
            delayMs,
            delayedRound,
            schedule: (task) => {
              // Best-effort: Next.js after() keeps work after the response on supporting runtimes.
              // Not a substitute for a durable scheduler if the instance is killed.
              after(() => {
                void task();
              });
            },
          });
        },
      },
    );

    return Response.json({
      ok: true,
      claimed: continued.claimed,
      sent: continued.sent,
      failed: continued.failed,
      gone: continued.gone,
      skipped: continued.skipped,
      telegramClaimed: telegram.claimed,
      telegramSent: telegram.sent,
      telegramFailed: telegram.failed,
      telegramGone: telegram.gone,
      telegramSkipped: telegram.skipped,
      chainDepth: continued.chainDepth,
      chainedNext: continued.chainedNext,
      delayedKickMs: continued.delayedKickMs,
      moreReadyLikely: continued.moreReadyLikely,
      maxChainDepth: VENUE_MARKETING_PUSH_MAX_CHAIN_DEPTH,
    });
  } catch (error) {
    logGuestPush("venue.worker.route_error", {}, error);
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({ ok: false }, { status: 405 });
}
