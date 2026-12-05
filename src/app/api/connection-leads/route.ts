import { createHomepageConnectionLead } from "@/lib/create-homepage-connection-lead";
import { resolveGuestClientIp } from "@/lib/guest-order-client-ip";

/**
 * Public: create a homepage purchase / connection lead.
 * Body: { offerCode, contactPhone, idempotencyKey? }
 * Does not expose stored leads.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    offerCode?: unknown;
    contactPhone?: unknown;
    idempotencyKey?: unknown;
  } | null;

  const ip = resolveGuestClientIp(request);

  const result = await createHomepageConnectionLead({
    offerCode: body?.offerCode,
    contactPhone: body?.contactPhone,
    idempotencyKey: body?.idempotencyKey,
    clientIp: ip.available ? ip.ip : null,
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.code, message: result.message },
      { status: result.status },
    );
  }

  return Response.json({
    ok: true,
    leadId: result.leadId,
    duplicate: result.duplicate,
  });
}
