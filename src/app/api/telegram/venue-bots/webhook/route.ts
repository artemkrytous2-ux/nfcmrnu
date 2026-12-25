import { handleVenueTelegramWebhook } from "@/lib/venue-telegram-bot";

/**
 * Guest venue bots only. Staff bot stays on /api/telegram/webhook.
 * Authenticated by the per-venue webhook secret header.
 */
export async function POST(request: Request) {
  const accepted = await handleVenueTelegramWebhook(request);
  if (!accepted) return Response.json({ ok: false }, { status: 401 });
  return Response.json({ ok: true });
}

export async function GET() {
  return Response.json({ ok: false }, { status: 405 });
}
