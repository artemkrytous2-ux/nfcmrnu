import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  handleTelegramWebhookUpdate,
  verifyTelegramWebhookSecret,
} from "@/lib/telegram-webhook";

/**
 * Telegram Bot API webhook for venue linking (/start with one-time payload).
 * Authenticated via X-Telegram-Bot-Api-Secret-Token only — no owner Bearer.
 */
export async function POST(request: Request) {
  const secretHeader = request.headers.get("x-telegram-bot-api-secret-token");
  if (!verifyTelegramWebhookSecret(secretHeader)) {
    return Response.json({ ok: false }, { status: 401 });
  }

  let update: unknown;
  try {
    update = await request.json();
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }

  // Do not log `update` (may contain payload / PII).

  const admin = createServiceRoleClient();
  if (!admin) {
    // Authenticated as Telegram, but we cannot complete linking.
    // 503 may cause retries — acceptable until SERVICE_ROLE is configured.
    return Response.json({ ok: false }, { status: 503 });
  }

  const result = await handleTelegramWebhookUpdate(update, admin);
  return Response.json(result.body, { status: result.httpStatus });
}

export async function GET() {
  return Response.json({ ok: false }, { status: 405 });
}
