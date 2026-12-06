import { saveGuestOrderPushSubscription } from "@/lib/guest-order-push";
import { logGuestPush, shortId } from "@/lib/guest-push-log";

type Body = {
  idempotencyKey?: unknown;
  subscription?: {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
};

/**
 * Guest binds a Web Push subscription to their order (idempotency capability).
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
  const endpoint =
    body.subscription && typeof body.subscription.endpoint === "string"
      ? body.subscription.endpoint
      : "";
  const p256dh =
    body.subscription?.keys && typeof body.subscription.keys.p256dh === "string"
      ? body.subscription.keys.p256dh
      : "";
  const auth =
    body.subscription?.keys && typeof body.subscription.keys.auth === "string"
      ? body.subscription.keys.auth
      : "";
  body = {};

  logGuestPush("api.push_bind_request", {
    orderId: shortId(orderId),
    slugLen: slug.trim().length,
    hasCapability: Boolean(idempotencyKey.trim()),
    hasEndpoint: Boolean(endpoint),
  });

  const result = await saveGuestOrderPushSubscription({
    slug,
    orderId,
    idempotencyKey,
    subscription: {
      endpoint,
      keys: { p256dh, auth },
    },
  });

  if (!result.ok) {
    logGuestPush("api.push_bind_reject", {
      orderId: shortId(orderId),
      status: result.status,
    });
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }

  return Response.json({ ok: true });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
