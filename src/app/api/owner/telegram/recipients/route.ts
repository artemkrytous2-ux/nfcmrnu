import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { loadOwnBusiness } from "@/lib/owner-business";

type RecipientRow = {
  id: string;
  label: string;
  linked_at: string;
  active: boolean;
};

/**
 * Owner-only: list active Telegram notification recipients for the session venue.
 * business_id is resolved from the owner session — never from the client.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const business = await loadOwnBusiness(access.supabase, access.user.id);
  if (!business) {
    return Response.json({ ok: false, status: "missing", message: "Заведение не найдено" }, { status: 404 });
  }

  const { data, error } = await access.supabase
    .from("business_notification_recipients")
    .select("id, label, linked_at, active")
    .eq("business_id", business.id)
    .eq("channel", "telegram")
    .eq("active", true)
    .order("linked_at", { ascending: false })
    .limit(50);

  if (error || !Array.isArray(data)) {
    return Response.json(
      { ok: false, status: "error", message: "Не удалось загрузить получателей" },
      { status: 500 },
    );
  }

  const recipients = (data as RecipientRow[])
    .filter((row) => typeof row.id === "string" && typeof row.linked_at === "string")
    .map((row) => ({
      id: row.id,
      label: typeof row.label === "string" ? row.label : "",
      linkedAt: row.linked_at,
    }));

  return Response.json({ ok: true, recipients });
}

/**
 * Owner-only: soft-disable one Telegram recipient of the session venue.
 * Recipient id is checked against the owner's business_id on the server.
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

  const { data, error } = await access.supabase
    .from("business_notification_recipients")
    .update({ active: false })
    .eq("id", recipientId)
    .eq("business_id", business.id)
    .eq("channel", "telegram")
    .eq("active", true)
    .select("id")
    .maybeSingle();

  if (error) {
    return Response.json(
      { ok: false, status: "error", message: "Не удалось отключить получателя" },
      { status: 500 },
    );
  }

  if (!data || typeof data.id !== "string") {
    return Response.json(
      { ok: false, status: "missing", message: "Получатель не найден" },
      { status: 404 },
    );
  }

  return Response.json({ ok: true, recipientId: data.id });
}

function uuidOk(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
