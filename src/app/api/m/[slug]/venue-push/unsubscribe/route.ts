import { unsubscribeGuestVenuePushSubscription } from "@/lib/guest-venue-push";
import { logGuestPush } from "@/lib/guest-push-log";

type Body = {
  business_id?: unknown;
  businessId?: unknown;
  endpoint?: unknown;
};

/**
 * Guest marketing Web Push soft-unsubscribe for a venue.
 * Sets unsubscribed_at via RPC 83 — no DELETE.
 * business_id resolved from URL slug only.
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

  void body.business_id;
  void body.businessId;

  const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
  body = {};

  logGuestPush("venue.api.unsubscribe_request", {
    slugLen: slug.trim().length,
    hasEndpoint: Boolean(endpoint.trim()),
  });

  const result = await unsubscribeGuestVenuePushSubscription({
    slug,
    endpoint,
  });

  if (!result.ok) {
    logGuestPush("venue.api.unsubscribe_reject", {
      slugLen: slug.trim().length,
      status: result.status,
    });
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }

  return Response.json({ ok: true, unsubscribed: true });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
