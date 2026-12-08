import type { TelegramReplyMarkup } from "@/lib/telegram-bot-api";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Compact callback_data ≤ 64 bytes: nfc:<act>:<uuid> */
export type TelegramCashierCallbackAction = "pay" | "acc" | "rdy" | "iss";

export type OrderKeyboardState = {
  orderStatus: string;
  paymentMethod: string | null;
  paymentStatus: string | null;
};

export function encodeTelegramCashierCallback(
  action: TelegramCashierCallbackAction,
  orderId: string,
): string {
  const id = orderId.trim().toLowerCase();
  const data = `nfc:${action}:${id}`;
  if (data.length > 64) {
    throw new Error("callback_data_too_long");
  }
  return data;
}

export function parseTelegramCashierCallback(
  raw: string,
): { action: TelegramCashierCallbackAction; orderId: string } | null {
  const value = raw.trim();
  const match = /^nfc:(pay|acc|rdy|iss):([0-9a-f-]{36})$/i.exec(value);
  if (!match) return null;
  const orderId = match[2].toLowerCase();
  if (!UUID_RE.test(orderId)) return null;
  const action = match[1].toLowerCase() as TelegramCashierCallbackAction;
  return { action, orderId };
}

/**
 * Inline buttons from authoritative order/payment state (never from client payload).
 * - new + manual_transfer unpaid → Оплачено + Принять
 * - new otherwise → Принять
 * - accepted + manual_transfer unpaid → Оплачено + Готов
 * - accepted otherwise → Готов
 * - done → Заказ выдан
 * - issued/cancelled → none
 *
 * «Оплачено» зависит только от method/paymentStatus, не от order status new —
 * принятие заказа не должно скрывать подтверждение перевода.
 */
export function buildOrderInlineKeyboard(
  orderId: string,
  state: OrderKeyboardState,
): TelegramReplyMarkup | null {
  const status = state.orderStatus.trim().toLowerCase();
  if (status === "issued" || status === "cancelled") return null;

  const method = (state.paymentMethod ?? "").trim().toLowerCase();
  const paymentStatus = (state.paymentStatus ?? "").trim().toLowerCase();
  const showPaid = method === "manual_transfer" && paymentStatus !== "paid";

  if (status === "done") {
    return {
      inline_keyboard: [
        [
          {
            text: "✅ Заказ выдан",
            callback_data: encodeTelegramCashierCallback("iss", orderId),
          },
        ],
      ],
    };
  }

  if (status === "accepted") {
    const row: { text: string; callback_data: string }[] = [];
    if (showPaid) {
      row.push({
        text: "Оплачено",
        callback_data: encodeTelegramCashierCallback("pay", orderId),
      });
    }
    row.push({
      text: "Готов",
      callback_data: encodeTelegramCashierCallback("rdy", orderId),
    });
    return { inline_keyboard: [row] };
  }

  if (status !== "new") return null;

  const row: { text: string; callback_data: string }[] = [];
  if (showPaid) {
    row.push({
      text: "Оплачено",
      callback_data: encodeTelegramCashierCallback("pay", orderId),
    });
  }
  row.push({
    text: "Принять заказ",
    callback_data: encodeTelegramCashierCallback("acc", orderId),
  });

  return { inline_keyboard: [row] };
}

export function paymentMethodLabel(method: string | null): string | null {
  const value = (method ?? "").trim().toLowerCase();
  if (value === "manual_transfer") return "Перевод";
  if (value === "on_pickup") return "Оплата при получении";
  if (value === "online") return "Онлайн";
  return null;
}
