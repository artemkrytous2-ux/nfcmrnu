import type { SupabaseClient } from "@supabase/supabase-js";

export type CashierChannel = "telegram" | "max";

export type CashierActionOk = {
  ok: true;
  replay: boolean;
  action: string;
  orderId: string;
  orderStatus: string;
  paymentStatus?: string;
  paymentId?: string;
};

export type CashierActionResult = CashierActionOk | { ok: false; message: string };

type CashierActionInput = {
  orderId: string;
  channel: CashierChannel;
  externalChatId: string;
};

/**
 * Thin service_role wrappers over migration-64 cashier RPCs.
 * Never UPDATE orders/order_payments directly — recipient checks stay in SQL.
 */
export async function cashierConfirmManualTransfer(
  admin: SupabaseClient,
  input: CashierActionInput,
): Promise<CashierActionResult> {
  return callCashierRpc(admin, "cashier_confirm_manual_transfer", input);
}

export async function cashierAcceptOrder(
  admin: SupabaseClient,
  input: CashierActionInput,
): Promise<CashierActionResult> {
  return callCashierRpc(admin, "cashier_accept_order", input);
}

export async function cashierMarkOrderReady(
  admin: SupabaseClient,
  input: CashierActionInput,
): Promise<CashierActionResult> {
  return callCashierRpc(admin, "cashier_mark_order_ready", input);
}

export async function cashierMarkOrderIssued(
  admin: SupabaseClient,
  input: CashierActionInput,
): Promise<CashierActionResult> {
  return callCashierRpc(admin, "cashier_mark_order_issued", input);
}

async function callCashierRpc(
  admin: SupabaseClient,
  fn:
    | "cashier_confirm_manual_transfer"
    | "cashier_accept_order"
    | "cashier_mark_order_ready"
    | "cashier_mark_order_issued",
  input: CashierActionInput,
): Promise<CashierActionResult> {
  const orderId = input.orderId.trim().toLowerCase();
  const channel = input.channel;
  const externalChatId = input.externalChatId.trim();

  if (!orderId || !externalChatId) {
    return { ok: false, message: "Некорректный запрос" };
  }

  const { data, error } = await admin.rpc(fn, {
    p_order_id: orderId,
    p_channel: channel,
    p_external_chat_id: externalChatId,
  });

  if (error) {
    return { ok: false, message: mapCashierRpcError(error.message) };
  }

  return parseCashierRpcPayload(data);
}

function parseCashierRpcPayload(raw: unknown): CashierActionResult {
  if (!raw || typeof raw !== "object") {
    return { ok: false, message: "Не удалось выполнить действие" };
  }
  const row = raw as Record<string, unknown>;
  if (row.ok !== true) {
    return { ok: false, message: "Не удалось выполнить действие" };
  }

  const orderId = typeof row.order_id === "string" ? row.order_id : "";
  const orderStatus = typeof row.order_status === "string" ? row.order_status : "";
  const action = typeof row.action === "string" ? row.action : "";
  if (!orderId || !orderStatus) {
    return { ok: false, message: "Не удалось выполнить действие" };
  }

  const result: CashierActionOk = {
    ok: true,
    replay: row.replay === true,
    action,
    orderId,
    orderStatus,
  };

  if (typeof row.payment_status === "string") {
    result.paymentStatus = row.payment_status;
  }
  if (typeof row.payment_id === "string") {
    result.paymentId = row.payment_id;
  }

  return result;
}

function mapCashierRpcError(message: string) {
  const text = message.trim();
  if (!text) return "Не удалось выполнить действие";
  if (/кассир не привязан/i.test(text)) return "Нет доступа к заказам этого заведения";
  if (/заведение заблокировано|в архиве/i.test(text)) return "Заведение недоступно";
  if (/заказ не найден/i.test(text)) return "Заказ не найден";
  if (/платёж по заказу не найден/i.test(text)) return "Платёж не найден";
  if (/подтверждение перевода недоступно/i.test(text)) {
    return "Подтверждение перевода недоступно для этого заказа";
  }
  if (/нельзя подтвердить оплату отменённого/i.test(text)) {
    return "Нельзя подтвердить оплату отменённого заказа";
  }
  if (/нельзя подтвердить перевод в статусе/i.test(text)) {
    return "Нельзя подтвердить перевод в текущем статусе";
  }
  if (/нельзя принять заказ в статусе/i.test(text)) return "Нельзя принять заказ в текущем статусе";
  if (/нельзя отметить готовым/i.test(text)) return "Нельзя отметить готовым в текущем статусе";
  if (/нельзя отметить выданным/i.test(text)) return "Нельзя отметить выданным в текущем статусе";
  if (/некорректный канал|некорректный идентификатор чата/i.test(text)) {
    return "Некорректный запрос";
  }
  // Never echo raw SQL / internals to Telegram UI.
  return "Не удалось выполнить действие";
}
