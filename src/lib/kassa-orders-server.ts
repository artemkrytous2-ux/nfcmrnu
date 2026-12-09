import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertActiveCashierAccount,
  type CashierAccountContext,
} from "@/lib/cashier-auth";
import {
  normalizeGuestOrderStatus,
  type GuestOrderStatus,
} from "@/lib/guest-order-session";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  requireUserRequest,
  userRequestDenied,
  type UserRequestDenial,
} from "@/lib/user-request-server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const KASSA_ORDER_ACTIVE_STATUSES = ["new", "accepted", "done"] as const;
export const KASSA_ORDER_ARCHIVE_STATUSES = ["issued", "cancelled"] as const;

export const KASSA_ORDERS_DEFAULT_LIMIT = 40;
export const KASSA_ORDERS_MAX_LIMIT = 80;

export type KassaOrderAction = "accept" | "mark_ready" | "mark_issued";

/** UI feed tabs: Новые / В работе / Готовы / Архив (+ active = все активные). */
export type KassaOrdersFilter = "new" | "accepted" | "done" | "archive" | "active";

export type KassaOrderListItem = {
  id: string;
  code: string;
  status: GuestOrderStatus;
  createdAt: string;
  total: number;
  customerName: string;
  /** For tel: Call button only — UI must not render digits in the feed. */
  customerPhone: string;
  comment: string;
  pickup: string;
  pickupTime: string | null;
  itemCount: number;
  items: KassaOrderItem[];
  paymentMethod: string | null;
  paymentStatus: string | null;
  availableActions: KassaOrderAction[];
};

export type KassaOrderItem = {
  productName: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
};

export type KassaOrderDetail = {
  id: string;
  code: string;
  status: GuestOrderStatus;
  createdAt: string;
  total: number;
  customerName: string;
  customerPhone: string;
  comment: string;
  pickup: string;
  pickupTime: string | null;
  channel: string;
  items: KassaOrderItem[];
  paymentMethod: string | null;
  paymentStatus: string | null;
  availableActions: KassaOrderAction[];
};

type KassaAccessOk = {
  ok: true;
  supabase: SupabaseClient;
  token: string;
  context: CashierAccountContext;
};

type KassaAccessDenied = {
  ok: false;
  response: Response;
};

/**
 * Bearer JWT (any Auth user) + assert_active_cashier_account.
 * business_id only from assert — never from client body/query.
 */
export async function requireKassaCashierRequest(
  request: Request,
): Promise<KassaAccessOk | KassaAccessDenied> {
  const access = await requireUserRequest(request);
  if (!access.ok) {
    return { ok: false, response: userRequestDenied(access) };
  }

  const asserted = await assertActiveCashierAccount(access.supabase);
  if (!asserted.ok) {
    return { ok: false, response: cashierAssertDenied(asserted.message) };
  }

  return {
    ok: true,
    supabase: access.supabase,
    token: access.token,
    context: asserted.context,
  };
}

export function cashierAssertDenied(message: string): Response {
  const disabled = /отключ/i.test(message);
  return Response.json(
    {
      ok: false,
      status: disabled ? "disabled" : "forbidden",
      message: disabled
        ? "Аккаунт кассира отключён. Обратитесь к владельцу заведения."
        : message || "Сессия кассы недействительна",
    },
    { status: disabled ? 403 : 401 },
  );
}

export function parseKassaOrdersFilter(raw: string | null): KassaOrdersFilter {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "archive" || value === "archived") return "archive";
  if (value === "accepted" || value === "in_progress" || value === "working") {
    return "accepted";
  }
  if (value === "done" || value === "ready") return "done";
  if (value === "active" || value === "all_active") return "active";
  // Default: Новые (Telegram-like inbox).
  return "new";
}

export function statusesForKassaFilter(filter: KassaOrdersFilter): string[] {
  if (filter === "archive") return [...KASSA_ORDER_ARCHIVE_STATUSES];
  if (filter === "active") return [...KASSA_ORDER_ACTIVE_STATUSES];
  if (filter === "accepted") return ["accepted"];
  if (filter === "done") return ["done"];
  return ["new"];
}

export function parseKassaOrdersLimit(raw: string | null): number {
  const n = Number.parseInt((raw ?? "").trim(), 10);
  if (!Number.isFinite(n) || n < 1) return KASSA_ORDERS_DEFAULT_LIMIT;
  return Math.min(n, KASSA_ORDERS_MAX_LIMIT);
}

export function isKassaOrderAction(value: unknown): value is KassaOrderAction {
  return value === "accept" || value === "mark_ready" || value === "mark_issued";
}

export function shortKassaOrderCode(orderId: string): string {
  return orderId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

export function availableActionsForStatus(status: GuestOrderStatus): KassaOrderAction[] {
  if (status === "new") return ["accept"];
  if (status === "accepted") return ["mark_ready"];
  if (status === "done") return ["mark_issued"];
  return [];
}

export async function listKassaOrders(input: {
  businessId: string;
  filter: KassaOrdersFilter;
  limit: number;
}): Promise<
  | { ok: true; orders: KassaOrderListItem[] }
  | { ok: false; status: number; message: string }
> {
  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
  }

  const statuses = statusesForKassaFilter(input.filter);

  const { data, error } = await admin
    .from("orders")
    .select(
      "id, status, created_at, total, customer_name, customer_phone, comment, pickup, pickup_time, order_items(product_name, unit_price, quantity, line_total)",
    )
    .eq("business_id", input.businessId)
    .in("status", statuses)
    .order("created_at", { ascending: false })
    .limit(input.limit);

  if (error) {
    return { ok: false, status: 503, message: "Не удалось загрузить заказы" };
  }

  const rows = Array.isArray(data) ? data : [];
  const orderIds = rows
    .map((row) => (typeof row.id === "string" ? row.id : ""))
    .filter(Boolean);

  const payments = await loadLatestPaymentsMap(admin, input.businessId, orderIds);

  const orders: KassaOrderListItem[] = [];
  for (const row of rows) {
    const mapped = mapListRow(row, payments);
    if (mapped) orders.push(mapped);
  }

  return { ok: true, orders };
}

export async function getKassaOrderDetail(input: {
  businessId: string;
  orderId: string;
}): Promise<
  | { ok: true; order: KassaOrderDetail }
  | { ok: false; status: number; message: string }
> {
  const orderId = input.orderId.trim().toLowerCase();
  if (!UUID_RE.test(orderId)) {
    return { ok: false, status: 404, message: "Заказ не найден" };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
  }

  const { data, error } = await admin
    .from("orders")
    .select(
      "id, status, created_at, total, customer_name, customer_phone, comment, pickup, pickup_time, channel",
    )
    .eq("id", orderId)
    .eq("business_id", input.businessId)
    .maybeSingle();

  if (error || !data || typeof data.id !== "string") {
    return { ok: false, status: 404, message: "Заказ не найден" };
  }

  const status =
    typeof data.status === "string" ? normalizeGuestOrderStatus(data.status) : null;
  if (!status) {
    return { ok: false, status: 404, message: "Заказ не найден" };
  }

  const { data: itemRows, error: itemsError } = await admin
    .from("order_items")
    .select("product_name, unit_price, quantity, line_total")
    .eq("order_id", data.id)
    .order("product_name", { ascending: true });

  if (itemsError) {
    return { ok: false, status: 503, message: "Не удалось загрузить позиции заказа" };
  }

  const items: KassaOrderItem[] = (Array.isArray(itemRows) ? itemRows : []).map((item) => {
    const unitPrice = Number(item.unit_price) || 0;
    const quantity = Number(item.quantity) || 0;
    const lineTotal =
      typeof item.line_total === "number" ? item.line_total : unitPrice * quantity;
    return {
      productName: String(item.product_name ?? "").trim() || "Позиция",
      unitPrice,
      quantity,
      lineTotal,
    };
  });

  const payment = await loadLatestPayment(admin, data.id, input.businessId);

  return {
    ok: true,
    order: {
      id: data.id,
      code: shortKassaOrderCode(data.id),
      status,
      createdAt:
        typeof data.created_at === "string" && data.created_at.trim()
          ? new Date(data.created_at).toISOString()
          : "",
      total: typeof data.total === "number" ? data.total : 0,
      customerName: String(data.customer_name ?? "").trim(),
      customerPhone: String(data.customer_phone ?? "").trim(),
      comment: String(data.comment ?? "").trim(),
      pickup: String(data.pickup ?? ""),
      pickupTime: typeof data.pickup_time === "string" ? data.pickup_time : null,
      channel: String(data.channel ?? ""),
      items,
      paymentMethod: payment?.method ?? null,
      paymentStatus: payment?.status ?? null,
      availableActions: availableActionsForStatus(status),
    },
  };
}

export async function runKassaOrderAction(input: {
  supabase: SupabaseClient;
  businessId: string;
  orderId: string;
  action: KassaOrderAction;
}): Promise<
  | {
      ok: true;
      replay: boolean;
      action: KassaOrderAction;
      orderId: string;
      orderStatus: GuestOrderStatus;
      availableActions: KassaOrderAction[];
    }
  | { ok: false; status: number; message: string; orderStatus?: GuestOrderStatus }
> {
  const orderId = input.orderId.trim().toLowerCase();
  if (!UUID_RE.test(orderId)) {
    return { ok: false, status: 404, message: "Заказ не найден" };
  }

  const rpcName =
    input.action === "accept"
      ? "cashier_auth_accept_order"
      : input.action === "mark_ready"
        ? "cashier_auth_mark_order_ready"
        : "cashier_auth_mark_order_issued";

  // User-scoped client: Auth-RPC relies on auth.uid() + assert_active_cashier_account.
  const { data, error } = await input.supabase.rpc(rpcName, { p_order_id: orderId });

  if (error) {
    return mapAuthActionError(error.message, input.businessId, orderId);
  }

  const parsed = parseAuthActionPayload(data);
  if (!parsed.ok) {
    return { ok: false, status: 503, message: "Не удалось выполнить действие" };
  }

  // Defense in depth: RPC already scopes by assert business_id; reject mismatch if echoed.
  if (parsed.businessId && parsed.businessId !== input.businessId) {
    return { ok: false, status: 404, message: "Заказ не найден" };
  }

  const status = normalizeGuestOrderStatus(parsed.orderStatus);
  if (!status) {
    return { ok: false, status: 503, message: "Не удалось выполнить действие" };
  }

  return {
    ok: true,
    replay: parsed.replay,
    action: input.action,
    orderId: parsed.orderId || orderId,
    orderStatus: status,
    availableActions: availableActionsForStatus(status),
  };
}

function mapListRow(
  row: Record<string, unknown>,
  payments: Map<string, { method: string; status: string }>,
): KassaOrderListItem | null {
  if (typeof row.id !== "string") return null;
  const status =
    typeof row.status === "string" ? normalizeGuestOrderStatus(row.status) : null;
  if (!status) return null;

  const items = mapNestedOrderItems(row.order_items);
  const payment = payments.get(row.id) ?? null;

  return {
    id: row.id,
    code: shortKassaOrderCode(row.id),
    status,
    createdAt:
      typeof row.created_at === "string" && row.created_at.trim()
        ? new Date(row.created_at).toISOString()
        : "",
    total: typeof row.total === "number" ? row.total : 0,
    customerName: String(row.customer_name ?? "").trim(),
    customerPhone: String(row.customer_phone ?? "").trim(),
    comment: String(row.comment ?? "").trim(),
    pickup: String(row.pickup ?? ""),
    pickupTime: typeof row.pickup_time === "string" ? row.pickup_time : null,
    itemCount: items.length,
    items,
    paymentMethod: payment?.method ?? null,
    paymentStatus: payment?.status ?? null,
    availableActions: availableActionsForStatus(status),
  };
}

function mapNestedOrderItems(raw: unknown): KassaOrderItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const unitPrice = Number(row.unit_price) || 0;
    const quantity = Number(row.quantity) || 0;
    const lineTotal =
      typeof row.line_total === "number" ? row.line_total : unitPrice * quantity;
    return {
      productName: String(row.product_name ?? "").trim() || "Позиция",
      unitPrice,
      quantity,
      lineTotal,
    };
  });
}

async function loadLatestPaymentsMap(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  businessId: string,
  orderIds: string[],
): Promise<Map<string, { method: string; status: string }>> {
  const map = new Map<string, { method: string; status: string }>();
  if (orderIds.length === 0) return map;

  const { data, error } = await admin
    .from("order_payments")
    .select("order_id, method, status, created_at")
    .eq("business_id", businessId)
    .in("order_id", orderIds)
    .order("created_at", { ascending: false });

  if (error || !Array.isArray(data)) return map;

  for (const row of data) {
    if (typeof row.order_id !== "string") continue;
    if (map.has(row.order_id)) continue;
    if (typeof row.method !== "string" || typeof row.status !== "string") continue;
    map.set(row.order_id, {
      method: row.method.trim().toLowerCase(),
      status: row.status.trim().toLowerCase(),
    });
  }
  return map;
}

async function loadLatestPayment(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  orderId: string,
  businessId: string,
): Promise<{ method: string; status: string } | null> {
  const { data, error } = await admin
    .from("order_payments")
    .select("method, status")
    .eq("order_id", orderId)
    .eq("business_id", businessId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  if (typeof data.method !== "string" || typeof data.status !== "string") return null;
  return {
    method: data.method.trim().toLowerCase(),
    status: data.status.trim().toLowerCase(),
  };
}

function parseAuthActionPayload(raw: unknown):
  | {
      ok: true;
      replay: boolean;
      orderId: string;
      orderStatus: string;
      businessId: string;
    }
  | { ok: false } {
  if (!raw || typeof raw !== "object") return { ok: false };
  const row = raw as Record<string, unknown>;
  if (row.ok !== true) return { ok: false };
  return {
    ok: true,
    replay: row.replay === true,
    orderId: typeof row.order_id === "string" ? row.order_id : "",
    orderStatus: typeof row.order_status === "string" ? row.order_status : "",
    businessId: typeof row.business_id === "string" ? row.business_id : "",
  };
}

async function mapAuthActionError(
  message: string,
  businessId: string,
  orderId: string,
): Promise<{ ok: false; status: number; message: string; orderStatus?: GuestOrderStatus }> {
  const text = message.trim();

  if (/отключ/i.test(text)) {
    return {
      ok: false,
      status: 403,
      message: "Аккаунт кассира отключён. Обратитесь к владельцу заведения.",
    };
  }
  if (/не привязан|не найден кассир|кассир не подтверждён|нет доступа/i.test(text)) {
    return { ok: false, status: 401, message: "Сессия кассы недействительна" };
  }
  if (/заведение заблокировано|в архиве|недоступно/i.test(text)) {
    return { ok: false, status: 403, message: "Заведение недоступно" };
  }
  if (/заказ не найден/i.test(text)) {
    return { ok: false, status: 404, message: "Заказ не найден" };
  }

  if (
    /нельзя принять заказ в статусе|нельзя отметить готовым|нельзя отметить выданным/i.test(
      text,
    )
  ) {
    const current = await peekOrderStatus(businessId, orderId);
    return {
      ok: false,
      status: 409,
      message: "Действие недоступно для текущего статуса заказа",
      orderStatus: current ?? undefined,
    };
  }

  return { ok: false, status: 503, message: "Не удалось выполнить действие" };
}

async function peekOrderStatus(
  businessId: string,
  orderId: string,
): Promise<GuestOrderStatus | null> {
  const admin = createServiceRoleClient();
  if (!admin) return null;
  const { data } = await admin
    .from("orders")
    .select("status")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!data || typeof data.status !== "string") return null;
  return normalizeGuestOrderStatus(data.status);
}

/** Exported only for contract checks / typing of denial path. */
export type { UserRequestDenial };
