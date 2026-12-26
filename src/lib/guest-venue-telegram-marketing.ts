/**
 * Venue bot Telegram marketing subscription (migration 87).
 * Opt-in only via /start after the bot discloses promo notices.
 * Never inferred from placing an order or from older /start without disclosure.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const VENUE_TELEGRAM_MARKETING_START_TEXT =
  "Вы подписаны на уведомления об акциях и спецпредложениях этого заведения.\n\n" +
  "Меню открывается кнопкой «Меню» слева от поля сообщения.\n\n" +
  "Отписаться: /stop";

export const VENUE_TELEGRAM_MARKETING_STOP_TEXT =
  "Вы отписались от акций и спецпредложений этого заведения.\n\n" +
  "Снова подписаться: /start";

/** True only when /start text explicitly discloses promo mailings (A4+). */
export function venueTelegramStartDisclosesMarketing(text: string): boolean {
  return /акци|спецпредложен/i.test(text);
}

export async function subscribeGuestVenueTelegramMarketing(input: {
  admin: SupabaseClient;
  businessId: string;
  telegramUserId: string;
}): Promise<boolean> {
  const businessId = input.businessId.trim();
  const telegramUserId = input.telegramUserId.trim();
  if (!businessId || !/^[0-9]{1,20}$/.test(telegramUserId)) return false;

  const { data, error } = await input.admin.rpc("subscribe_guest_venue_telegram_marketing", {
    p_business_id: businessId,
    p_telegram_user_id: telegramUserId,
  });
  if (error) {
    if (/does not exist|schema cache|Could not find/i.test(error.message)) return false;
    return false;
  }
  const row = asRpc(data);
  return row?.ok === true;
}

export async function unsubscribeGuestVenueTelegramMarketing(input: {
  admin: SupabaseClient;
  businessId: string;
  telegramUserId: string;
}): Promise<boolean> {
  const businessId = input.businessId.trim();
  const telegramUserId = input.telegramUserId.trim();
  if (!businessId || !/^[0-9]{1,20}$/.test(telegramUserId)) return false;

  const { data, error } = await input.admin.rpc("unsubscribe_guest_venue_telegram_marketing", {
    p_business_id: businessId,
    p_telegram_user_id: telegramUserId,
  });
  if (error) {
    if (/does not exist|schema cache|Could not find/i.test(error.message)) return false;
    return false;
  }
  const row = asRpc(data);
  return row?.ok === true;
}

function asRpc(data: unknown): Record<string, unknown> | null {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== "object") return null;
  return raw as Record<string, unknown>;
}
