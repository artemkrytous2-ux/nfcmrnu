import {
  isSubscriptionPeriodActive,
  loadBusinessSubscriptionSummary,
  syncBusinessArchivedFlag,
} from "@/lib/subscription-lifecycle";
import type { SupabaseClient } from "@supabase/supabase-js";

export type BusinessCoverageSnapshot = {
  requiresEnforcement: boolean;
  coverageActive: boolean;
  isArchived: boolean;
  summary: Awaited<ReturnType<typeof loadBusinessSubscriptionSummary>>;
};

/**
 * Expire time-ended active rows, then sync archive only for enforced businesses
 * (trial grant or any subscription history). Legacy active without subscriptions stay as-is.
 */
export async function syncBusinessCoverageState(
  admin: SupabaseClient,
  businessId: string,
): Promise<BusinessCoverageSnapshot> {
  const viaRpc = await admin.rpc("sync_business_subscription_coverage", {
    p_business_id: businessId,
  });

  if (!viaRpc.error && viaRpc.data && typeof viaRpc.data === "object") {
    const row = viaRpc.data as Record<string, unknown>;
    const summary = await loadBusinessSubscriptionSummary(admin, businessId);
    return {
      requiresEnforcement: row.requires_enforcement === true,
      coverageActive: row.coverage_active === true,
      isArchived: row.is_archived === true,
      summary,
    };
  }

  // Fallback без миграции 79: мягкое поведение, без архивации legacy.
  await expireStaleSubscriptionsFallback(admin, businessId);
  const requiresEnforcement = await businessRequiresEnforcementFallback(admin, businessId);
  const summary = await loadBusinessSubscriptionSummary(admin, businessId);
  const coverageActive = isSubscriptionPeriodActive(summary);

  let isArchived = false;
  if (requiresEnforcement) {
    const synced = await syncBusinessArchivedFlag(admin, businessId, coverageActive);
    if (synced.ok) {
      const { data } = await admin
        .from("businesses")
        .select("is_archived")
        .eq("id", businessId)
        .maybeSingle();
      isArchived = data?.is_archived === true;
    }
  } else {
    const { data } = await admin
      .from("businesses")
      .select("is_archived")
      .eq("id", businessId)
      .maybeSingle();
    isArchived = data?.is_archived === true;
  }

  return { requiresEnforcement, coverageActive, isArchived, summary };
}

/** Soft gate: deny paid guest/ops only when enforcement applies and coverage is dead. */
export function shouldBlockPaidAccess(snapshot: BusinessCoverageSnapshot): boolean {
  return snapshot.requiresEnforcement && !snapshot.coverageActive;
}

export async function expireStaleSubscriptions(
  admin: SupabaseClient,
  businessId: string,
): Promise<void> {
  const { error } = await admin.rpc("expire_business_subscriptions", {
    p_business_id: businessId,
  });
  if (!error) return;
  await expireStaleSubscriptionsFallback(admin, businessId);
}

async function expireStaleSubscriptionsFallback(admin: SupabaseClient, businessId: string) {
  const nowIso = new Date().toISOString();
  await admin
    .from("business_subscriptions")
    .update({ status: "expired" })
    .eq("business_id", businessId)
    .eq("status", "active")
    .lte("ends_at", nowIso);
}

async function businessRequiresEnforcementFallback(admin: SupabaseClient, businessId: string) {
  const grant = await admin
    .from("business_trial_grants")
    .select("business_id")
    .eq("business_id", businessId)
    .maybeSingle();
  if (!grant.error && grant.data?.business_id) return true;

  const sub = await admin
    .from("business_subscriptions")
    .select("id")
    .eq("business_id", businessId)
    .limit(1)
    .maybeSingle();
  return Boolean(!sub.error && sub.data?.id);
}

export async function hasTrialGrant(admin: SupabaseClient, businessId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("business_trial_grants")
    .select("business_id")
    .eq("business_id", businessId)
    .maybeSingle();
  if (error) {
    // Таблица ещё не применена — fallback по plan_code.
    const trial = await admin
      .from("business_subscriptions")
      .select("id")
      .eq("business_id", businessId)
      .eq("plan_code", "trial_14")
      .maybeSingle();
    return Boolean(trial.data?.id);
  }
  return Boolean(data?.business_id);
}
