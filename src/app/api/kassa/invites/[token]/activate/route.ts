import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { activateCashierInvite } from "@/lib/cashier-activate-server";

type RouteContext = {
  params: Promise<{ token: string }>;
};

type Body = {
  password?: unknown;
  passwordConfirm?: unknown;
};

/**
 * Public activate: set password once, consume invite, return Supabase session tokens.
 * Password only in JSON body over HTTPS — never in URL/logs.
 * Service role stays server-side.
 */
export async function POST(request: Request, context: RouteContext) {
  const { token } = await context.params;

  let body: Body = {};
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      body = (await request.json()) as Body;
    } catch {
      return Response.json({ ok: false, status: "invalid", message: "Некорректный запрос" }, { status: 400 });
    }
  }

  if (typeof body.password !== "string" || typeof body.passwordConfirm !== "string") {
    return Response.json(
      { ok: false, status: "invalid", message: "Введите пароль и подтверждение" },
      { status: 400 },
    );
  }
  if (body.password !== body.passwordConfirm) {
    return Response.json(
      { ok: false, status: "invalid", message: "Пароли не совпадают" },
      { status: 400 },
    );
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен" },
      { status: 503 },
    );
  }

  const result = await activateCashierInvite({
    admin,
    rawToken: token,
    password: body.password,
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: result.httpStatus },
    );
  }

  return Response.json({
    ok: true,
    alreadyActivated: result.alreadyActivated,
    login: result.login,
    displayName: result.displayName,
    venueName: result.venueName,
    session: result.session,
    sessionIssued: result.session != null,
  });
}
