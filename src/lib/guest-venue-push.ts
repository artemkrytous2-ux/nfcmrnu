/**
 * Server helpers for guest venue marketing Web Push (migration 83).
 * Isolated from guest order-ready (72) and cashier push (77).
 * business_id is resolved from slug on the server — never from the client.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { isWebPushConfigured } from "@/lib/web-push-config";
import { logGuestPush, pushEndpointHost } from "@/lib/guest-push-log";

export type GuestVenuePushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type GuestVenuePushResult =
  | { ok: true; subscriptionId?: string | null }
  | { ok: false; status: number; message: string };

type RpcJson = {
  ok?: unknown;
  status?: unknown;
  message?: unknown;
  subscription_id?: unknown;
};

/**
 * Upsert marketing consent for this venue (guest_venue_push_subscriptions via RPC).
 */
export async function saveGuestVenuePushSubscription(input: {
  slug: string;
  subscription: GuestVenuePushSubscriptionInput;
}): Promise<GuestVenuePushResult> {
  if (!isWebPushConfigured()) {
    logGuestPush("venue.save.vapid_missing", { slugLen: input.slug.trim().length });
    return {
      ok: false,
      status: 503,
      message: "Push-уведомления на сервере ещё не настроены",
    };
  }

  const slug = input.slug.trim().toLowerCase();
  const endpoint = input.subscription.endpoint.trim();
  const p256dh = input.subscription.keys.p256dh.trim();
  const auth = input.subscription.keys.auth.trim();

  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }
  if (!isValidPushEndpoint(endpoint) || p256dh.length < 8 || auth.length < 8) {
    logGuestPush("venue.save.subscription_invalid", {
      endpointHost: pushEndpointHost(endpoint),
    });
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }
  if (endpoint.length > 2048 || p256dh.length > 512 || auth.length > 512) {
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер временно недоступен" };
  }

  const business = await loadBusinessBySlug(admin, slug);
  if (!business.ok) return business;

  const { data, error } = await admin.rpc("upsert_guest_venue_push_subscription", {
    p_business_id: business.id,
    p_menu_slug: slug,
    p_endpoint: endpoint,
    p_p256dh: p256dh,
    p_auth: auth,
  });

  if (error) {
    logGuestPush("venue.save.rpc_error", {
      code: error.code ?? "",
      message: error.message.slice(0, 120),
    });
    if (/does not exist|schema cache|Could not find/i.test(error.message)) {
      return {
        ok: false,
        status: 503,
        message: "Маркетинговые уведомления временно недоступны",
      };
    }
    return { ok: false, status: 503, message: "Не удалось сохранить подписку" };
  }

  const parsed = parseRpcJson(data);
  if (!parsed.ok) {
    return mapRpcFailure(parsed.status, parsed.message, "Не удалось сохранить подписку");
  }

  logGuestPush("venue.save.ok", {
    endpointHost: pushEndpointHost(endpoint),
    slugLen: slug.length,
  });

  return {
    ok: true,
    subscriptionId: typeof parsed.subscriptionId === "string" ? parsed.subscriptionId : null,
  };
}

/**
 * Soft-unsubscribe marketing consent for this venue (unsubscribed_at). No DELETE.
 */
export async function unsubscribeGuestVenuePushSubscription(input: {
  slug: string;
  endpoint: string;
}): Promise<GuestVenuePushResult> {
  const slug = input.slug.trim().toLowerCase();
  const endpoint = input.endpoint.trim();

  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }
  if (!isValidPushEndpoint(endpoint) || endpoint.length > 2048) {
    return { ok: false, status: 400, message: "Некорректная подписка" };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер временно недоступен" };
  }

  const business = await loadBusinessBySlug(admin, slug);
  if (!business.ok) return business;

  const { data, error } = await admin.rpc("unsubscribe_guest_venue_push_subscription", {
    p_business_id: business.id,
    p_endpoint: endpoint,
  });

  if (error) {
    logGuestPush("venue.unsub.rpc_error", {
      code: error.code ?? "",
      message: error.message.slice(0, 120),
    });
    if (/does not exist|schema cache|Could not find/i.test(error.message)) {
      return {
        ok: false,
        status: 503,
        message: "Маркетинговые уведомления временно недоступны",
      };
    }
    return { ok: false, status: 503, message: "Не удалось отписать устройство" };
  }

  const parsed = parseRpcJson(data);
  if (!parsed.ok) {
    return mapRpcFailure(parsed.status, parsed.message, "Не удалось отписать устройство");
  }

  logGuestPush("venue.unsub.ok", {
    endpointHost: pushEndpointHost(endpoint),
    slugLen: slug.length,
  });

  return {
    ok: true,
    subscriptionId: typeof parsed.subscriptionId === "string" ? parsed.subscriptionId : null,
  };
}

async function loadBusinessBySlug(
  admin: SupabaseClient,
  slug: string,
): Promise<
  | { ok: true; id: string }
  | { ok: false; status: number; message: string }
> {
  const { data, error } = await admin
    .from("businesses")
    .select("id, slug, is_blocked, is_archived")
    .eq("slug", slug)
    .maybeSingle();

  if (error) {
    logGuestPush("venue.business_lookup_error", {
      message: error.message.slice(0, 120),
    });
    return { ok: false, status: 503, message: "Не удалось проверить заведение" };
  }

  const id = typeof data?.id === "string" ? data.id : "";
  if (!id) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }

  const rowSlug =
    typeof data?.slug === "string" ? data.slug.trim().toLowerCase() : "";
  if (rowSlug !== slug) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }

  if (data?.is_blocked === true || data?.is_archived === true) {
    return { ok: false, status: 503, message: "Заведение недоступно" };
  }

  return { ok: true, id };
}

function parseRpcJson(data: unknown): {
  ok: boolean;
  status: string;
  message: string;
  subscriptionId: string | null;
} {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== "object") {
    return { ok: false, status: "error", message: "", subscriptionId: null };
  }
  const row = raw as RpcJson;
  const ok = row.ok === true;
  const status = typeof row.status === "string" ? row.status : "";
  const message = typeof row.message === "string" ? row.message.trim() : "";
  const subscriptionId =
    typeof row.subscription_id === "string" ? row.subscription_id : null;
  return { ok, status, message, subscriptionId };
}

function mapRpcFailure(
  status: string,
  message: string,
  fallback: string,
): Extract<GuestVenuePushResult, { ok: false }> {
  const text = message || fallback;
  if (status === "invalid") return { ok: false, status: 400, message: text };
  if (status === "missing") return { ok: false, status: 404, message: text };
  if (status === "unavailable") return { ok: false, status: 503, message: text };
  return { ok: false, status: 503, message: text };
}

function isValidPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}
