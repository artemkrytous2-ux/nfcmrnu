import { getOwnerVenuePushQuota } from "@/lib/owner-venue-push";
import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";

/**
 * Owner cabinet: marketing push quota + active subscribers (migration 83).
 * business_id only via RPC from auth user id.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const result = await getOwnerVenuePushQuota(access.user.id);
  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: result.httpStatus },
    );
  }

  const q = result.data;
  return Response.json({
    ok: true,
    businessId: q.businessId,
    activeRecipients: q.activeRecipients,
    pushRecipients: q.pushRecipients,
    telegramRecipients: q.telegramRecipients,
    used: q.used,
    remaining: q.remaining,
    limit: q.limit,
    windowDays: q.windowDays,
    nextAvailableAt: q.nextAvailableAt,
  });
}

export async function POST() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
