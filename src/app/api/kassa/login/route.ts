import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { loginCashierWithSlug } from "@/lib/cashier-login-server";

type Body = {
  slug?: unknown;
  login?: unknown;
  password?: unknown;
};

/**
 * Public kassa login: slug + login + password.
 * business_id resolved server-side; generic errors hide account existence.
 */
export async function POST(request: Request) {
  let body: Body = {};
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      body = (await request.json()) as Body;
    } catch {
      return Response.json({ ok: false, status: "invalid", message: "Некорректный запрос" }, { status: 400 });
    }
  }

  if (typeof body.password !== "string") {
    return Response.json(
      { ok: false, status: "invalid", message: "Неверный логин или пароль" },
      { status: 401 },
    );
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен" },
      { status: 503 },
    );
  }

  const result = await loginCashierWithSlug({
    admin,
    slugRaw: body.slug,
    loginRaw: body.login,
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
    session: result.session,
    login: result.context.login,
    displayName: result.context.displayName,
    venueName: result.context.venueName,
  });
}
