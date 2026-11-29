import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  TELEGRAM_LINK_MAX_OPEN,
  TELEGRAM_LINK_MAX_PER_HOUR,
  createTelegramLinkTokenMaterial,
  normalizeTelegramLinkLabel,
  telegramLinkDeepLink,
} from "@/lib/telegram-bot-link";
import type { SupabaseClient } from "@supabase/supabase-js";

type Body = {
  label?: unknown;
};

/**
 * Owner-only: create a one-time Telegram deep link for linking a chat to the venue.
 * business_id is resolved from the session owner — never from the request body.
 * Raw token / hash must not appear in server logs.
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

  const labelResult = normalizeTelegramLinkLabel(body.label);
  if (!labelResult.ok) {
    return Response.json(
      { ok: false, status: "invalid", message: "Подпись слишком длинная (макс. 80 символов)" },
      { status: 400 },
    );
  }

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }
  if (business.is_blocked || business.is_archived) {
    return Response.json(
      { ok: false, status: "forbidden", message: "Заведение недоступно для привязки" },
      { status: 403 },
    );
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер привязки временно недоступен" },
      { status: 503 },
    );
  }

  const limited = await linkLimitsExceeded(admin, business.id, "pre");
  if (limited) {
    return rateLimitedResponse();
  }

  const material = createTelegramLinkTokenMaterial();
  const { data: inserted, error: insertError } = await admin
    .from("business_bot_link_tokens")
    .insert({
      business_id: business.id,
      channel: "telegram",
      token_hash: material.tokenHash,
      label: labelResult.label,
      created_by: access.user.id,
      expires_at: material.expiresAt.toISOString(),
    })
    .select("id")
    .maybeSingle();

  if (insertError || !inserted || typeof inserted.id !== "string") {
    return Response.json(
      { ok: false, status: "error", message: "Не удалось создать ссылку" },
      { status: 500 },
    );
  }

  // Soft post-check: parallel requests can pass the pre-check together.
  // If we overshoot (> max), delete only this row and reject (no new SQL).
  const overAfter = await linkLimitsExceeded(admin, business.id, "post");
  if (overAfter) {
    await admin.from("business_bot_link_tokens").delete().eq("id", inserted.id);
    return rateLimitedResponse();
  }

  const deepLink = telegramLinkDeepLink(material.raw);
  const expiresInSeconds = Math.max(
    1,
    Math.floor((material.expiresAt.getTime() - Date.now()) / 1000),
  );

  return Response.json({
    ok: true,
    deepLink,
    expiresAt: material.expiresAt.toISOString(),
    expiresInSeconds,
    label: labelResult.label,
  });
}

function rateLimitedResponse() {
  return Response.json(
    {
      ok: false,
      status: "rate_limited",
      message: "Слишком много ссылок. Подождите или используйте уже созданную.",
    },
    { status: 429 },
  );
}

/**
 * pre:  reject when already at cap (>= max) before insert.
 * post: reject when overshot (> max) after concurrent inserts.
 */
async function linkLimitsExceeded(
  admin: SupabaseClient,
  businessId: string,
  phase: "pre" | "post",
) {
  const nowIso = new Date().toISOString();
  const hourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const openExceeded = (n: number) =>
    phase === "pre" ? n >= TELEGRAM_LINK_MAX_OPEN : n > TELEGRAM_LINK_MAX_OPEN;
  const hourExceeded = (n: number) =>
    phase === "pre" ? n >= TELEGRAM_LINK_MAX_PER_HOUR : n > TELEGRAM_LINK_MAX_PER_HOUR;

  const open = await admin
    .from("business_bot_link_tokens")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .is("consumed_at", null)
    .gt("expires_at", nowIso);

  if (open.error) return true;
  if (openExceeded(open.count ?? 0)) return true;

  const hourly = await admin
    .from("business_bot_link_tokens")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .gt("created_at", hourAgoIso);

  if (hourly.error) return true;
  if (hourExceeded(hourly.count ?? 0)) return true;

  return false;
}
