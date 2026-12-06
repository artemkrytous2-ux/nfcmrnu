import { getWebPushPublicKey } from "@/lib/web-push-config";

/**
 * Public VAPID key for PushManager.subscribe.
 * Returns 503 when Web Push is not configured (no invented keys).
 */
export async function GET() {
  const publicKey = getWebPushPublicKey();
  if (!publicKey) {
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
