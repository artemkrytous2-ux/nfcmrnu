import { syncBusinessCoverageState } from "@/lib/business-coverage";
import {
  isSubscriptionPeriodActive,
  isTrialPlanCode,
  loadBusinessSubscriptionSummary,
  subscriptionStatusLabel,
} from "@/lib/subscription-lifecycle";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";

/**
 * Owner cabinet: current subscription snapshot (server clock via ends_at).
 * Syncs expire/archive first so trial days match enforcement.
 */
export async function GET(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json({ ok: false, status: "error" }, { status: 503 });
  }

  const { data: business, error } = await admin
    .from("businesses")
    .select("id, is_archived")
    .eq("owner_id", access.user.id)
    .maybeSingle();

  if (error) {
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
  if (!business?.id) {
    return Response.json({ ok: true, businessId: null, subscription: null, trialActive: false });
  }

  await syncBusinessCoverageState(admin, business.id);
  const summary = await loadBusinessSubscriptionSummary(admin, business.id);
  if (!summary) {
    return Response.json({
      ok: true,
      businessId: business.id,
      subscription: null,
      trialActive: false,
    });
  }

  const trialActive =
    isTrialPlanCode(summary.planCode) &&
    isSubscriptionPeriodActive(summary) &&
    summary.daysRemaining > 0 &&
    business.is_archived !== true;

  return Response.json({
    ok: true,
    businessId: business.id,
    trialActive,
    subscription: {
      planCode: summary.planCode,
      status: summary.status,
      startsAt: summary.startsAt,
      endsAt: summary.endsAt,
      daysRemaining: summary.daysRemaining,
      statusLabel: subscriptionStatusLabel(summary.status, summary.endsAt, summary.planCode),
    },
  });
}
