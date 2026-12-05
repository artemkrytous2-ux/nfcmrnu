import { requireSuperadmin, superadminDenied } from "@/lib/superadmin-server";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);

  const { id } = await context.params;
  const leadId = typeof id === "string" ? id.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(leadId)) {
    return Response.json({ ok: false, status: "invalid", message: "Некорректная заявка" }, { status: 400 });
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await access.supabase
    .from("homepage_connection_leads")
    .update({
      status: "processed",
      processed_at: nowIso,
    })
    .eq("id", leadId)
    .eq("status", "new")
    .select("id, status, processed_at")
    .maybeSingle();

  if (error) {
    return Response.json(
      { ok: false, status: "unavailable", message: "Не удалось обновить заявку" },
      { status: 503 },
    );
  }

  if (!data) {
    const { data: existing } = await access.supabase
      .from("homepage_connection_leads")
      .select("id, status, processed_at")
      .eq("id", leadId)
      .maybeSingle();

    if (!existing) {
      return Response.json({ ok: false, status: "not_found", message: "Заявка не найдена" }, { status: 404 });
    }

    return Response.json({
      ok: true,
      id: existing.id,
      status: existing.status,
      processedAt: existing.processed_at,
      alreadyProcessed: true,
    });
  }

  return Response.json({
    ok: true,
    id: data.id,
    status: data.status,
    processedAt: data.processed_at,
    alreadyProcessed: false,
  });
}
