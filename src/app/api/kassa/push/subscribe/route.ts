import { requireKassaCashierRequest } from "@/lib/kassa-orders-server";
import {
  deleteKassaPushSubscription,
  saveKassaPushSubscription,
} from "@/lib/kassa-push-server";

/**
 * POST /api/kassa/push/subscribe
 * Body: { endpoint, keys: { p256dh, auth } }
 * cashier_id / business_id only from assert — client values ignored.
 */
export async function POST(request: Request) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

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
  void record?.cashier_id;
  void record?.cashierId;

  const endpoint = typeof record?.endpoint === "string" ? record.endpoint : "";
  const keys =
    record?.keys && typeof record.keys === "object"
      ? (record.keys as Record<string, unknown>)
      : null;
  const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh : "";
  const auth = typeof keys?.auth === "string" ? keys.auth : "";

  const result = await saveKassaPushSubscription({
    cashierId: access.context.cashierId,
    businessId: access.context.businessId,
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

/**
 * DELETE /api/kassa/push/subscribe
 * Body: { endpoint } — removes only this cashier's matching row.
 */
export async function DELETE(request: Request) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    // also allow ?endpoint=
  }

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  void record?.business_id;
  void record?.cashier_id;

  const url = new URL(request.url);
  const endpoint =
    (typeof record?.endpoint === "string" ? record.endpoint : "") ||
    url.searchParams.get("endpoint") ||
    "";

  const result = await deleteKassaPushSubscription({
    cashierId: access.context.cashierId,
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
