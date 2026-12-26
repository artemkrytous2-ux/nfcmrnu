/**
 * Owner cabinet helpers for venue marketing Web Push campaigns (migration 83).
 * business_id is resolved inside RPCs from owner_user_id — never from the client.
 */

import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { logGuestPush } from "@/lib/guest-push-log";
import {
  hasVenueMarketingPushCronSecret,
  kickVenueMarketingPushWorker,
  kickVenueMarketingPushWorkerRequest,
} from "@/lib/venue-marketing-push-server";

export type VenuePushQuota = {
  businessId: string;
  limit: number;
  used: number;
  remaining: number;
  windowDays: number;
  nextAvailableAt: string | null;
  activeRecipients: number;
  pushRecipients: number;
  telegramRecipients: number;
};

export type VenuePushCampaignCreated = {
  alreadyExists: boolean;
  campaignId: string;
  businessId: string;
  status: string;
  recipientsTotal: number;
  pushRecipients: number;
  telegramRecipients: number;
  createdAt: string | null;
  body?: string;
  usedAfter?: number;
  remainingAfter?: number;
};

export type OwnerVenuePushResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: string; message: string; httpStatus: number };

type RpcJson = Record<string, unknown>;

/**
 * Quota + active marketing subscribers for the authenticated owner.
 */
export async function getOwnerVenuePushQuota(
  ownerUserId: string,
): Promise<OwnerVenuePushResult<VenuePushQuota>> {
  if (!ownerUserId) {
    return fail("invalid", "Не указан владелец", 400);
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return fail("error", "Сервер временно недоступен", 503);
  }

  const { data, error } = await admin.rpc("get_business_push_campaign_quota", {
    p_owner_user_id: ownerUserId,
  });

  if (error) {
    logGuestPush("venue.owner.quota_rpc_error", {
      code: error.code ?? "",
      message: error.message.slice(0, 120),
    });
    if (/does not exist|schema cache|Could not find/i.test(error.message)) {
      return fail("unavailable", "Маркетинговые рассылки временно недоступны", 503);
    }
    return fail("error", "Не удалось получить квоту", 503);
  }

  const row = asRpcObject(data);
  if (!row || row.ok !== true) {
    return mapRpcFailure(row, "Не удалось получить квоту");
  }

  const businessId = typeof row.business_id === "string" ? row.business_id : "";
  if (!businessId) {
    return fail("missing", "Заведение не найдено", 404);
  }

  return {
    ok: true,
    data: {
      businessId,
      limit: asNonNegInt(row.limit, 3),
      used: asNonNegInt(row.used, 0),
      remaining: asNonNegInt(row.remaining, 0),
      windowDays: asNonNegInt(row.window_days, 7),
      nextAvailableAt:
        typeof row.next_available_at === "string" ? row.next_available_at : null,
      activeRecipients: asNonNegInt(row.active_recipients, 0),
      pushRecipients: asNonNegInt(row.push_recipients, asNonNegInt(row.active_recipients, 0)),
      telegramRecipients: asNonNegInt(row.telegram_recipients, 0),
    },
  };
}

/**
 * Create a marketing campaign (atomic quota + deliveries snapshot inside RPC 83).
 */
export async function createOwnerVenuePushCampaign(input: {
  ownerUserId: string;
  body: string;
  idempotencyKey: string;
}): Promise<OwnerVenuePushResult<VenuePushCampaignCreated>> {
  const ownerUserId = input.ownerUserId.trim();
  const body = input.body.trim();
  const idempotencyKey = input.idempotencyKey.trim();

  if (!ownerUserId) {
    return fail("invalid", "Не указан владелец", 400);
  }
  if (!body || body.length > 180) {
    return fail("invalid", "Текст уведомления: от 1 до 180 символов", 400);
  }
  if (idempotencyKey.length < 8 || idempotencyKey.length > 80) {
    return fail("invalid", "Требуется ключ идемпотентности (8–80 символов)", 400);
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return fail("error", "Сервер временно недоступен", 503);
  }

  const { data, error } = await admin.rpc("create_business_push_campaign", {
    p_owner_user_id: ownerUserId,
    p_body: body,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    logGuestPush("venue.owner.create_rpc_error", {
      code: error.code ?? "",
      message: error.message.slice(0, 120),
    });
    if (/does not exist|schema cache|Could not find/i.test(error.message)) {
      return fail("unavailable", "Маркетинговые рассылки временно недоступны", 503);
    }
    return fail("error", "Не удалось создать рассылку", 503);
  }

  const row = asRpcObject(data);
  if (!row || row.ok !== true) {
    return mapRpcFailure(row, "Не удалось создать рассылку");
  }

  const campaignId = typeof row.campaign_id === "string" ? row.campaign_id : "";
  const businessId = typeof row.business_id === "string" ? row.business_id : "";
  if (!campaignId || !businessId) {
    return fail("error", "Некорректный ответ при создании рассылки", 503);
  }

  return {
    ok: true,
    data: {
      alreadyExists: row.already_exists === true,
      campaignId,
      businessId,
      status: typeof row.status === "string" ? row.status : "queued",
      recipientsTotal: asNonNegInt(row.recipients_total, 0),
      pushRecipients: asNonNegInt(row.push_recipients, 0),
      telegramRecipients: asNonNegInt(row.telegram_recipients, 0),
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      body: typeof row.body === "string" ? row.body : undefined,
      usedAfter:
        typeof row.used_after === "number" ? asNonNegInt(row.used_after, 0) : undefined,
      remainingAfter:
        typeof row.remaining_after === "number"
          ? asNonNegInt(row.remaining_after, 0)
          : undefined,
    },
  };
}

export {
  kickVenueMarketingPushWorker,
  kickVenueMarketingPushWorkerRequest,
  hasVenueMarketingPushCronSecret,
};

/**
 * Dispatch outbox after campaign create (non-blocking). Never undoes create.
 * Returns whether the kick was armed; does not wait for sends to finish.
 */
export function startVenueMarketingPushAfterCreate(): {
  started: boolean;
  reason?: string;
  message?: string;
} {
  if (!hasVenueMarketingPushCronSecret()) {
    logGuestPush("venue.owner.kick_missing_secret");
    return {
      started: false,
      reason: "missing_secret",
      message:
        "Не задан VENUE_MARKETING_PUSH_CRON_SECRET — рассылка создана, но автоотправка не запущена.",
    };
  }

  // Fire-and-forget with internal retries — owner HTTP must not wait for the batch.
  kickVenueMarketingPushWorker();
  return { started: true };
}

function mapRpcFailure(
  row: RpcJson | null,
  fallback: string,
): OwnerVenuePushResult<never> {
  const status = typeof row?.status === "string" ? row.status : "error";
  const message =
    typeof row?.message === "string" && row.message.trim()
      ? row.message.trim()
      : fallback;

  switch (status) {
    case "invalid":
      return fail(status, message, 400);
    case "missing":
      return fail(status, message, 404);
    case "forbidden":
      return fail(status, message, 403);
    case "blocked":
    case "archived":
      return fail(status, message, 403);
    case "rate_limited":
      return fail(status, message, 429);
    case "no_recipients":
      return fail(status, message, 409);
    case "conflict":
      return fail(status, message, 409);
    case "unavailable":
      return fail(status, message, 503);
    default:
      return fail(status || "error", message, 503);
  }
}

function fail(
  status: string,
  message: string,
  httpStatus: number,
): OwnerVenuePushResult<never> {
  return { ok: false, status, message, httpStatus };
}

function asRpcObject(data: unknown): RpcJson | null {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== "object") return null;
  return raw as RpcJson;
}

function asNonNegInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value));
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.floor(parsed));
  }
  return fallback;
}
