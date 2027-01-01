import type { SupabaseClient } from "@supabase/supabase-js";
import { shortKassaOrderCode } from "@/lib/kassa-orders-server";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

export type OwnerNewOrderSummary = {
  id: string;
  code: string;
  createdAt: string;
  total: number;
  status: "new";
};

/**
 * New orders for the owner's venue. businessId must already be ownership-checked.
 * Uses service role (same pattern as kassa list) — never trust client business_id.
 */
export async function listOwnerNewOrders(input: {
  businessId: string;
  limit?: number;
}): Promise<
  | { ok: true; orders: OwnerNewOrderSummary[] }
  | { ok: false; status: number; message: string }
> {
  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
  }

  const limit = Math.max(1, Math.min(input.limit ?? 20, 40));
  const { data, error } = await admin
    .from("orders")
    .select("id, status, created_at, total")
    .eq("business_id", input.businessId)
    .eq("status", "new")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    return { ok: false, status: 503, message: "Не удалось загрузить заказы" };
  }

  const orders: OwnerNewOrderSummary[] = [];
  for (const row of Array.isArray(data) ? data : []) {
    if (typeof row.id !== "string") continue;
    if (typeof row.status !== "string" || row.status.trim().toLowerCase() !== "new") continue;
    orders.push({
      id: row.id,
      code: shortKassaOrderCode(row.id),
      createdAt: typeof row.created_at === "string" ? row.created_at : "",
      total: Number(row.total) || 0,
      status: "new",
    });
  }

  return { ok: true, orders };
}

export async function resolveOwnerBusinessId(
  supabase: SupabaseClient,
  ownerId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("businesses")
    .select("id")
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (error || !data?.id || typeof data.id !== "string") return null;
  return data.id;
}
