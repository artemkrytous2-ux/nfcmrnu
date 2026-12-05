import { guestClientIpSoftKey } from "@/lib/guest-order-client-ip";
import { getGuestOrderStatus } from "@/lib/guest-order-status";

type Body = {
  idempotencyKey?: unknown;
};

/**
 * Guest order status (capability: orderId path + idempotencyKey body).
 * Returns order status + paymentMethod/paymentStatus + public transfer (no secrets).
 * Never logs keys or order payloads.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string; orderId: string }> },
) {
  const { slug, orderId } = await context.params;

  let body: Body = {};
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
      body = (await request.json()) as Body;
    }
  } catch {
    return Response.json({ ok: false, message: "Некорректный запрос" }, { status: 400 });
  }

  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  body = {};

  const result = await getGuestOrderStatus({
    slug,
    orderId,
    idempotencyKey,
    rateKey: guestClientIpSoftKey(request),
  });

  if (!result.ok) {
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }

  return Response.json({
    ok: true,
    status: result.status,
    paymentMethod: result.paymentMethod,
    paymentStatus: result.paymentStatus,
    transfer: result.transfer,
    createdAt: result.createdAt,
    cancelAvailableUntil: result.cancelAvailableUntil,
  });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
