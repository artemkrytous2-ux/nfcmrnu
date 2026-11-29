const TELEGRAM_API_TIMEOUT_MS = 10_000;

export type TelegramSendMessageResult =
  | { ok: true }
  | { ok: false; status: "config" | "http" | "telegram" | "network" };

/**
 * Server-only Bot API sendMessage.
 * Token stays in ENV; never log request URLs (they embed the token).
 */
export async function sendTelegramMessage(
  chatId: string,
  text: string,
): Promise<TelegramSendMessageResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return { ok: false, status: "config" };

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
    return { ok: false, status: "network" };
  }

  if (!response.ok) return { ok: false, status: "http" };

  let payload: { ok?: unknown } | null = null;
  try {
    payload = (await response.json()) as { ok?: unknown };
  } catch {
    return { ok: false, status: "telegram" };
  }

  if (payload?.ok !== true) return { ok: false, status: "telegram" };
  return { ok: true };
}
