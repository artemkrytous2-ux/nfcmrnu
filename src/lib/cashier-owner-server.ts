import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cashierInviteUrl,
  createCashierInviteTokenMaterial,
  normalizeCashierDisplayName,
  normalizeCashierLogin,
} from "@/lib/cashier-auth";

export type OwnerCashierListItem = {
  id: string;
  login: string;
  displayName: string;
  active: boolean;
  createdAt: string;
  disabledAt: string | null;
};

export type OwnerCashierInviteListItem = {
  id: string;
  login: string;
  displayName: string;
  status: "pending" | "expired" | "used";
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
};

type CashierRow = {
  id: string;
  login: string;
  display_name: string;
  active: boolean;
  created_at: string;
  disabled_at: string | null;
  auth_user_id: string;
  business_id: string;
};

type InviteRow = {
  id: string;
  login: string;
  display_name: string;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
};

/** List cashiers for one venue. Never returns auth emails, hashes, or tokens. */
export async function listOwnerCashiers(
  supabase: SupabaseClient,
  businessId: string,
): Promise<{ ok: true; cashiers: OwnerCashierListItem[] } | { ok: false; status: string; message: string }> {
  const { data, error } = await supabase
    .from("cashier_accounts")
    .select("id, login, display_name, active, created_at, disabled_at")
    .eq("business_id", businessId)
    .order("created_at", { ascending: false });

  if (error) {
    if (isMissingRelation(error.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Кассиры КАССА недоступны: нужна миграция 75",
      };
    }
    return { ok: false, status: "error", message: "Не удалось загрузить кассиров" };
  }

  const cashiers = (Array.isArray(data) ? data : [])
    .filter(isCashierPublicRow)
    .map((row) => ({
      id: row.id,
      login: row.login,
      displayName: row.display_name,
      active: row.active === true,
      createdAt: row.created_at,
      disabledAt: typeof row.disabled_at === "string" ? row.disabled_at : null,
    }));

  return { ok: true, cashiers };
}

/** List invites for one venue (no token_hash). */
export async function listOwnerCashierInvites(
  supabase: SupabaseClient,
  businessId: string,
  nowMs: number = Date.now(),
): Promise<
  { ok: true; invites: OwnerCashierInviteListItem[] } | { ok: false; status: string; message: string }
> {
  const { data, error } = await supabase
    .from("cashier_invites")
    .select("id, login, display_name, created_at, expires_at, consumed_at")
    .eq("business_id", businessId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    if (isMissingRelation(error.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Приглашения кассиров недоступны: нужна миграция 75",
      };
    }
    return { ok: false, status: "error", message: "Не удалось загрузить приглашения" };
  }

  const invites = (Array.isArray(data) ? data : [])
    .filter(isInvitePublicRow)
    .map((row) => {
      const expiresAtMs = Date.parse(row.expires_at);
      const consumed = row.consumed_at != null;
      const expired = !consumed && Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
      const status: OwnerCashierInviteListItem["status"] = consumed
        ? "used"
        : expired
          ? "expired"
          : "pending";
      return {
        id: row.id,
        login: row.login,
        displayName: row.display_name,
        status,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        consumedAt: typeof row.consumed_at === "string" ? row.consumed_at : null,
      };
    });

  return { ok: true, invites };
}

export type CreateCashierInviteResult =
  | {
      ok: true;
      inviteId: string;
      login: string;
      displayName: string;
      inviteUrl: string;
      expiresAt: string;
      expiresInSeconds: number;
    }
  | { ok: false; status: string; message: string; httpStatus: number };

/**
 * Create one-time invite. Raw token returned once to caller — never log it.
 * Deletes expired open invites for the same business+login before insert.
 */
export async function createOwnerCashierInvite(args: {
  admin: SupabaseClient;
  businessId: string;
  createdBy: string;
  loginRaw: unknown;
  displayNameRaw: unknown;
  nowMs?: number;
}): Promise<CreateCashierInviteResult> {
  const loginResult = normalizeCashierLogin(args.loginRaw);
  if (!loginResult.ok) {
    return {
      ok: false,
      status: "invalid",
      message: loginInvalidMessage(loginResult.reason),
      httpStatus: 400,
    };
  }
  const nameResult = normalizeCashierDisplayName(args.displayNameRaw);
  if (!nameResult.ok) {
    return {
      ok: false,
      status: "invalid",
      message: "Имя слишком длинное (макс. 80 символов)",
      httpStatus: 400,
    };
  }

  const login = loginResult.login;
  const displayName = nameResult.displayName;
  const nowMs = args.nowMs ?? Date.now();

  const existingAccount = await args.admin
    .from("cashier_accounts")
    .select("id")
    .eq("business_id", args.businessId)
    .eq("login", login)
    .maybeSingle();

  if (existingAccount.error && isMissingRelation(existingAccount.error.message)) {
    return {
      ok: false,
      status: "migration_required",
      message: "Кассиры КАССА недоступны: нужна миграция 75",
      httpStatus: 503,
    };
  }
  if (existingAccount.error) {
    return { ok: false, status: "error", message: "Не удалось проверить логин", httpStatus: 500 };
  }
  if (existingAccount.data?.id) {
    return {
      ok: false,
      status: "conflict",
      message: "Кассир с таким логином уже есть. Отключите его или выберите другой логин.",
      httpStatus: 409,
    };
  }

  // Free the partial unique slot: remove expired unused invites for this login.
  const { error: cleanupError } = await args.admin
    .from("cashier_invites")
    .delete()
    .eq("business_id", args.businessId)
    .eq("login", login)
    .is("consumed_at", null)
    .lte("expires_at", new Date(nowMs).toISOString());

  if (cleanupError && isMissingRelation(cleanupError.message)) {
    return {
      ok: false,
      status: "migration_required",
      message: "Приглашения кассиров недоступны: нужна миграция 75",
      httpStatus: 503,
    };
  }
  if (cleanupError) {
    return {
      ok: false,
      status: "error",
      message: "Не удалось очистить просроченные приглашения",
      httpStatus: 500,
    };
  }

  const { data: openInvite, error: openError } = await args.admin
    .from("cashier_invites")
    .select("id, expires_at")
    .eq("business_id", args.businessId)
    .eq("login", login)
    .is("consumed_at", null)
    .maybeSingle();

  if (openError) {
    return { ok: false, status: "error", message: "Не удалось проверить приглашения", httpStatus: 500 };
  }
  if (openInvite && typeof openInvite.id === "string") {
    const expiresAtMs = Date.parse(String(openInvite.expires_at ?? ""));
    if (Number.isFinite(expiresAtMs) && expiresAtMs > nowMs) {
      return {
        ok: false,
        status: "conflict",
        message:
          "Для этого логина уже есть действующее приглашение. Дождитесь активации или истечения срока (48 часов).",
        httpStatus: 409,
      };
    }
    // Stale open row (clock skew): remove and continue.
    await args.admin.from("cashier_invites").delete().eq("id", openInvite.id);
  }

  const material = createCashierInviteTokenMaterial(nowMs);
  // Do not log material.raw or material.tokenHash.

  const { data: inserted, error: insertError } = await args.admin
    .from("cashier_invites")
    .insert({
      business_id: args.businessId,
      token_hash: material.tokenHash,
      login,
      display_name: displayName,
      created_by: args.createdBy,
      expires_at: material.expiresAt.toISOString(),
    })
    .select("id, expires_at")
    .maybeSingle();

  if (insertError || !inserted || typeof inserted.id !== "string") {
    if (insertError && /cashier_invites_business_login_open_uidx|unique/i.test(insertError.message)) {
      return {
        ok: false,
        status: "conflict",
        message: "Для этого логина уже есть открытое приглашение",
        httpStatus: 409,
      };
    }
    return { ok: false, status: "error", message: "Не удалось создать приглашение", httpStatus: 500 };
  }

  const expiresAt =
    typeof inserted.expires_at === "string" ? inserted.expires_at : material.expiresAt.toISOString();
  const expiresAtMs = Date.parse(expiresAt);
  const expiresInSeconds = Number.isFinite(expiresAtMs)
    ? Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000))
    : Math.floor((material.expiresAt.getTime() - nowMs) / 1000);

  return {
    ok: true,
    inviteId: inserted.id,
    login,
    displayName,
    inviteUrl: cashierInviteUrl(material.raw),
    expiresAt,
    expiresInSeconds,
  };
}

export async function disableOwnerCashier(args: {
  userScoped: SupabaseClient;
  admin: SupabaseClient;
  businessId: string;
  cashierId: string;
}): Promise<
  | { ok: true; cashierId: string; sessionsRevoked: boolean }
  | { ok: false; status: string; message: string; httpStatus: number }
> {
  const scoped = await loadCashierInBusiness(args.admin, args.businessId, args.cashierId);
  if (!scoped.ok) return scoped;

  const { data, error } = await args.userScoped.rpc("owner_disable_cashier", {
    p_cashier_id: args.cashierId,
  });

  if (error) {
    if (isMissingRpc(error.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Отключение кассира недоступно: нужна миграция 75",
        httpStatus: 503,
      };
    }
    return {
      ok: false,
      status: "error",
      message: mapOwnerRpcMessage(error.message, "Не удалось отключить кассира"),
      httpStatus: 400,
    };
  }
  if (!data || typeof data !== "object" || (data as { ok?: unknown }).ok !== true) {
    return { ok: false, status: "error", message: "Не удалось отключить кассира", httpStatus: 500 };
  }

  // Defense in depth: RPC 77 deletes push rows; also wipe via service_role if table exists.
  try {
    const { deleteAllKassaPushSubscriptionsForCashier } = await import("@/lib/kassa-push-server");
    await deleteAllKassaPushSubscriptionsForCashier(args.admin, args.cashierId);
  } catch {
    // non-fatal — send path still filters cashier_accounts.active = true
  }

  const sessionsRevoked = await revokeCashierAuthSessions(args.admin, scoped.authUserId);
  return { ok: true, cashierId: args.cashierId, sessionsRevoked };
}

export async function enableOwnerCashier(args: {
  userScoped: SupabaseClient;
  admin: SupabaseClient;
  businessId: string;
  cashierId: string;
}): Promise<
  | { ok: true; cashierId: string; sessionsRestored: boolean }
  | { ok: false; status: string; message: string; httpStatus: number }
> {
  const scoped = await loadCashierInBusiness(args.admin, args.businessId, args.cashierId);
  if (!scoped.ok) return scoped;

  // Defense: account must still belong to this business (immutable, but verify).
  if (scoped.businessId !== args.businessId) {
    return {
      ok: false,
      status: "forbidden",
      message: "Кассир принадлежит другому заведению",
      httpStatus: 403,
    };
  }

  const { data, error } = await args.userScoped.rpc("owner_enable_cashier", {
    p_cashier_id: args.cashierId,
  });

  if (error) {
    if (isMissingRpc(error.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Включение кассира недоступно: нужна миграция 75",
        httpStatus: 503,
      };
    }
    return {
      ok: false,
      status: "error",
      message: mapOwnerRpcMessage(error.message, "Не удалось включить кассира"),
      httpStatus: 400,
    };
  }
  if (!data || typeof data !== "object" || (data as { ok?: unknown }).ok !== true) {
    return { ok: false, status: "error", message: "Не удалось включить кассира", httpStatus: 500 };
  }

  const sessionsRestored = await restoreCashierAuthAccess(args.admin, scoped.authUserId);
  return { ok: true, cashierId: args.cashierId, sessionsRestored };
}

/**
 * Best-effort session invalidation via Auth Admin ban.
 * admin.signOut(jwt) needs a live JWT we do not have; ban_duration is the supported path.
 * Failures are non-fatal: active=false + assert_active_cashier_account still blocks.
 */
export async function revokeCashierAuthSessions(
  admin: SupabaseClient,
  authUserId: string,
): Promise<boolean> {
  try {
    const { error } = await admin.auth.admin.updateUserById(authUserId, {
      ban_duration: "876000h",
    });
    return !error;
  } catch {
    return false;
  }
}

export async function restoreCashierAuthAccess(
  admin: SupabaseClient,
  authUserId: string,
): Promise<boolean> {
  try {
    const { error } = await admin.auth.admin.updateUserById(authUserId, {
      ban_duration: "none",
    });
    return !error;
  } catch {
    return false;
  }
}

async function loadCashierInBusiness(
  admin: SupabaseClient,
  businessId: string,
  cashierId: string,
): Promise<
  | { ok: true; authUserId: string; businessId: string }
  | { ok: false; status: string; message: string; httpStatus: number }
> {
  if (!/^[0-9a-f-]{36}$/i.test(cashierId.trim())) {
    return { ok: false, status: "invalid", message: "Некорректный идентификатор кассира", httpStatus: 400 };
  }

  const { data, error } = await admin
    .from("cashier_accounts")
    .select("id, auth_user_id, business_id")
    .eq("id", cashierId.trim())
    .maybeSingle();

  if (error) {
    if (isMissingRelation(error.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Кассиры КАССА недоступны: нужна миграция 75",
        httpStatus: 503,
      };
    }
    return { ok: false, status: "error", message: "Не удалось найти кассира", httpStatus: 500 };
  }

  const row = data as Pick<CashierRow, "id" | "auth_user_id" | "business_id"> | null;
  if (!row || typeof row.auth_user_id !== "string" || typeof row.business_id !== "string") {
    return { ok: false, status: "missing", message: "Кассир не найден", httpStatus: 404 };
  }
  if (row.business_id !== businessId) {
    return {
      ok: false,
      status: "forbidden",
      message: "Кассир не принадлежит вашему заведению",
      httpStatus: 403,
    };
  }

  return { ok: true, authUserId: row.auth_user_id, businessId: row.business_id };
}

function isMissingRelation(message: string) {
  return /cashier_accounts|cashier_invites|does not exist|schema cache/i.test(message);
}

function isMissingRpc(message: string) {
  return /owner_disable_cashier|owner_enable_cashier|could not find|schema cache/i.test(message);
}

function mapOwnerRpcMessage(message: string, fallback: string) {
  if (/не найден или нет прав/i.test(message)) return "Кассир не найден или нет прав";
  if (/аутентификация владельца/i.test(message)) return "Войдите снова";
  return fallback;
}

function loginInvalidMessage(reason: string) {
  if (reason === "empty") return "Введите логин кассира";
  if (reason === "length") return "Логин: от 3 до 64 символов";
  if (reason === "format") return "Логин: только латиница, цифры, точка, _ и -";
  return "Некорректный логин";
}

function isCashierPublicRow(row: unknown): row is {
  id: string;
  login: string;
  display_name: string;
  active: boolean;
  created_at: string;
  disabled_at: string | null;
} {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.login === "string" &&
    typeof value.display_name === "string" &&
    typeof value.active === "boolean" &&
    typeof value.created_at === "string"
  );
}

function isInvitePublicRow(row: unknown): row is InviteRow {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.login === "string" &&
    typeof value.display_name === "string" &&
    typeof value.created_at === "string" &&
    typeof value.expires_at === "string"
  );
}
