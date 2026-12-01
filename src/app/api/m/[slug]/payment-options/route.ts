import {
  DEFAULT_GUEST_PAYMENT_OPTIONS,
  loadGuestPaymentOptionsForBusiness,
} from "@/lib/guest-payment-options";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

/**
 * Публичные флаги способов оплаты гостевого заказа (без online / инструкций / business_id).
 */
export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug: rawSlug } = await context.params;
  const slug = rawSlug.trim().toLowerCase();

  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return Response.json({ ok: false, message: "Заведение не найдено" }, { status: 404 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      {
        ok: true,
        onPickupEnabled: DEFAULT_GUEST_PAYMENT_OPTIONS.onPickupEnabled,
        manualTransferEnabled: DEFAULT_GUEST_PAYMENT_OPTIONS.manualTransferEnabled,
      },
      { status: 200, headers: { "Cache-Control": "public, max-age=30" } },
    );
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("id, is_published, is_blocked")
    .eq("slug", slug)
    .maybeSingle();

  if (businessError || !business?.id || business.is_published !== true || business.is_blocked === true) {
    return Response.json({ ok: false, message: "Заведение не найдено" }, { status: 404 });
  }

  const options = await loadGuestPaymentOptionsForBusiness(admin, business.id);

  return Response.json(
    {
      ok: true,
      onPickupEnabled: options.onPickupEnabled,
      manualTransferEnabled: options.manualTransferEnabled,
    },
    { status: 200, headers: { "Cache-Control": "public, max-age=30" } },
  );
}
