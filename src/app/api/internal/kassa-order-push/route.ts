import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  processKassaOrderPushJobs,
  verifyKassaOrderPushCronSecret,
} from "@/lib/kassa-push-server";

/**
 * Outbox worker for KASSA «новый заказ» Web Push.
 * Triggered by: (1) pg_net kick after enqueue, (2) backup Cron.
 * Auth: Bearer / X-NFCMENU-Cron-Secret = KASSA_ORDER_PUSH_CRON_SECRET
 * (NOT cashier JWT, NOT TELEGRAM_ORDER_NOTIFY_CRON_SECRET).
 */
export async function POST(request: Request) {
  if (!verifyKassaOrderPushCronSecret(request)) {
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
    const result = await processKassaOrderPushJobs(admin, { limit });
    return Response.json({ ok: true, ...result });
  } catch {
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({ ok: false }, { status: 405 });
}
