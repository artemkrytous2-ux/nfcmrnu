import {
  DEFAULT_GUEST_PAYMENT_OPTIONS,
  loadGuestPaymentOptionsForBusiness,
  loadPublicTransferDetailsForBusiness,
} from "@/lib/guest-payment-options";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

/**
 * Публичные флаги способов оплаты и реквизиты перевода (без online / business_id / секретов).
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
        transfer: null,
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
  const transfer = options.manualTransferEnabled
    ? await loadPublicTransferDetailsForBusiness(admin, business.id)
    : null;

  return Response.json(
    {
      ok: true,
      onPickupEnabled: options.onPickupEnabled,
      manualTransferEnabled: options.manualTransferEnabled,
      transfer,
    },
    { status: 200, headers: { "Cache-Control": "public, max-age=30" } },
  );
}
