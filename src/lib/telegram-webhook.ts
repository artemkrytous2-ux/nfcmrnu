import { timingSafeEqual } from "crypto";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cashierAcceptOrder,
  cashierConfirmManualTransfer,
  cashierMarkOrderIssued,
  cashierMarkOrderReady,
  type CashierActionResult,
} from "@/lib/cashier-actions";
import {
  answerTelegramCallbackQuery,
  editTelegramMessageReplyMarkup,
  editTelegramMessageText,
  sendTelegramMessage,
} from "@/lib/telegram-bot-api";
import { buildCashierOrderTelegramText } from "@/lib/telegram-order-notifications";
import {
  TELEGRAM_LINK_BOT,
  hashTelegramStartPayload,
  isTelegramLinkStartPayload,
} from "@/lib/telegram-bot-link";
import {
  buildOrderInlineKeyboard,
  parseTelegramCashierCallback,
  type TelegramCashierCallbackAction,
} from "@/lib/telegram-order-keyboards";
import { notifyGuestOrderReady } from "@/lib/guest-order-push";
import { logGuestPush, shortId } from "@/lib/guest-push-log";
import { notifyVenueTelegramGuestOrderReady } from "@/lib/venue-telegram-order-ready";

const START_RE = new RegExp(`^/start(?:@${TELEGRAM_LINK_BOT})?(?:\\s+(\\S+))?\\s*$`);

export type TelegramWebhookHandleResult = {
  httpStatus: number;
  /** Empty body for Telegram; we only use status. */
  body: Record<string, unknown>;
};

type ConsumeOk = {
  ok: true;
  already_linked: boolean;
  business_id?: string;
  business_name?: string;
  recipient_id?: string;
  channel?: string;
  recipient_role?: string;
  link_kind?: string;
};

const TELEGRAM_CHAT_IN_USE_MESSAGE =
  "Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку";

/**
 * Verify X-Telegram-Bot-Api-Secret-Token against TELEGRAM_WEBHOOK_SECRET.
 * Length mismatch → false (timingSafeEqual throws otherwise).
 */
export function verifyTelegramWebhookSecret(headerValue: string | null): boolean {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  if (!expected || !headerValue) return false;
  const a = Buffer.from(headerValue, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function handleTelegramWebhookUpdate(
  update: unknown,
  admin: SupabaseClient,
): Promise<TelegramWebhookHandleResult> {
  const callback = extractCallbackQuery(update);
  if (callback) {
    await handleCashierCallback(admin, callback);
    return { httpStatus: 200, body: { ok: true } };
  }

  const message = extractMessage(update);
  if (!message) {
    return { httpStatus: 200, body: { ok: true } };
  }

  const chatId = message.chatId;
  const chatType = message.chatType;
  const text = message.text;

  if (chatType !== "private") {
    // Groups/channels: ignore silently (no link flow).
    return { httpStatus: 200, body: { ok: true } };
  }

  if (!text) {
    return { httpStatus: 200, body: { ok: true } };
  }

  const start = parseStartCommand(text);
  if (!start.isStart) {
    return { httpStatus: 200, body: { ok: true } };
  }

  if (!start.payload) {
    await sendTelegramMessage(
      chatId,
      "Чтобы подключиться, откройте персональную ссылку из кабинета владельца NFCMENU и нажмите Start.",
    );
    return { httpStatus: 200, body: { ok: true } };
  }

  if (!isTelegramLinkStartPayload(start.payload)) {
    await sendTelegramMessage(
      chatId,
      "Ссылка недействительна. Создайте новую ссылку в кабинете NFCMENU.",
    );
    return { httpStatus: 200, body: { ok: true } };
  }

  const tokenHash = hashTelegramStartPayload(start.payload);
  const consume = await consumeLinkToken(admin, tokenHash, chatId);

  if (consume.kind === "linked") {
    const venue = sanitizeVenueName(consume.businessName);
    const text = linkedConfirmationText(venue, consume.alreadyLinked, consume.role);
    const sent = await sendTelegramMessage(chatId, text);
    // Binding already committed in RPC. If send fails, 503 lets Telegram retry;
    // retry hits "already used" + active recipient → confirmation without re-linking.
    if (!sent.ok) {
      return { httpStatus: 503, body: { ok: false } };
    }
    return { httpStatus: 200, body: { ok: true } };
  }

  if (consume.kind === "chat_in_use") {
    await sendTelegramMessage(chatId, TELEGRAM_CHAT_IN_USE_MESSAGE);
    return { httpStatus: 200, body: { ok: true } };
  }

  if (consume.kind === "already_used") {
    // Retry after successful RPC + failed sendMessage: confirm only if THIS chat
    // is still an active recipient of the business_id recorded on the consumed token.
    // Never infer "linked" from another venue. If token row is gone — neutral message.
    const linked = await chatLinkedForConsumedToken(admin, tokenHash, chatId);
    await sendTelegramMessage(
      chatId,
      linked.ok
        ? `Этот чат уже подключён к заведению «${sanitizeVenueName(linked.businessName)}».`
        : "Ссылка уже использована или недействительна. Создайте новую ссылку в кабинете NFCMENU.",
    );
    return { httpStatus: 200, body: { ok: true } };
  }

  if (consume.kind === "expired") {
    await sendTelegramMessage(
      chatId,
      "Срок действия ссылки истёк. Создайте новую ссылку в кабинете NFCMENU.",
    );
    return { httpStatus: 200, body: { ok: true } };
  }

  if (consume.kind === "unavailable") {
    await sendTelegramMessage(
      chatId,
      "Заведение сейчас недоступно для привязки. Обратитесь в поддержку NFCMENU.",
    );
    return { httpStatus: 200, body: { ok: true } };
  }

  await sendTelegramMessage(
    chatId,
    "Не удалось подключить Telegram. Создайте новую ссылку в кабинете NFCMENU.",
  );
  return { httpStatus: 200, body: { ok: true } };
}

type CallbackQueryInfo = {
  id: string;
  data: string;
  chatId: string;
  messageId: number;
};

async function handleCashierCallback(admin: SupabaseClient, callback: CallbackQueryInfo) {
  const parsed = parseTelegramCashierCallback(callback.data);
  if (!parsed) {
    await answerTelegramCallbackQuery(callback.id, {
      text: "Неизвестная команда",
      showAlert: true,
    });
    return;
  }

  const input = {
    orderId: parsed.orderId,
    channel: "telegram" as const,
    externalChatId: callback.chatId,
  };

  let result: CashierActionResult;
  if (parsed.action === "pay") {
    result = await cashierConfirmManualTransfer(admin, input);
  } else if (parsed.action === "acc") {
    result = await cashierAcceptOrder(admin, input);
  } else if (parsed.action === "rdy") {
    result = await cashierMarkOrderReady(admin, input);
  } else {
    result = await cashierMarkOrderIssued(admin, input);
  }

  if (!result.ok) {
    await answerTelegramCallbackQuery(callback.id, {
      text: result.message,
      showAlert: true,
    });
    return;
  }

  const nextMarkup = await resolveNextKeyboard(admin, result);
  // Refresh body so brand markers track status (🔴 → 🟡 → 🟢 → ✅).
  const nextText = await buildCashierOrderTelegramText(admin, result.orderId);
  if (nextText) {
    await editTelegramMessageText(callback.chatId, callback.messageId, nextText, {
      replyMarkup: nextMarkup,
    });
  } else {
    await editTelegramMessageReplyMarkup(callback.chatId, callback.messageId, nextMarkup);
  }

  await answerTelegramCallbackQuery(callback.id, {
    text: successCallbackText(parsed.action, result.replay),
  });

  // Guest Web Push when order is done. Replay is safe: per-device ready_notified_at
  // skips already-delivered endpoints and retries only undelivered ones.
  // «Заказ выдан» (iss) does not send push and does not touch subscriptions.
  if (parsed.action === "rdy" && result.ok && result.orderStatus.trim().toLowerCase() === "done") {
    logGuestPush("webhook.ready_trigger", {
      orderId: shortId(result.orderId),
      replay: result.replay,
    });
    void notifyGuestOrderReady(result.orderId).catch((error) => {
      logGuestPush(
        "webhook.ready_notify_failed",
        { orderId: shortId(result.orderId), replay: result.replay },
        error,
      );
    });
    after(() => {
      void notifyVenueTelegramGuestOrderReady(result.orderId).catch(() => {
        // Telegram гостю не должен влиять на ответ staff-бота.
      });
    });
  }
}

async function resolveNextKeyboard(admin: SupabaseClient, result: Extract<CashierActionResult, { ok: true }>) {
  const orderStatus = result.orderStatus;
  let paymentMethod: string | null = null;
  let paymentStatus: string | null = result.paymentStatus ?? null;

  // Reload payment after every action: accepted + unpaid manual_transfer still shows «Оплачено».
  const { data, error } = await admin
    .from("order_payments")
    .select("method, status")
    .eq("order_id", result.orderId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!error && data && typeof data.method === "string") {
    paymentMethod = data.method;
    if (typeof data.status === "string") paymentStatus = data.status;
  }

  return buildOrderInlineKeyboard(result.orderId, {
    orderStatus,
    paymentMethod,
    paymentStatus,
  });
}

function successCallbackText(action: TelegramCashierCallbackAction, replay: boolean) {
  if (action === "pay") return replay ? "Оплата уже подтверждена" : "Оплата подтверждена";
  if (action === "acc") return replay ? "Заказ уже принят" : "Заказ принят";
  if (action === "rdy") return replay ? "Заказ уже готов" : "Заказ готов";
  return replay ? "Заказ уже выдан" : "Заказ выдан";
}

function parseStartCommand(text: string): { isStart: boolean; payload: string | null } {
  const match = text.trim().match(START_RE);
  if (!match) return { isStart: false, payload: null };
  const payload = typeof match[1] === "string" && match[1].length > 0 ? match[1] : null;
  return { isStart: true, payload };
}

function extractCallbackQuery(update: unknown): CallbackQueryInfo | null {
  if (!update || typeof update !== "object") return null;
  const root = update as Record<string, unknown>;
  const cq = root.callback_query;
  if (!cq || typeof cq !== "object") return null;
  const query = cq as Record<string, unknown>;
  if (typeof query.id !== "string" || !query.id) return null;
  if (typeof query.data !== "string" || !query.data) return null;

  const message = query.message;
  if (!message || typeof message !== "object") return null;
  const msg = message as Record<string, unknown>;
  if (typeof msg.message_id !== "number") return null;

  const chat = msg.chat;
  if (!chat || typeof chat !== "object") return null;
  const chatObj = chat as Record<string, unknown>;
  if (typeof chatObj.id !== "number" && typeof chatObj.id !== "string") return null;

  return {
    id: query.id,
    data: query.data,
    chatId: String(chatObj.id),
    messageId: msg.message_id,
  };
}

function extractMessage(update: unknown): { chatId: string; chatType: string; text: string | null } | null {
  if (!update || typeof update !== "object") return null;
  const root = update as Record<string, unknown>;
  const message = root.message;
  if (!message || typeof message !== "object") return null;
  const msg = message as Record<string, unknown>;
  const chat = msg.chat;
  if (!chat || typeof chat !== "object") return null;
  const chatObj = chat as Record<string, unknown>;
  if (typeof chatObj.id !== "number" && typeof chatObj.id !== "string") return null;
  const chatId = String(chatObj.id);
  const chatType = typeof chatObj.type === "string" ? chatObj.type : "";
  const text = typeof msg.text === "string" ? msg.text : null;
  return { chatId, chatType, text };
}

type ConsumeOutcome =
  | {
      kind: "linked";
      alreadyLinked: boolean;
      businessName: string;
      role: "owner" | "cashier";
    }
  | { kind: "chat_in_use" }
  | { kind: "already_used" }
  | { kind: "expired" }
  | { kind: "unavailable" }
  | { kind: "invalid" };

async function consumeLinkToken(
  admin: SupabaseClient,
  tokenHash: string,
  chatId: string,
): Promise<ConsumeOutcome> {
  const { data, error } = await admin.rpc("consume_business_bot_link_token", {
    p_token_hash: tokenHash,
    p_external_chat_id: chatId,
    p_label: null,
  });

  if (!error && data && typeof data === "object" && (data as ConsumeOk).ok === true) {
    const row = data as ConsumeOk;
    const role =
      row.recipient_role === "cashier" || row.link_kind === "cashier" ? "cashier" : "owner";
    return {
      kind: "linked",
      alreadyLinked: row.already_linked === true,
      businessName: typeof row.business_name === "string" ? row.business_name : "Заведение",
      role,
    };
  }

  const message = error?.message ?? "";
  const lower = message.toLowerCase();
  if (lower.includes("уже подключён к другому заведению") || lower.includes("уже подключен к другому заведению")) {
    return { kind: "chat_in_use" };
  }
  if (lower.includes("уже использован")) return { kind: "already_used" };
  if (lower.includes("истёк") || lower.includes("истек")) return { kind: "expired" };
  if (lower.includes("недоступно")) return { kind: "unavailable" };
  if (
    lower.includes("недействителен") ||
    lower.includes("некорректный токен") ||
    lower.includes("некорректный telegram")
  ) {
    return { kind: "invalid" };
  }

  // Unknown RPC failure — treat as invalid for the user, never echo SQL.
  return { kind: "invalid" };
}

/**
 * Confirm prior successful link for this exact token + chat.
 * Requires consumed token row (business_id + consumed_external_chat_id) and an
 * active recipient for that same business — no guessing across venues.
 */
async function chatLinkedForConsumedToken(
  admin: SupabaseClient,
  tokenHash: string,
  chatId: string,
): Promise<{ ok: true; businessName: string } | { ok: false }> {
  const { data: token, error: tokenError } = await admin
    .from("business_bot_link_tokens")
    .select("business_id, consumed_at, consumed_external_chat_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (tokenError || !token) return { ok: false };
  if (token.consumed_at == null) return { ok: false };
  if (typeof token.business_id !== "string" || !token.business_id) return { ok: false };
  if (token.consumed_external_chat_id !== chatId) return { ok: false };

  const { data: recipients, error: recipientError } = await admin
    .from("business_notification_recipients")
    .select("id")
    .eq("business_id", token.business_id)
    .eq("channel", "telegram")
    .eq("external_chat_id", chatId)
    .eq("active", true)
    .limit(1);

  if (recipientError || !Array.isArray(recipients) || recipients.length === 0) {
    return { ok: false };
  }
  if (typeof recipients[0]?.id !== "string") return { ok: false };

  const { data: business } = await admin
    .from("businesses")
    .select("name")
    .eq("id", token.business_id)
    .maybeSingle();

  const businessName =
    business && typeof business.name === "string" && business.name.trim()
      ? business.name.trim()
      : "Заведение";

  return { ok: true, businessName };
}

function sanitizeVenueName(value: string | undefined | null) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "Заведение";
  return trimmed.replace(/[<>\n\r]/g, "").slice(0, 80);
}

function linkedConfirmationText(
  venue: string,
  alreadyLinked: boolean,
  role: "owner" | "cashier",
) {
  if (role === "cashier") {
    return alreadyLinked
      ? `Этот чат уже подключён как кассир к заведению «${venue}». Уведомления о заказах будут приходить сюда.`
      : `Вы подключены как кассир к заведению «${venue}». Уведомления о новых заказах будут приходить сюда.`;
  }
  return alreadyLinked
    ? `Этот чат уже подключён к заведению «${venue}». Уведомления о заказах будут приходить сюда.`
    : `Telegram подключён к заведению «${venue}». Уведомления о новых заказах будут приходить сюда.`;
}
