import { getWebPushPublicKey } from "@/lib/web-push-config";
import { logKassaPush } from "@/lib/kassa-push-log";
import {
  requireKassaCashierRequest,
} from "@/lib/kassa-orders-server";

/**
 * Public VAPID key for KASSA PushManager.subscribe.
 * Auth required — only active cashiers should subscribe.
 * Reuses shared VAPID_* (same application server as guest push).
 */
export async function GET(request: Request) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

  const publicKey = getWebPushPublicKey();
  if (!publicKey) {
    logKassaPush("api.vapid_unavailable");
    return Response.json(
      { ok: false, message: "Push-уведомления не настроены" },
      { status: 503 },
    );
  }
  return Response.json({ ok: true, publicKey });
}

export async function POST() {
  return Response.json({ ok: false, message: "Method not allowed" }, { status: 405 });
}
