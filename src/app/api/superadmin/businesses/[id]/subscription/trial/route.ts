import { syncBusinessCoverageState } from "@/lib/business-coverage";
import {
  startBusinessTrial,
  subscriptionStatusLabel,
} from "@/lib/subscription-lifecycle";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { requireSuperadmin, superadminDenied } from "@/lib/superadmin-server";

type Context = { params: Promise<{ id: string }> };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Superadmin-only: выдать trial_14 (один раз на заведение).
 * Владелец в кабинете trial не видит — метка только в /superadmin.
 */
export async function POST(request: Request, context: Context) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);

  const { id } = await context.params;
  if (!uuidPattern.test(id)) {
    return Response.json({ ok: false, status: "invalid", message: "Заведение не найдено" }, { status: 404 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен" },
      { status: 503 },
    );
  }

  const { data: userData } = await access.supabase.auth.getUser();
  const result = await startBusinessTrial({
    admin,
    businessId: id,
    actorUserId: userData.user?.id ?? null,
  });

  if (!result.ok) {
    const http =
      result.status === "already_used" || result.status === "active_paid" || result.status === "conflict"
        ? 409
        : result.status === "blocked"
          ? 403
          : result.status === "missing" || result.status === "invalid"
            ? 400
            : 500;
    return Response.json(
      { ok: false, status: result.status, message: result.message },
      { status: http },
    );
  }

  await syncBusinessCoverageState(admin, id);

  return Response.json({
    ok: true,
    alreadyApplied: result.alreadyApplied,
    subscription: {
      subscriptionId: result.subscriptionId,
      planCode: result.planCode,
      startsAt: result.startsAt,
      endsAt: result.endsAt,
      status: result.status,
      daysRemaining: result.daysRemaining,
      statusLabel: subscriptionStatusLabel(result.status, result.endsAt, result.planCode),
      source: result.source,
    },
    eventId: result.eventId,
  });
}
