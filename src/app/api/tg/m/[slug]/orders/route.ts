import { placeTelegramMiniAppOrder } from "@/lib/venue-telegram-order";

type Body = {
  idempotencyKey?: unknown;
  pickup?: unknown;
  pickupTime?: unknown;
  customerName?: unknown;
  customerPhone?: unknown;
  comment?: unknown;
  paymentMethod?: unknown;
  items?: unknown;
  website?: unknown;
  formOpenedAt?: unknown;
  formOpenedSig?: unknown;
  telegramInitData?: unknown;
};

/**
 * Telegram Mini App checkout. Same order pipeline as /api/m/[slug]/orders.
 * Guest identity comes only from verified initData.
 */
export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return Response.json({ ok: false, message: "Некорректный запрос" }, { status: 400 });
  }

  const itemsRaw = Array.isArray(body.items) ? body.items : [];
  const items = itemsRaw.map((row) => {
    const item = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
    return {
      productId: typeof item.productId === "string" ? item.productId : "",
      quantity: typeof item.quantity === "number" ? item.quantity : Number(item.quantity),
    };
  });

  const result = await placeTelegramMiniAppOrder({
    slug,
    request,
    telegramInitData: typeof body.telegramInitData === "string" ? body.telegramInitData : "",
    idempotencyKey: typeof body.idempotencyKey === "string" ? body.idempotencyKey : "",
    pickup: typeof body.pickup === "string" ? body.pickup : "",
    pickupTime: typeof body.pickupTime === "string" ? body.pickupTime : "",
    customerName: typeof body.customerName === "string" ? body.customerName : "",
    customerPhone: typeof body.customerPhone === "string" ? body.customerPhone : "",
    comment: typeof body.comment === "string" ? body.comment : "",
    paymentMethod:
      typeof body.paymentMethod === "string"
        ? body.paymentMethod
        : body.paymentMethod === null
          ? null
          : "",
    items,
    website: typeof body.website === "string" ? body.website : "",
    formOpenedAt: typeof body.formOpenedAt === "number" ? body.formOpenedAt : null,
    formOpenedSig: typeof body.formOpenedSig === "string" ? body.formOpenedSig : "",
  });

  if (!result.ok) {
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }

  const { order } = result;
  return Response.json({
    ok: true,
    replay: order.replay,
    orderId: order.orderId,
    orderCode: order.orderCode,
    total: order.total,
    venueName: order.venueName,
    orderPhone: order.orderPhone,
    channel: order.channel,
    notificationChannels: order.notificationChannels,
    items: order.items,
    createdAt: order.createdAt,
    cancelAvailableUntil: order.cancelAvailableUntil,
  });
}
