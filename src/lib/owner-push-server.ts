import type { SupabaseClient } from "@supabase/supabase-js";
import { logKassaPush, pushEndpointHost, shortId } from "@/lib/kassa-push-log";
import {
  nudgeKassaOrderPushAfterSubscribe,
  type KassaPushSubscriptionInput,
  type SaveKassaPushResult,
} from "@/lib/kassa-push-server";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { isWebPushConfigured } from "@/lib/web-push-config";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Upsert owner device subscription. owner_user_id + business_id from auth, never client.
 */
export async function saveOwnerOrderPushSubscription(input: {
  ownerUserId: string;
  businessId: string;
  subscription: KassaPushSubscriptionInput;
  userAgent?: string;
}): Promise<SaveKassaPushResult> {
  if (!isWebPushConfigured()) {
    return { ok: false, status: 503, message: "Push-уведомления на сервере ещё не настроены" };
  }
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.businessId)) {
    return { ok: false, status: 400, message: "Некорректный запрос" };
  }

  const endpoint = input.subscription.endpoint.trim();
  const p256dh = input.subscription.keys.p256dh.trim();
  const auth = input.subscription.keys.auth.trim();
  const userAgent = (input.userAgent ?? "").trim().slice(0, 240);
  if (!isValidPushEndpoint(endpoint) || p256dh.length < 8 || auth.length < 8) {
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }
  if (endpoint.length > 2048 || p256dh.length > 512 || auth.length > 512) {
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер временно недоступен" };
  }

  const owned = await assertOwnerBusiness(admin, input.ownerUserId, input.businessId);
  if (!owned) {
    return { ok: false, status: 403, message: "Нет доступа к заведению" };
  }

  const now = new Date().toISOString();
  const { data: existing, error: existingError } = await admin
    .from("owner_order_push_subscriptions")
    .select("id")
    .eq("endpoint", endpoint)
    .maybeSingle();

  if (existingError) {
    if (/does not exist|schema cache|Could not find the table/i.test(existingError.message)) {
      return {
        ok: false,
        status: 503,
        message: "Подписки владельца ещё не включены в базе (миграция 88)",
      };
    }
    return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
  }

  if (existing && typeof existing.id === "string") {
    const { error: updateError } = await admin
      .from("owner_order_push_subscriptions")
      .update({
        owner_user_id: input.ownerUserId,
        business_id: input.businessId,
        p256dh,
        auth,
        user_agent: userAgent,
        updated_at: now,
        last_seen_at: now,
      })
      .eq("id", existing.id);
    if (updateError) {
      return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
    }
  } else {
    const { error: insertError } = await admin.from("owner_order_push_subscriptions").insert({
      owner_user_id: input.ownerUserId,
      business_id: input.businessId,
      endpoint,
      p256dh,
      auth,
      user_agent: userAgent,
      created_at: now,
      updated_at: now,
      last_seen_at: now,
    });
    if (insertError) {
      if (/does not exist|schema cache|Could not find the table/i.test(insertError.message)) {
        return {
          ok: false,
          status: 503,
          message: "Подписки владельца ещё не включены в базе (миграция 88)",
        };
      }
      if (/duplicate|unique|23505/i.test(insertError.message)) {
        const { error: retryError } = await admin
          .from("owner_order_push_subscriptions")
          .update({
            owner_user_id: input.ownerUserId,
            business_id: input.businessId,
            p256dh,
            auth,
            user_agent: userAgent,
            updated_at: now,
            last_seen_at: now,
          })
          .eq("endpoint", endpoint);
        if (retryError) {
          return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
        }
      } else {
        return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
      }
    }
  }

  logKassaPush("owner_subscribe.saved", {
    ownerId: shortId(input.ownerUserId),
    endpointHost: pushEndpointHost(endpoint),
  });
  void nudgeKassaOrderPushAfterSubscribe(admin, input.businessId);
  return { ok: true };
}

export async function deleteOwnerOrderPushSubscription(input: {
  ownerUserId: string;
  endpoint: string;
}): Promise<SaveKassaPushResult> {
  const endpoint = input.endpoint.trim();
  if (!UUID_RE.test(input.ownerUserId) || !isValidPushEndpoint(endpoint)) {
    return { ok: false, status: 400, message: "Некорректный запрос" };
  }
  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер временно недоступен" };
  }

  const { error } = await admin
    .from("owner_order_push_subscriptions")
    .delete()
    .eq("endpoint", endpoint)
    .eq("owner_user_id", input.ownerUserId);

  if (error) {
    if (/does not exist|schema cache|Could not find the table/i.test(error.message)) {
      return { ok: true };
    }
    return { ok: false, status: 503, message: "Не удалось удалить подписку" };
  }
  return { ok: true };
}

export async function ownerPushEndpointActive(input: {
  ownerUserId: string;
  businessId: string;
  endpoint: string;
}): Promise<boolean | null> {
  const admin = createServiceRoleClient();
  if (!admin) return null;
  const { data, error } = await admin
    .from("owner_order_push_subscriptions")
    .select("id")
    .eq("endpoint", input.endpoint)
    .eq("owner_user_id", input.ownerUserId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (error) {
    if (/does not exist|schema cache|Could not find the table/i.test(error.message)) {
      return false;
    }
    return null;
  }
  return Boolean(data && typeof data.id === "string");
}

async function assertOwnerBusiness(
  admin: SupabaseClient,
  ownerUserId: string,
  businessId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("businesses")
    .select("id")
    .eq("id", businessId)
    .eq("owner_id", ownerUserId)
    .maybeSingle();
  return !error && Boolean(data?.id);
}
