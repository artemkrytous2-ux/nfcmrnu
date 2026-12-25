import { resolveGuestClientIp } from "@/lib/guest-order-client-ip";
import { placeGuestOrder, type PlaceGuestOrderInput, type PlaceGuestOrderResult } from "@/lib/place-guest-order";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { verifyTelegramMiniAppInitData } from "@/lib/telegram-mini-app-auth";
import { decryptVenueBotToken } from "@/lib/venue-telegram-bot-secrets";

type TelegramOrderInput = Omit<PlaceGuestOrderInput, "clientIp"> & {
  telegramInitData: string;
  request: Request;
};

/**
 * Telegram Mini App заказ: проверка initData ботом заведения,
 * затем существующее создание заказа. Касса читает ту же таблицу orders.
 */
export async function placeTelegramMiniAppOrder(input: TelegramOrderInput): Promise<PlaceGuestOrderResult> {
  const slug = input.slug.trim().toLowerCase();
  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }

  const initData = input.telegramInitData.trim();
  if (!initData) {
    return {
      ok: false,
      status: 401,
      message: "Откройте меню из Telegram, чтобы оформить заказ.",
    };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("id, slug, is_published, is_blocked")
    .eq("slug", slug)
    .maybeSingle();
  if (businessError) {
    return { ok: false, status: 503, message: "Не удалось проверить заведение" };
  }
  if (!business?.id || business.is_published !== true || business.is_blocked === true) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }

  const { data: bot, error: botError } = await admin
    .from("venue_telegram_bots")
    .select("token_ciphertext, token_key_version, status")
    .eq("business_id", business.id)
    .eq("status", "active")
    .maybeSingle();
  if (botError) {
    return {
      ok: false,
      status: 503,
      message: "Заказы в Telegram пока недоступны. Попробуйте позже.",
    };
  }
  if (!bot || typeof bot.token_ciphertext !== "string" || !bot.token_ciphertext) {
    return {
      ok: false,
      status: 400,
      message: "Заказы в Telegram для этого заведения пока недоступны.",
    };
  }

  let botToken = "";
  try {
    botToken = decryptVenueBotToken(
      bot.token_ciphertext,
      business.id,
      typeof bot.token_key_version === "number" ? bot.token_key_version : 1,
    );
  } catch {
    return {
      ok: false,
      status: 503,
      message: "Заказы в Telegram пока недоступны. Попробуйте позже.",
    };
  }

  const guest = verifyTelegramMiniAppInitData(initData, botToken);
  if (!guest) {
    return {
      ok: false,
      status: 401,
      message: "Не удалось подтвердить вход через Telegram. Закройте меню и откройте его снова.",
    };
  }

  const ip = resolveGuestClientIp(input.request);
  const placed = await placeGuestOrder({
    slug,
    idempotencyKey: input.idempotencyKey,
    pickup: input.pickup,
    pickupTime: input.pickupTime,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    comment: input.comment,
    paymentMethod: input.paymentMethod,
    items: input.items,
    website: input.website,
    formOpenedAt: input.formOpenedAt,
    formOpenedSig: input.formOpenedSig,
    clientIp: ip.available ? ip.ip : null,
  });
  if (!placed.ok) return placed;

  await saveTelegramOrderGuest({
    admin,
    orderId: placed.order.orderId,
    businessId: business.id,
    telegramUserId: guest.userId,
    username: guest.username,
    firstName: guest.firstName,
  });

  return placed;
}

async function saveTelegramOrderGuest(input: {
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>;
  orderId: string;
  businessId: string;
  telegramUserId: string;
  username: string;
  firstName: string;
}) {
  const row = {
    order_id: input.orderId,
    business_id: input.businessId,
    telegram_user_id: input.telegramUserId,
    telegram_username: input.username,
    telegram_first_name: input.firstName,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { error } = await input.admin.from("venue_telegram_order_guests").upsert(row, {
      onConflict: "order_id",
    });
    if (!error) return;
  }
  // Заказ уже создан в общей системе. Повтор с тем же ключом не создаст дубль
  // и снова попробует сохранить привязку.
}
