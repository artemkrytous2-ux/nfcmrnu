import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { resolveOwnerBusinessId } from "@/lib/owner-new-orders-server";
import {
  deleteOwnerOrderPushSubscription,
  saveOwnerOrderPushSubscription,
} from "@/lib/owner-push-server";

/** POST /api/owner/push/subscribe — owner JWT, no cashier account required. */
export async function POST(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const businessId = await resolveOwnerBusinessId(access.supabase, access.user.id);
  if (!businessId) {
    return Response.json(
      { ok: false, status: "missing", message: "Заведение не найдено" },
      { status: 404 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, status: "bad_request", message: "Некорректный запрос" },
      { status: 400 },
    );
  }

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  void record?.business_id;
  void record?.businessId;
  void record?.owner_user_id;

  const endpoint = typeof record?.endpoint === "string" ? record.endpoint : "";
  const keys =
    record?.keys && typeof record.keys === "object"
      ? (record.keys as Record<string, unknown>)
      : null;
  const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh : "";
  const auth = typeof keys?.auth === "string" ? keys.auth : "";

  const result = await saveOwnerOrderPushSubscription({
    ownerUserId: access.user.id,
    businessId,
    subscription: { endpoint, keys: { p256dh, auth } },
    userAgent: request.headers.get("user-agent") ?? "",
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: "error", message: result.message },
      { status: result.status },
    );
  }

  return Response.json({ ok: true });
}

/** DELETE — remove this owner's endpoint only. */
export async function DELETE(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    // allow query
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const url = new URL(request.url);
  const endpoint =
    (typeof record?.endpoint === "string" ? record.endpoint : "") ||
    url.searchParams.get("endpoint") ||
    "";

  const result = await deleteOwnerOrderPushSubscription({
    ownerUserId: access.user.id,
    endpoint,
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: "error", message: result.message },
      { status: result.status },
    );
  }

  return Response.json({ ok: true });
}
