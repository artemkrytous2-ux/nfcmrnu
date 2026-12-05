import { guestClientIpSoftKey } from "@/lib/guest-order-client-ip";
import { guestCancelOrder } from "@/lib/guest-cancel-order";

type Body = {
  idempotencyKey?: unknown;
};

/**
 * Guest cancel order (capability: orderId path + idempotencyKey body).
 * Server enforces 30s window, status=new, unpaid. Never logs keys or order payloads.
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

  const result = await guestCancelOrder({
    slug,
    orderId,
    idempotencyKey,
    rateKey: guestClientIpSoftKey(request),
  });

  if (!result.ok) {
    return Response.json(
      {
        ok: false,
        message: result.message,
        ...(result.orderStatus ? { status: result.orderStatus } : {}),
        ...(result.createdAt ? { createdAt: result.createdAt } : {}),
        ...(result.cancelAvailableUntil
          ? { cancelAvailableUntil: result.cancelAvailableUntil }
          : {}),
      },
      { status: result.status },
    );
  }

  return Response.json({
    ok: true,
    replay: result.replay,
    status: result.status,
    createdAt: result.createdAt,
    cancelAvailableUntil: result.cancelAvailableUntil,
  });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
