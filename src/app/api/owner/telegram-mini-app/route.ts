import { loadOwnBusiness } from "@/lib/owner-business";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import {
  connectOwnerVenueTelegramBot,
  disconnectOwnerVenueTelegramBot,
  readOwnerVenueTelegramBot,
} from "@/lib/venue-telegram-bot";
import { syncVenueTelegramBotProfile } from "@/lib/venue-telegram-bot-profile";

type Body = {
  action?: unknown;
  token?: unknown;
};

/**
 * Owner-only guest bot for this venue.
 * business_id comes from the session, never from the client.
 * The saved token is never returned.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);
  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business || business.is_blocked || business.is_archived) {
    return Response.json({ ok: false, message: "Заведение не найдено" }, { status: 404 });
  }
  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, message: "Подключение пока недоступно. Повторите попытку позже.", retry: true },
      { status: 503 },
    );
  }
  const result = await readOwnerVenueTelegramBot(admin, business.id);
  if (!result.ok) {
    return Response.json(
      { ok: false, message: result.message, retry: "retry" in result && result.retry === true },
      { status: result.status },
    );
  }
  return Response.json({ ok: true, ...result.bot });
}

export async function POST(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);
  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business || business.is_blocked || business.is_archived || !business.slug) {
    return Response.json({ ok: false, message: "Заведение не найдено" }, { status: 404 });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return Response.json({ ok: false, message: "Не удалось выполнить действие. Повторите попытку." }, { status: 400 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, message: "Подключение пока недоступно. Повторите попытку позже.", retry: true },
      { status: 503 },
    );
  }

  if (body.action === "sync-profile") {
    await syncVenueTelegramBotProfile({ admin, businessId: business.id });
    return Response.json({ ok: true });
  }

  if (body.action === "disconnect") {
    const result = await disconnectOwnerVenueTelegramBot(admin, business.id);
    if (!result.ok) {
      return Response.json(
        { ok: false, message: result.message, retry: "retry" in result && result.retry === true },
        { status: result.status },
      );
    }
    return Response.json({ ok: true, ...result.bot });
  }

  if (body.action !== "connect" || typeof body.token !== "string") {
    return Response.json({ ok: false, message: "Не удалось выполнить действие. Повторите попытку." }, { status: 400 });
  }

  const result = await connectOwnerVenueTelegramBot({
    admin,
    businessId: business.id,
    slug: business.slug,
    token: body.token,
  });
  if (!result.ok) {
    return Response.json(
      { ok: false, message: result.message, retry: "retry" in result && result.retry === true },
      { status: result.status },
    );
  }
  return Response.json({ ok: true, ...result.bot });
}
