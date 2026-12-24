import { saveGuestVenuePushSubscription } from "@/lib/guest-venue-push";
import { logGuestPush } from "@/lib/guest-push-log";

type Body = {
  business_id?: unknown;
  businessId?: unknown;
  subscription?: {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
};

/**
 * Guest marketing Web Push subscribe for a venue.
 * business_id is resolved from URL slug on the server — client values ignored.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;

  let body: Body = {};
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
      body = (await request.json()) as Body;
    }
  } catch {
    return Response.json({ ok: false, message: "Некорректный запрос" }, { status: 400 });
  }

  // Explicitly ignore any client-supplied business identifiers.
  void body.business_id;
  void body.businessId;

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

  logGuestPush("venue.api.subscribe_request", {
    slugLen: slug.trim().length,
    hasEndpoint: Boolean(endpoint.trim()),
  });

  const result = await saveGuestVenuePushSubscription({
    slug,
    subscription: {
      endpoint,
      keys: { p256dh, auth },
    },
  });

  if (!result.ok) {
    logGuestPush("venue.api.subscribe_reject", {
      slugLen: slug.trim().length,
      status: result.status,
    });
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }

  return Response.json({ ok: true });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
