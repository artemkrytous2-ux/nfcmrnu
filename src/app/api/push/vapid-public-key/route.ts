import { getWebPushPublicKey } from "@/lib/web-push-config";
import { logGuestPush } from "@/lib/guest-push-log";

/**
 * Public VAPID key for PushManager.subscribe.
 * Returns 503 when Web Push is not configured (no invented keys).
 */
export async function GET() {
  const publicKey = getWebPushPublicKey();
  if (!publicKey) {
    logGuestPush("api.vapid_unavailable");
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
