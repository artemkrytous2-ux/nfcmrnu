import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { assertActiveCashierAccount } from "@/lib/cashier-auth";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

/**
 * Authenticated kassa session probe.
 * Always re-checks assert_active_cashier_account — JWT alone is not enough.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const asserted = await assertActiveCashierAccount(access.supabase);
  if (!asserted.ok) {
    const disabled = /отключ/i.test(asserted.message);
    return Response.json(
      {
        ok: false,
        status: disabled ? "disabled" : "forbidden",
        message: disabled
          ? "Аккаунт кассира отключён. Обратитесь к владельцу заведения."
          : asserted.message || "Сессия кассы недействительна",
      },
      { status: disabled ? 403 : 401 },
    );
  }

  let venueName = "Заведение";
  const admin = createServiceRoleClient();
  if (admin) {
    const { data } = await admin
      .from("businesses")
      .select("name")
      .eq("id", asserted.context.businessId)
      .maybeSingle();
    if (data && typeof data.name === "string" && data.name.trim()) {
      venueName = data.name.trim();
    }
  }

  return Response.json({
    ok: true,
    login: asserted.context.login,
    displayName: asserted.context.displayName,
    venueName,
    // businessId intentionally omitted from client contract for Stage D UI;
    // server APIs must re-assert and never trust client business_id.
  });
}
