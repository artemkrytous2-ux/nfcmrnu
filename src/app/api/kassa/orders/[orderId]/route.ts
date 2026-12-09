import {
  getKassaOrderDetail,
  requireKassaCashierRequest,
} from "@/lib/kassa-orders-server";

type RouteContext = {
  params: Promise<{ orderId: string }>;
};

/**
 * GET /api/kassa/orders/[orderId]
 * Foreign or missing order → uniform 404. Phone included only in detail.
 */
export async function GET(request: Request, context: RouteContext) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

  const { orderId } = await context.params;
  const result = await getKassaOrderDetail({
    businessId: access.context.businessId,
    orderId: orderId ?? "",
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.status === 404 ? "not_found" : "error", message: result.message },
      { status: result.status },
    );
  }

  return Response.json({ ok: true, order: result.order });
}
