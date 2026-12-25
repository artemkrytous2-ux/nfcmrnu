import type { SupabaseClient } from "@supabase/supabase-js";
import { shortKassaOrderCode } from "@/lib/kassa-orders-server";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { sendVenueGuestTelegramText } from "@/lib/venue-telegram-bot";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TELEGRAM_USER_RE = /^[0-9]{1,20}$/;

export type VenueTelegramReadyGuest = {
  businessId: string;
  telegramUserId: string;
  readyNotifiedAt: string | null;
};

/** Текст уведомления гостю. Номер заказа — тот же короткий код, что в кассе. */
export function venueTelegramOrderReadyText(orderCode: string) {
  return `ВАШ ЗАКАЗ ГОТОВ\n\nМожете забирать!\n\nЗаказ №${orderCode}`;
}

export function canSendVenueTelegramReadyNotice(input: {
  orderStatus: string;
  orderBusinessId: string;
  guest: VenueTelegramReadyGuest | null;
}) {
  if (input.orderStatus.trim().toLowerCase() !== "done") return false;
  if (!input.guest) return false;
  if (input.guest.readyNotifiedAt) return false;
  if (!TELEGRAM_USER_RE.test(input.guest.telegramUserId)) return false;
  return input.guest.businessId === input.orderBusinessId;
}

/**
 * Уведомление Telegram-гостю о готовности.
 * Ошибки глотаются: статус заказа и касса не зависят от доставки.
 * Повтор безопасен: ready_notified_at ставится только после успешной отправки
 * и заранее занимается, чтобы два параллельных «Готов» не отправили дважды.
 */
export async function notifyVenueTelegramGuestOrderReady(orderIdRaw: string): Promise<void> {
  const orderId = orderIdRaw.trim().toLowerCase();
  if (!UUID_RE.test(orderId)) return;

  const admin = createServiceRoleClient();
  if (!admin) return;

  try {
    await deliverVenueTelegramGuestOrderReady(admin, orderId);
  } catch {
    // Кассир уже сохранил статус. Повторный «Готов» сможет отправить снова,
    // если отметка ready_notified_at не была зафиксирована.
  }
}

async function deliverVenueTelegramGuestOrderReady(admin: SupabaseClient, orderId: string) {
  const { data: order, error: orderError } = await admin
    .from("orders")
    .select("id, business_id, status")
    .eq("id", orderId)
    .maybeSingle();
  if (orderError || !order?.id || typeof order.business_id !== "string") return;

  const { data: guestRow, error: guestError } = await admin
    .from("venue_telegram_order_guests")
    .select("order_id, business_id, telegram_user_id, ready_notified_at")
    .eq("order_id", orderId)
    .maybeSingle();
  if (guestError || !guestRow) return;

  const guest: VenueTelegramReadyGuest = {
    businessId: typeof guestRow.business_id === "string" ? guestRow.business_id : "",
    telegramUserId: typeof guestRow.telegram_user_id === "string" ? guestRow.telegram_user_id : "",
    readyNotifiedAt: typeof guestRow.ready_notified_at === "string" ? guestRow.ready_notified_at : null,
  };
  if (
    !canSendVenueTelegramReadyNotice({
      orderStatus: String(order.status ?? ""),
      orderBusinessId: order.business_id,
      guest,
    })
  ) {
    return;
  }

  const claimedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await admin
    .from("venue_telegram_order_guests")
    .update({ ready_notified_at: claimedAt })
    .eq("order_id", orderId)
    .eq("business_id", order.business_id)
    .is("ready_notified_at", null)
    .select("order_id")
    .maybeSingle();
  if (claimError || !claimed) return;

  const sent = await sendVenueGuestTelegramText({
    admin,
    businessId: order.business_id,
    chatId: guest.telegramUserId,
    text: venueTelegramOrderReadyText(shortKassaOrderCode(orderId)),
  });
  if (sent) return;

  await admin
    .from("venue_telegram_order_guests")
    .update({ ready_notified_at: null })
    .eq("order_id", orderId)
    .eq("business_id", order.business_id)
    .eq("ready_notified_at", claimedAt);
}
