import { timingSafeEqual } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendTelegramMessage } from "@/lib/telegram-bot-api";
import {
  TELEGRAM_LINK_BOT,
  hashTelegramStartPayload,
  isTelegramLinkStartPayload,
} from "@/lib/telegram-bot-link";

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
  recipient_id?: string;
  channel?: string;
};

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
      "Чтобы подключить заведение, откройте ссылку из кабинета NFCMENU и нажмите Start.",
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
    const text = consume.alreadyLinked
      ? "Этот чат уже подключён к заведению NFCMENU. Уведомления о заказах будут приходить сюда."
      : "Telegram подключён к заведению NFCMENU. Уведомления о новых заказах будут приходить сюда.";
    const sent = await sendTelegramMessage(chatId, text);
    // Binding already committed in RPC. If send fails, 503 lets Telegram retry;
    // retry hits "already used" + active recipient → confirmation without re-linking.
    if (!sent.ok) {
      return { httpStatus: 503, body: { ok: false } };
    }
    return { httpStatus: 200, body: { ok: true } };
  }

  if (consume.kind === "already_used") {
    // Retry after successful RPC + failed sendMessage: confirm only if THIS chat
    // is still an active recipient of the business_id recorded on the consumed token.
    // Never infer "linked" from another venue. If token row is gone — neutral message.
    const linked = await chatLinkedForConsumedToken(admin, tokenHash, chatId);
    await sendTelegramMessage(
      chatId,
      linked
        ? "Этот чат уже подключён к заведению NFCMENU."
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

function parseStartCommand(text: string): { isStart: boolean; payload: string | null } {
  const match = text.trim().match(START_RE);
  if (!match) return { isStart: false, payload: null };
  const payload = typeof match[1] === "string" && match[1].length > 0 ? match[1] : null;
  return { isStart: true, payload };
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
  | { kind: "linked"; alreadyLinked: boolean }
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
    return { kind: "linked", alreadyLinked: row.already_linked === true };
  }

  const message = (error?.message ?? "").toLowerCase();
  if (message.includes("уже использован")) return { kind: "already_used" };
  if (message.includes("истёк") || message.includes("истек")) return { kind: "expired" };
  if (message.includes("недоступно")) return { kind: "unavailable" };
  if (
    message.includes("недействителен") ||
    message.includes("некорректный токен") ||
    message.includes("некорректный telegram")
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
) {
  const { data: token, error: tokenError } = await admin
    .from("business_bot_link_tokens")
    .select("business_id, consumed_at, consumed_external_chat_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (tokenError || !token) return false;
  if (token.consumed_at == null) return false;
  if (typeof token.business_id !== "string" || !token.business_id) return false;
  if (token.consumed_external_chat_id !== chatId) return false;

  const { data: recipients, error: recipientError } = await admin
    .from("business_notification_recipients")
    .select("id")
    .eq("business_id", token.business_id)
    .eq("channel", "telegram")
    .eq("external_chat_id", chatId)
    .eq("active", true)
    .limit(1);

  if (recipientError || !Array.isArray(recipients) || recipients.length === 0) return false;
  return typeof recipients[0]?.id === "string";
}
