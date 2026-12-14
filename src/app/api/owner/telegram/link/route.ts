import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  TELEGRAM_LINK_MAX_OPEN,
  TELEGRAM_LINK_MAX_PER_HOUR,
  createTelegramLinkTokenMaterial,
  normalizeTelegramLinkKind,
  normalizeTelegramLinkLabel,
  telegramLinkDeepLink,
  type TelegramLinkKind,
} from "@/lib/telegram-bot-link";
import type { SupabaseClient } from "@supabase/supabase-js";

type Body = {
  label?: unknown;
  kind?: unknown;
};

type InviteRow = {
  id: string;
  label: string | null;
  link_kind: string;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
};

/**
 * Owner-only: list recent Telegram link invites for the session venue.
 * business_id from loadOwnBusiness — never from the query string as trusted input.
 * Never returns raw tokens or hashes.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const url = new URL(request.url);
  const kindResult = normalizeTelegramLinkKind(url.searchParams.get("kind") ?? "cashier");
  if (!kindResult.ok) {
    return Response.json(
      { ok: false, status: "invalid", message: "Некорректный тип приглашения" },
      { status: 400 },
    );
  }

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер привязки временно недоступен" },
      { status: 503 },
    );
  }

  const { data, error } = await admin
    .from("business_bot_link_tokens")
    .select("id, label, link_kind, created_at, expires_at, consumed_at")
    .eq("business_id", business.id)
    .eq("channel", "telegram")
    .eq("link_kind", kindResult.kind)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    // Migration 69 may be pending.
    if (/link_kind/i.test(error.message)) {
      return Response.json({ ok: true, invites: [], migrationRequired: true });
    }
    return Response.json(
      { ok: false, status: "error", message: "Не удалось загрузить приглашения" },
      { status: 500 },
    );
  }

  const nowMs = Date.now();
  const invites = (Array.isArray(data) ? (data as InviteRow[]) : [])
    .filter((row) => typeof row.id === "string" && typeof row.expires_at === "string")
    .map((row) => {
      const expiresAtMs = Date.parse(row.expires_at);
      const consumed = row.consumed_at != null;
      const expired = !consumed && Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
      const status = consumed ? "used" : expired ? "expired" : "pending";
      const expiresInSeconds =
        status === "pending" && Number.isFinite(expiresAtMs)
          ? Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000))
          : 0;
      return {
        id: row.id,
        label: typeof row.label === "string" ? row.label : "",
        kind: kindResult.kind,
        status,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        expiresInSeconds,
        consumedAt: typeof row.consumed_at === "string" ? row.consumed_at : null,
      };
    });

  return Response.json({ ok: true, invites });
}

/**
 * Owner-only: create a one-time Telegram deep link for linking a chat to the venue.
 * business_id is resolved from the session owner — never from the request body.
 * kind=owner (default) — personal owner binding; kind=cashier — cashier invite.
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

  const kindResult = normalizeTelegramLinkKind(body.kind);
  if (!kindResult.ok) {
    return Response.json(
      { ok: false, status: "invalid", message: "Некорректный тип приглашения" },
      { status: 400 },
    );
  }
  const linkKind = kindResult.kind;

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }
  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер привязки временно недоступен" },
      { status: 503 },
    );
  }

  const { syncBusinessCoverageState } = await import("@/lib/business-coverage");
  const coverage = await syncBusinessCoverageState(admin, business.id);
  if (business.is_blocked || coverage.isArchived || business.is_archived) {
    return Response.json(
      { ok: false, status: "forbidden", message: "Заведение недоступно для привязки" },
      { status: 403 },
    );
  }

  const limited = await linkLimitsExceeded(admin, business.id, linkKind, "pre");
  if (limited) {
    return rateLimitedResponse();
  }

  const material = createTelegramLinkTokenMaterial();
  const insertPayload: Record<string, unknown> = {
    business_id: business.id,
    channel: "telegram",
    token_hash: material.tokenHash,
    label: labelResult.label,
    created_by: access.user.id,
    expires_at: material.expiresAt.toISOString(),
    link_kind: linkKind,
  };

  const { data: inserted, error: insertError } = await admin
    .from("business_bot_link_tokens")
    .insert(insertPayload)
    .select("id")
    .maybeSingle();

  if (insertError || !inserted || typeof inserted.id !== "string") {
    if (insertError && /link_kind/i.test(insertError.message)) {
      if (linkKind === "cashier") {
        return Response.json(
          {
            ok: false,
            status: "migration_required",
            message: "Приглашения кассиров недоступны: нужна миграция 69",
          },
          { status: 503 },
        );
      }
      // Owner self-link: fall back without link_kind until migration 69 is applied.
      const fallback = await insertOwnerLinkWithoutKind(admin, {
        businessId: business.id,
        userId: access.user.id,
        tokenHash: material.tokenHash,
        label: labelResult.label,
        expiresAt: material.expiresAt.toISOString(),
      });
      if (!fallback.ok) {
        return Response.json(
          { ok: false, status: "error", message: "Не удалось создать ссылку" },
          { status: 500 },
        );
      }
      const overAfterFallback = await linkLimitsExceeded(admin, business.id, "owner", "post", false);
      if (overAfterFallback) {
        await admin.from("business_bot_link_tokens").delete().eq("id", fallback.id);
        return rateLimitedResponse();
      }
      return linkCreatedResponse(material, labelResult.label, "owner");
    }

    return Response.json(
      { ok: false, status: "error", message: "Не удалось создать ссылку" },
      { status: 500 },
    );
  }

  // Soft post-check: parallel requests can pass the pre-check together.
  // If we overshoot (> max), delete only this row and reject (no new SQL).
  const overAfter = await linkLimitsExceeded(admin, business.id, linkKind, "post");
  if (overAfter) {
    await admin.from("business_bot_link_tokens").delete().eq("id", inserted.id);
    return rateLimitedResponse();
  }

  return linkCreatedResponse(material, labelResult.label, linkKind);
}

function linkCreatedResponse(
  material: ReturnType<typeof createTelegramLinkTokenMaterial>,
  label: string,
  kind: TelegramLinkKind,
) {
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
    label,
    kind,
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

async function insertOwnerLinkWithoutKind(
  admin: SupabaseClient,
  args: {
    businessId: string;
    userId: string;
    tokenHash: string;
    label: string;
    expiresAt: string;
  },
): Promise<{ ok: true; id: string } | { ok: false }> {
  const { data, error } = await admin
    .from("business_bot_link_tokens")
    .insert({
      business_id: args.businessId,
      channel: "telegram",
      token_hash: args.tokenHash,
      label: args.label,
      created_by: args.userId,
      expires_at: args.expiresAt,
    })
    .select("id")
    .maybeSingle();

  if (error || !data || typeof data.id !== "string") return { ok: false };
  return { ok: true, id: data.id };
}

/**
 * pre:  reject when already at cap (>= max) before insert.
 * post: reject when overshot (> max) after concurrent inserts.
 * Limits are per link_kind so owner re-link and cashier invites do not starve each other.
 */
async function linkLimitsExceeded(
  admin: SupabaseClient,
  businessId: string,
  linkKind: TelegramLinkKind,
  phase: "pre" | "post",
  filterKind: boolean = true,
) {
  const nowIso = new Date().toISOString();
  const hourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const openExceeded = (n: number) =>
    phase === "pre" ? n >= TELEGRAM_LINK_MAX_OPEN : n > TELEGRAM_LINK_MAX_OPEN;
  const hourExceeded = (n: number) =>
    phase === "pre" ? n >= TELEGRAM_LINK_MAX_PER_HOUR : n > TELEGRAM_LINK_MAX_PER_HOUR;

  let openQuery = admin
    .from("business_bot_link_tokens")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .is("consumed_at", null)
    .gt("expires_at", nowIso);

  if (filterKind) openQuery = openQuery.eq("link_kind", linkKind);

  const open = await openQuery;
  if (open.error) {
    if (filterKind && /link_kind/i.test(open.error.message)) {
      return linkLimitsExceeded(admin, businessId, linkKind, phase, false);
    }
    return true;
  }
  if (openExceeded(open.count ?? 0)) return true;

  let hourlyQuery = admin
    .from("business_bot_link_tokens")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .gt("created_at", hourAgoIso);

  if (filterKind) hourlyQuery = hourlyQuery.eq("link_kind", linkKind);

  const hourly = await hourlyQuery;
  if (hourly.error) {
    if (filterKind && /link_kind/i.test(hourly.error.message)) {
      return linkLimitsExceeded(admin, businessId, linkKind, phase, false);
    }
    return true;
  }
  if (hourExceeded(hourly.count ?? 0)) return true;

  return false;
}
