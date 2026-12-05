import { resolveGuestClientIp } from "@/lib/guest-order-client-ip";
import { placeGuestOrder } from "@/lib/place-guest-order";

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
};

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

  const ip = resolveGuestClientIp(request);

  const result = await placeGuestOrder({
    slug,
    idempotencyKey: typeof body.idempotencyKey === "string" ? body.idempotencyKey : "",
    pickup: typeof body.pickup === "string" ? body.pickup : "",
    pickupTime: typeof body.pickupTime === "string" ? body.pickupTime : "",
    customerName: typeof body.customerName === "string" ? body.customerName : "",
    customerPhone: typeof body.customerPhone === "string" ? body.customerPhone : "",
    comment: typeof body.comment === "string" ? body.comment : "",
    // Канал уведомлений задаёт владелец на сервере; клиентский channel игнорируется.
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
    clientIp: ip.available ? ip.ip : null,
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
