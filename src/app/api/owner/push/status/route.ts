import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { resolveOwnerBusinessId } from "@/lib/owner-new-orders-server";
import { ownerPushEndpointActive } from "@/lib/owner-push-server";

/** GET /api/owner/push/status?endpoint= */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const businessId = await resolveOwnerBusinessId(access.supabase, access.user.id);
  if (!businessId) {
    return Response.json(
      { ok: false, status: "missing", message: "Заведение не найдено" },
      { status: 404 },
    );
  }

  const url = new URL(request.url);
  const endpoint = (url.searchParams.get("endpoint") || "").trim();
  if (endpoint.length < 10 || endpoint.length > 2048 || !endpoint.startsWith("https://")) {
    return Response.json(
      { ok: false, status: "invalid", message: "Некорректная подписка" },
      { status: 400 },
    );
  }

  const active = await ownerPushEndpointActive({
    ownerUserId: access.user.id,
    businessId,
    endpoint,
  });

  if (active === null) {
    return Response.json(
      { ok: false, status: "error", message: "Не удалось проверить подписку" },
      { status: 503 },
    );
  }

  return Response.json({ ok: true, active });
}
