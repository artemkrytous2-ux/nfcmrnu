import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { enableOwnerCashier } from "@/lib/cashier-owner-server";

type RouteContext = {
  params: Promise<{ cashierId: string }>;
};

/**
 * Owner-only: re-enable the same cashier account via owner_enable_cashier.
 * Does not create a new Auth user or change business_id.
 */
export async function POST(request: Request, context: RouteContext) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const { cashierId } = await context.params;

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен" },
      { status: 503 },
    );
  }

  const result = await enableOwnerCashier({
    userScoped: access.supabase,
    admin,
    businessId: business.id,
    cashierId,
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: result.httpStatus },
    );
  }

  return Response.json({
    ok: true,
    cashierId: result.cashierId,
    active: true,
    sessionsRestored: result.sessionsRestored,
  });
}
