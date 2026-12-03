import { timingSafeEqual } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { processTelegramOrderNotificationJobs } from "@/lib/telegram-order-notifications";

/**
 * Outbox worker for Telegram order notifications.
 * Triggered by: (1) pg_net kick right after enqueue, (2) backup Cron every 5 minutes.
 * Auth: Bearer or X-NFCMENU-Cron-Secret matching TELEGRAM_ORDER_NOTIFY_CRON_SECRET.
 * Never logs order PII or Bot API URLs.
 */
export async function POST(request: Request) {
  if (!verifyCronSecret(request)) {
    return Response.json({ ok: false }, { status: 401 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json({ ok: false, status: "config" }, { status: 503 });
  }

  let limit: number | undefined;
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const body = (await request.json()) as { limit?: unknown };
      if (typeof body.limit === "number") limit = body.limit;
    } catch {
      // empty body is fine
    }
  }

  try {
    const result = await processTelegramOrderNotificationJobs(admin, { limit });
    return Response.json({ ok: true, ...result });
  } catch {
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({ ok: false }, { status: 405 });
}

function verifyCronSecret(request: Request) {
  const expected = process.env.TELEGRAM_ORDER_NOTIFY_CRON_SECRET?.trim() ?? "";
  if (!expected) return false;

  const headerSecret = request.headers.get("x-nfcmenu-cron-secret")?.trim() ?? "";
  const auth = request.headers.get("authorization")?.trim() ?? "";
  const bearer =
    auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";

  return safeEqual(expected, headerSecret) || safeEqual(expected, bearer);
}

function safeEqual(expected: string, provided: string) {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
