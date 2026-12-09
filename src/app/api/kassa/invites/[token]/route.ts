import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { peekCashierInvite } from "@/lib/cashier-activate-server";

type RouteContext = {
  params: Promise<{ token: string }>;
};

/**
 * Public peek for cashier invite. Raw token in path — never logged.
 * Does not return token_hash, synthetic email, or auth ids.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { token } = await context.params;
  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен" },
      { status: 503 },
    );
  }

  const result = await peekCashierInvite(admin, token);
  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: result.httpStatus },
    );
  }

  return Response.json({
    ok: true,
    status: result.status,
    login: result.login,
    displayName: result.displayName,
    venueName: result.venueName,
    expiresAt: result.expiresAt,
    expiresInSeconds: result.expiresInSeconds,
  });
}
