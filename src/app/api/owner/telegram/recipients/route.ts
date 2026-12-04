import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  normalizeTelegramLinkKind,
  type TelegramLinkKind,
} from "@/lib/telegram-bot-link";

type RecipientRow = {
  id: string;
  label: string;
  linked_at: string;
  active: boolean;
  recipient_role?: string | null;
};

/**
 * Owner-only: list active Telegram notification recipients for the session venue.
 * business_id is resolved from the owner session — never from the client.
 * Optional ?role=owner|cashier separates owner binding from cashiers (migration 69).
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const url = new URL(request.url);
  const roleParam = url.searchParams.get("role");
  let roleFilter: TelegramLinkKind | null = null;
  if (roleParam != null && roleParam !== "") {
    const parsed = normalizeTelegramLinkKind(roleParam);
    if (!parsed.ok) {
      return Response.json(
        { ok: false, status: "invalid", message: "Некорректная роль получателя" },
        { status: 400 },
      );
    }
    roleFilter = parsed.kind;
  }

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }

  const loaded = await loadRecipients(access.supabase, business.id, roleFilter);
  if (!loaded.ok) {
    return Response.json(
      { ok: false, status: "error", message: "Не удалось загрузить получателей" },
      { status: 500 },
    );
  }

  return Response.json({ ok: true, recipients: loaded.recipients });
}

/**
 * Owner-only: disconnect one Telegram recipient of the session venue.
 * Uses migration-68 RPC when available (deactivate + fail pending jobs for this recipient).
 * Recipient id is checked against the owner's business_id on the server.
 * Disconnecting a cashier does not affect the owner binding (or other cashiers).
 */
export async function DELETE(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const body = (await request.json().catch(() => null)) as { recipientId?: unknown } | null;
  const recipientId = typeof body?.recipientId === "string" ? body.recipientId.trim() : "";
  if (!uuidOk(recipientId)) {
    return Response.json({ ok: false, status: "invalid", message: "Некорректный получатель" }, { status: 400 });
  }

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }

  const admin = createServiceRoleClient();
  if (admin) {
    const { data, error } = await admin.rpc("disconnect_telegram_notification_recipient", {
      p_business_id: business.id,
      p_recipient_id: recipientId,
    });

    if (!error) {
      if (data !== true) {
        return Response.json(
          { ok: false, status: "missing", message: "Получатель не найден" },
          { status: 404 },
        );
      }
      return Response.json({ ok: true, recipientId });
    }
    // Migration 68 may be pending — fall through to soft deactivate.
  }

  const fallback = await softDisableRecipient(access.supabase, business.id, recipientId);
  if (!fallback.ok) {
    return Response.json(
      { ok: false, status: fallback.status, message: fallback.message },
      { status: fallback.httpStatus },
    );
  }
  return Response.json({ ok: true, recipientId: fallback.recipientId });
}

async function loadRecipients(
  supabase: SupabaseClient,
  businessId: string,
  roleFilter: TelegramLinkKind | null,
): Promise<
  | {
      ok: true;
      recipients: Array<{ id: string; label: string; linkedAt: string; role: TelegramLinkKind }>;
    }
  | { ok: false }
> {
  let query = supabase
    .from("business_notification_recipients")
    .select("id, label, linked_at, active, recipient_role")
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .eq("active", true)
    .order("linked_at", { ascending: false })
    .limit(50);

  if (roleFilter) {
    query = query.eq("recipient_role", roleFilter);
  }

  const { data, error } = await query;

  if (error) {
    if (/recipient_role/i.test(error.message)) {
      // Pre-migration 69: all bindings are treated as owner.
      if (roleFilter === "cashier") {
        return { ok: true, recipients: [] };
      }
      const legacy = await supabase
        .from("business_notification_recipients")
        .select("id, label, linked_at, active")
        .eq("business_id", businessId)
        .eq("channel", "telegram")
        .eq("active", true)
        .order("linked_at", { ascending: false })
        .limit(50);

      if (legacy.error || !Array.isArray(legacy.data)) return { ok: false };
      return {
        ok: true,
        recipients: mapRecipientRows(legacy.data as RecipientRow[], "owner"),
      };
    }
    return { ok: false };
  }

  if (!Array.isArray(data)) return { ok: false };
  return {
    ok: true,
    recipients: mapRecipientRows(data as RecipientRow[], null),
  };
}

function mapRecipientRows(
  data: RecipientRow[],
  forceRole: TelegramLinkKind | null,
) {
  return data
    .filter((row) => typeof row.id === "string" && typeof row.linked_at === "string")
    .map((row) => {
      const role: TelegramLinkKind =
        forceRole ??
        (row.recipient_role === "cashier" ? "cashier" : "owner");
      return {
        id: row.id,
        label: typeof row.label === "string" ? row.label : "",
        linkedAt: row.linked_at,
        role,
      };
    });
}

async function softDisableRecipient(
  supabase: SupabaseClient,
  businessId: string,
  recipientId: string,
): Promise<
  | { ok: true; recipientId: string }
  | { ok: false; status: string; message: string; httpStatus: number }
> {
  const { data, error } = await supabase
    .from("business_notification_recipients")
    .update({ active: false })
    .eq("id", recipientId)
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .eq("active", true)
    .select("id")
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      status: "error",
      message: "Не удалось отключить получателя",
      httpStatus: 500,
    };
  }
  if (!data || typeof data.id !== "string") {
    return {
      ok: false,
      status: "missing",
      message: "Получатель не найден",
      httpStatus: 404,
    };
  }
  return { ok: true, recipientId: data.id };
}

function uuidOk(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
