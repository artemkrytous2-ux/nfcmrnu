import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";
import { listOwnerCashierInvites, listOwnerCashiers } from "@/lib/cashier-owner-server";

/**
 * Owner-only: list Auth cashiers + invites for the session venue.
 * business_id from loadOwnBusiness — never from the client.
 * Never returns synthetic email, token_hash, raw tokens, or auth_user_id.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }

  const cashiersResult = await listOwnerCashiers(access.supabase, business.id);
  if (!cashiersResult.ok) {
    const httpStatus = cashiersResult.status === "migration_required" ? 503 : 500;
    return Response.json(
      { ok: false, status: cashiersResult.status, message: cashiersResult.message },
      { status: httpStatus },
    );
  }

  const invitesResult = await listOwnerCashierInvites(access.supabase, business.id);
  if (!invitesResult.ok) {
    const httpStatus = invitesResult.status === "migration_required" ? 503 : 500;
    return Response.json(
      { ok: false, status: invitesResult.status, message: invitesResult.message },
      { status: httpStatus },
    );
  }

  return Response.json({
    ok: true,
    cashiers: cashiersResult.cashiers,
    invites: invitesResult.invites,
  });
}
