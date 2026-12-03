import { mintGuestOrderFormOpenedAt } from "@/lib/guest-order-form-guard";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";

/**
 * Issues a server-stamped formOpenedAt (+ HMAC when a server secret is available).
 * Does not create orders; phone/venue/IP limits + honeypot still apply on POST /orders.
 */
export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug: rawSlug } = await context.params;
  const slug = rawSlug.trim().toLowerCase();
  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return Response.json({ ok: false, message: "Некорректный запрос" }, { status: 404 });
  }

  const ticket = mintGuestOrderFormOpenedAt(slug);
  return Response.json({
    ok: true,
    formOpenedAt: ticket.formOpenedAt,
    formOpenedSig: ticket.formOpenedSig,
  });
}
