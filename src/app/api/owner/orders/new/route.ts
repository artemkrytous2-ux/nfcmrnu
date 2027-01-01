import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import {
  listOwnerNewOrders,
  resolveOwnerBusinessId,
} from "@/lib/owner-new-orders-server";

/**
 * GET /api/owner/orders/new
 * Owner JWT only — no cashier account required.
 * Returns status=new summaries for the owner's business (for in-cabinet alerts).
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const businessId = await resolveOwnerBusinessId(access.supabase, access.user.id);
  if (!businessId) {
    return Response.json(
      { ok: false, status: "missing", message: "Заведение не найдено" },
      { status: 404 },
    );
  }

  const url = new URL(request.url);
  void url.searchParams.get("business_id");
  void url.searchParams.get("businessId");

  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit ? Number(rawLimit) : undefined;

  const result = await listOwnerNewOrders({ businessId, limit });
  if (!result.ok) {
    return Response.json(
      { ok: false, status: "error", message: result.message },
      { status: result.status },
    );
  }

  return Response.json({
    ok: true,
    businessId,
    count: result.orders.length,
    orders: result.orders,
  });
}
