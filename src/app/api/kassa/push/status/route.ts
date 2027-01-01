import { requireKassaCashierRequest } from "@/lib/kassa-orders-server";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

/**
 * GET /api/kassa/push/status?endpoint=
 * Confirms the cashier's endpoint exists server-side (no "enabled" lie on client).
 */
export async function GET(request: Request) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

  const url = new URL(request.url);
  const endpoint = (url.searchParams.get("endpoint") || "").trim();
  if (endpoint.length < 10 || endpoint.length > 2048 || !endpoint.startsWith("https://")) {
    return Response.json(
      { ok: false, status: "invalid", message: "Некорректная подписка" },
      { status: 400 },
    );
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json({ ok: false, status: "config" }, { status: 503 });
  }

  const { data, error } = await admin
    .from("cashier_push_subscriptions")
    .select("id")
    .eq("endpoint", endpoint)
    .eq("cashier_id", access.context.cashierId)
    .eq("business_id", access.context.businessId)
    .maybeSingle();

  if (error) {
    return Response.json(
      { ok: false, status: "error", message: "Не удалось проверить подписку" },
      { status: 503 },
    );
  }

  return Response.json({
    ok: true,
    active: Boolean(data && typeof data.id === "string"),
  });
}
