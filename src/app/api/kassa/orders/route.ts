import {
  listKassaOrders,
  parseKassaOrdersFilter,
  parseKassaOrdersLimit,
  requireKassaCashierRequest,
} from "@/lib/kassa-orders-server";

/**
 * GET /api/kassa/orders
 * Query: filter=new|accepted|done|archive|active (default new), limit=1..80
 * business_id only from assert_active_cashier_account — client business_id ignored.
 */
export async function GET(request: Request) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

  const url = new URL(request.url);
  // Explicitly ignore any client-supplied business_id / slug.
  void url.searchParams.get("business_id");
  void url.searchParams.get("businessId");
  void url.searchParams.get("slug");

  const filter = parseKassaOrdersFilter(url.searchParams.get("filter"));
  const limit = parseKassaOrdersLimit(url.searchParams.get("limit"));

  const result = await listKassaOrders({
    businessId: access.context.businessId,
    filter,
    limit,
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: "error", message: result.message },
      { status: result.status },
    );
  }

  return Response.json({
    ok: true,
    filter,
    limit,
    orders: result.orders,
  });
}
