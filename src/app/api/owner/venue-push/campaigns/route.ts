import {
  createOwnerVenuePushCampaign,
  startVenueMarketingPushAfterCreate,
} from "@/lib/owner-venue-push";
import { logGuestPush } from "@/lib/guest-push-log";
import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";

type Body = {
  body?: unknown;
  text?: unknown;
  idempotencyKey?: unknown;
  idempotency_key?: unknown;
  business_id?: unknown;
  businessId?: unknown;
};

/**
 * Owner cabinet: create a venue marketing push campaign (migration 83).
 * Owner id from auth only — client business_id ignored.
 */
export async function POST(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  let body: Body = {};
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
      body = (await request.json()) as Body;
    }
  } catch {
    return Response.json(
      { ok: false, status: "invalid", message: "Некорректный запрос" },
      { status: 400 },
    );
  }

  // Explicitly ignore any client-supplied business identifiers.
  void body.business_id;
  void body.businessId;

  const textRaw =
    typeof body.body === "string"
      ? body.body
      : typeof body.text === "string"
        ? body.text
        : "";
  const idempotencyKey =
    typeof body.idempotencyKey === "string"
      ? body.idempotencyKey
      : typeof body.idempotency_key === "string"
        ? body.idempotency_key
        : "";
  body = {};

  logGuestPush("venue.owner.create_request", {
    bodyLen: textRaw.trim().length,
    hasIdempotency: Boolean(idempotencyKey.trim()),
  });

  const result = await createOwnerVenuePushCampaign({
    ownerUserId: access.user.id,
    body: textRaw,
    idempotencyKey,
  });

  if (!result.ok) {
    logGuestPush("venue.owner.create_reject", {
      status: result.status,
      httpStatus: result.httpStatus,
    });
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: result.httpStatus },
    );
  }

  const created = result.data;

  let workerStarted = false;
  let workerKickReason: string | null = null;
  let workerKickMessage: string | null = null;

  // Start outbox after create. Failure must not undo the campaign.
  if (!created.alreadyExists || created.status === "queued" || created.status === "sending") {
    try {
      const kick = startVenueMarketingPushAfterCreate();
      workerStarted = kick.started;
      workerKickReason = kick.reason ?? null;
      workerKickMessage = kick.message ?? null;
      if (!kick.started) {
        logGuestPush("venue.owner.kick_not_started", {
          reason: kick.reason ?? "",
          message: (kick.message ?? "").slice(0, 120),
        });
      }
    } catch (error) {
      logGuestPush("venue.owner.kick_throw", {}, error);
      workerKickReason = "error";
      workerKickMessage = "Не удалось запустить автоотправку.";
    }
  }

  return Response.json({
    ok: true,
    alreadyExists: created.alreadyExists,
    campaignId: created.campaignId,
    businessId: created.businessId,
    status: created.status,
    recipientsTotal: created.recipientsTotal,
    pushRecipients: created.pushRecipients,
    telegramRecipients: created.telegramRecipients,
    createdAt: created.createdAt,
    usedAfter: created.usedAfter ?? null,
    remainingAfter: created.remainingAfter ?? null,
    workerStarted,
    workerKickReason,
    workerKickMessage,
  });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
