const TELEGRAM_API_TIMEOUT_MS = 10_000;
const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);

export type TelegramSendMessageResult =
  | { ok: true }
  | {
      ok: false;
      status: "config" | "http" | "telegram" | "network";
      retryable: boolean;
      code?: number;
      description?: string;
    };

/**
 * Server-only Bot API sendMessage.
 * Token stays in ENV; never log request URLs (they embed the token).
 */
export async function sendTelegramMessage(
  chatId: string,
  text: string,
): Promise<TelegramSendMessageResult> {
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
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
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
  return false;
}

/** Keep error text short and free of chat/order PII for outbox last_error. */
function sanitizeTelegramError(description: string) {
  if (!description) return "";
  return description.replace(/\+?\d[\d\s()-]{8,}\d/g, "[phone]").slice(0, 200);
}
