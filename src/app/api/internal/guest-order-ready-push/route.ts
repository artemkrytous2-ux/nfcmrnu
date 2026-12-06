import { timingSafeEqual } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { processGuestOrderReadyPushRetries } from "@/lib/guest-order-push";

/**
 * Backup/retry worker for guest order-ready Web Push.
 * Same auth pattern as Telegram outbox cron.
 * Auth: Bearer or X-NFCMENU-Cron-Secret matching GUEST_ORDER_READY_PUSH_CRON_SECRET.
 * Never logs endpoints, keys, or order PII.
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
    const result = await processGuestOrderReadyPushRetries(admin, { limit });
    return Response.json({ ok: true, ...result });
  } catch {
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}

function verifyCronSecret(request: Request) {
  const expected = process.env.GUEST_ORDER_READY_PUSH_CRON_SECRET?.trim() ?? "";
  if (!expected) return false;

  const headerSecret = request.headers.get("x-nfcmenu-cron-secret")?.trim() ?? "";
  const auth = request.headers.get("authorization")?.trim() ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";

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
