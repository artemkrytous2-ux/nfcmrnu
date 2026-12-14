import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { createOwnerCashierInvite } from "@/lib/cashier-owner-server";

type Body = {
  login?: unknown;
  displayName?: unknown;
};

/**
 * Owner-only: create a one-time KASSA cashier invite.
 * Raw invite URL returned once; never logged. Hash-only in DB.
 * business_id from loadOwnBusiness only.
 */
export async function POST(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  let body: Body = {};
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      body = (await request.json()) as Body;
    } catch {
      return Response.json({ ok: false, status: "invalid", message: "Некорректный запрос" }, { status: 400 });
    }
  }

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

  // Обычный lifecycle: expire + archive sync, затем стандартный archive/block gate.
  const { syncBusinessCoverageState } = await import("@/lib/business-coverage");
  const coverage = await syncBusinessCoverageState(admin, business.id);
  if (business.is_blocked || coverage.isArchived || business.is_archived) {
    return Response.json(
      { ok: false, status: "forbidden", message: "Заведение недоступно" },
      { status: 403 },
    );
  }

  const result = await createOwnerCashierInvite({
    admin,
    businessId: business.id,
    createdBy: access.user.id,
    loginRaw: body.login,
    displayNameRaw: body.displayName,
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: result.httpStatus },
    );
  }

  return Response.json({
    ok: true,
    inviteId: result.inviteId,
    login: result.login,
    displayName: result.displayName,
    venueSlug: business.slug,
    inviteUrl: result.inviteUrl,
    expiresAt: result.expiresAt,
    expiresInSeconds: result.expiresInSeconds,
  });
}
