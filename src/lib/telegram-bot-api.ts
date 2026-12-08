const TELEGRAM_API_TIMEOUT_MS = 10_000;
const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);

export type TelegramInlineKeyboardButton = {
  text: string;
  callback_data: string;
};

export type TelegramReplyMarkup = {
  inline_keyboard: TelegramInlineKeyboardButton[][];
};

export type TelegramApiResult =
  | { ok: true }
  | {
      ok: false;
      status: "config" | "http" | "telegram" | "network";
      retryable: boolean;
      code?: number;
      description?: string;
    };

/** @deprecated Prefer TelegramApiResult; kept for existing call sites. */
export type TelegramSendMessageResult = TelegramApiResult;

/**
 * Server-only Bot API sendMessage.
 * Token stays in ENV; never log request URLs (they embed the token).
 */
export async function sendTelegramMessage(
  chatId: string,
  text: string,
  options?: { replyMarkup?: TelegramReplyMarkup },
): Promise<TelegramApiResult> {
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  };
  if (options?.replyMarkup) {
    body.reply_markup = options.replyMarkup;
  }
  return telegramApi("sendMessage", body);
}

export async function answerTelegramCallbackQuery(
  callbackQueryId: string,
  options?: { text?: string; showAlert?: boolean },
): Promise<TelegramApiResult> {
  const body: Record<string, unknown> = {
    callback_query_id: callbackQueryId,
  };
  const text = options?.text?.trim();
  if (text) body.text = text.slice(0, 200);
  if (options?.showAlert === true) body.show_alert = true;
  return telegramApi("answerCallbackQuery", body);
}

/**
 * Update or clear inline keyboard on an existing message.
 * Pass `replyMarkup: null` (or empty keyboard) to remove buttons.
 */
export async function editTelegramMessageReplyMarkup(
  chatId: string,
  messageId: number,
  replyMarkup: TelegramReplyMarkup | null,
): Promise<TelegramApiResult> {
  return telegramApi("editMessageReplyMarkup", {
    chat_id: chatId,
    message_id: messageId,
    reply_markup: replyMarkup ?? { inline_keyboard: [] },
  });
}

/**
 * Replace message text (and optional inline keyboard) after cashier status actions.
 * Treats Telegram "message is not modified" as success (idempotent replay).
 */
export async function editTelegramMessageText(
  chatId: string,
  messageId: number,
  text: string,
  options?: { replyMarkup?: TelegramReplyMarkup | null },
): Promise<TelegramApiResult> {
  const body: Record<string, unknown> = {
    chat_id: chatId,
    message_id: messageId,
    text,
    disable_web_page_preview: true,
  };
  if (options && "replyMarkup" in options) {
    body.reply_markup = options.replyMarkup ?? { inline_keyboard: [] };
  }
  const result = await telegramApi("editMessageText", body);
  if (
    !result.ok &&
    result.description &&
    /message is not modified/i.test(result.description)
  ) {
    return { ok: true };
  }
  return result;
}

async function telegramApi(method: string, body: Record<string, unknown>): Promise<TelegramApiResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return {
      ok: false,
      status: "config",
      retryable: true,
      description: "bot token missing",
    };
  }

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TELEGRAM_API_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: "network", retryable: true, description: "network error" };
  }

  let payload: { ok?: unknown; error_code?: unknown; description?: unknown } | null = null;
  try {
    payload = (await response.json()) as {
      ok?: unknown;
      error_code?: unknown;
      description?: unknown;
    };
  } catch {
    payload = null;
  }

  const description = typeof payload?.description === "string" ? payload.description.trim() : "";
  const errorCode =
    typeof payload?.error_code === "number" ? payload.error_code : response.status;

  if (!response.ok) {
    return {
      ok: false,
      status: "http",
      retryable: isRetryableTelegramError(errorCode, description),
      code: errorCode,
      description: sanitizeTelegramError(description),
    };
  }

  if (payload?.ok !== true) {
    return {
      ok: false,
      status: "telegram",
      retryable: isRetryableTelegramError(errorCode, description),
      code: errorCode,
      description: sanitizeTelegramError(description),
    };
  }

  return { ok: true };
}

function isRetryableTelegramError(code: number, description: string) {
  if (RETRYABLE_HTTP.has(code)) return true;
  const text = description.toLowerCase();
  if (!text) return false;
  if (/retry after|too many requests|timeout|temporarily|flood/i.test(text)) return true;
  if (/bot was blocked|chat not found|user is deactivated|forbidden|chat_id is empty|unauthorized/i.test(text)) {
    return false;
  }
  // "message is not modified" on edit — not retryable noise.
  if (/message is not modified/i.test(text)) return false;
  return false;
}

/** Keep error text short and free of chat/order PII for outbox last_error. */
function sanitizeTelegramError(description: string) {
  if (!description) return "";
  return description.replace(/\+?\d[\d\s()-]{8,}\d/g, "[phone]").slice(0, 200);
}
