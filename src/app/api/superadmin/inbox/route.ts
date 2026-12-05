import {
  inboxItemKey,
  isActivationInboxStatus,
  type SuperadminInboxItem,
} from "@/lib/superadmin-inbox";
import { requireSuperadmin, superadminDenied } from "@/lib/superadmin-server";

/**
 * Active attention feed for /superadmin.
 * Only open items; processed/activated rows are omitted (not deleted).
 */
export async function GET(request: Request) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);

  const [leadsResult, activationsResult] = await Promise.all([
    access.supabase
      .from("homepage_connection_leads")
      .select("id, contact_phone, offer_title, amount_rub, source_label, status, created_at")
      .eq("status", "new")
      .order("created_at", { ascending: false })
      .limit(100),
    access.supabase
      .from("activation_requests")
      .select(
        "id, plan_amount_rub, plan_duration_months, desired_slug, contact_phone, status, demo_payload, created_at",
      )
      .in("status", ["pending", "processing", "failed"])
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  const items: SuperadminInboxItem[] = [];
  const errors: string[] = [];

  if (leadsResult.error) {
    errors.push(tableHint(leadsResult.error.message, "homepage_connection_leads"));
  } else if (Array.isArray(leadsResult.data)) {
    for (const row of leadsResult.data) {
      const id = typeof row.id === "string" ? row.id : "";
      if (!id) continue;
      const amount = typeof row.amount_rub === "number" ? row.amount_rub : 0;
      const title =
        typeof row.offer_title === "string" && row.offer_title.trim()
          ? row.offer_title.trim()
          : "Заявка с главной";
      const phone = typeof row.contact_phone === "string" ? row.contact_phone : "";
      items.push({
        key: inboxItemKey("connection_lead", id),
        kind: "connection_lead",
        targetId: id,
        title: `Подключение: ${title}`,
        subtitle: `${amount.toLocaleString("ru-RU")} ₽ · ${phone}`,
        createdAt: typeof row.created_at === "string" ? row.created_at : "",
      });
    }
  }

  if (activationsResult.error) {
    errors.push(tableHint(activationsResult.error.message, "activation_requests"));
  } else if (Array.isArray(activationsResult.data)) {
    for (const row of activationsResult.data) {
      const id = typeof row.id === "string" ? row.id : "";
      const status = typeof row.status === "string" ? row.status : "";
      if (!id || !isActivationInboxStatus(status)) continue;
      const venue = venueNameFromPayload(row.demo_payload);
      const amount = typeof row.plan_amount_rub === "number" ? row.plan_amount_rub : 0;
      const months = typeof row.plan_duration_months === "number" ? row.plan_duration_months : 0;
      const slug = typeof row.desired_slug === "string" ? row.desired_slug : "";
      const phone = typeof row.contact_phone === "string" ? row.contact_phone : "";
      items.push({
        key: inboxItemKey("activation_request", id),
        kind: "activation_request",
        targetId: id,
        title: `Активация: ${venue || slug || "без названия"}`,
        subtitle: `${amount.toLocaleString("ru-RU")} ₽ · ${months} мес. · ${phone}`,
        createdAt: typeof row.created_at === "string" ? row.created_at : "",
      });
    }
  }

  items.sort((a, b) => Date.parse(b.createdAt || "") - Date.parse(a.createdAt || ""));

  return Response.json({
    ok: true,
    count: items.length,
    items,
    ...(errors.length > 0 ? { warnings: errors } : {}),
  });
}

function venueNameFromPayload(payload: unknown) {
  if (!payload || typeof payload !== "object") return "";
  if (!("menu" in payload)) return "";
  const menu = (payload as { menu?: unknown }).menu;
  if (!menu || typeof menu !== "object" || !("venue" in menu)) return "";
  const venue = (menu as { venue?: unknown }).venue;
  if (!venue || typeof venue !== "object" || !("name" in venue)) return "";
  const name = (venue as { name?: unknown }).name;
  return typeof name === "string" ? name.trim() : "";
}

function tableHint(message: string, table: string) {
  const text = message.toLowerCase();
  if (text.includes(table) || text.includes("does not exist") || text.includes("schema cache")) {
    return `Таблица ${table} ещё не подключена`;
  }
  return `Не удалось загрузить ${table}`;
}
