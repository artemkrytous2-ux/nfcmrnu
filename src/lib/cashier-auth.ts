import { createHash, randomBytes } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { shouldBlockPaidAccess, syncBusinessCoverageState } from "@/lib/business-coverage";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

/**
 * Auth-кассиры приложения «КАССА» (migration 75).
 * Не связано с Telegram recipients / business_bot_link_tokens.
 *
 * КАССА — дополнительный канал к существующим orders/order_items (не отдельная
 * система заказов). business_id для будущих запросов заказов берётся только из
 * серверного assert / cashier_accounts; статусы и переходы — общие с NFCMENU/Telegram.
 *
 * Активация (порядок для Stage B — обязателен):
 * 1) Проверить invite (service_role read / peek) — не истёк, не consumed.
 * 2) createUser({ email: cashierSyntheticEmail(...), password, email_confirm: true,
 *      app_metadata: { nfcmenu_role: "cashier" } })
 *    либо reuse осиротевшего Auth-user с тем же email без строки cashier_accounts.
 * 3) consume_cashier_invite(tokenHash, authUserId) через service_role.
 * 4) Если шаг 3 упал после createUser — сразу admin.deleteUser(authUserId).
 * 5) Не доверять business_id / slug / роли с клиента: только assert_active_cashier_account().
 */

/** Public site origin for cashier invite deep links (same host as nfcmenu.pro). */
export const KASSA_ORIGIN = "https://nfcmenu.pro";

/** Path prefix for invite activation UI. */
export const KASSA_INVITE_PATH_PREFIX = "/kassa/invite";

/** Must match CHECK cashier_invites_ttl_check (≤ created_at + 48 hours). */
export const CASHIER_INVITE_TTL_MS = 48 * 60 * 60 * 1000;

/** Soft slack so JS expires_at stays within DB CHECK if clocks differ slightly. */
const INVITE_TTL_INSERT_SLACK_MS = 5_000;

export const CASHIER_LOGIN_MIN = 3;
export const CASHIER_LOGIN_MAX = 64;
export const CASHIER_DISPLAY_NAME_MAX = 80;

/** app_metadata.nfcmenu_role — единственный допустимый маркер Auth-кассира. */
export const CASHIER_AUTH_ROLE = "cashier" as const;

/**
 * Синтетический email-домен: не пересекается с реальными почтами владельцев.
 * Письма на этот домен не ожидаются.
 */
export const CASHIER_AUTH_EMAIL_DOMAIN = "users.nfcmenu.internal";

const LOGIN_RE = /^[a-z0-9._-]{3,64}$/;

export type CashierInviteTokenMaterial = {
  /** One-time raw token for URL/QR; never persist or log. */
  raw: string;
  /** sha256(raw) hex — only value stored in DB. */
  tokenHash: string;
  expiresAt: Date;
};

export type CashierAccountContext = {
  cashierId: string;
  businessId: string;
  login: string;
  displayName: string;
};

export type NormalizeCashierLoginResult =
  | { ok: true; login: string }
  | { ok: false; reason: "type" | "empty" | "format" | "length" };

export type NormalizeCashierDisplayNameResult =
  | { ok: true; displayName: string }
  | { ok: false; reason: "type" | "length" };

/** lower + trim; charset a-z 0-9 . _ - ; длина 3–64. */
export function normalizeCashierLogin(value: unknown): NormalizeCashierLoginResult {
  if (typeof value !== "string") return { ok: false, reason: "type" };
  const login = value.trim().toLowerCase();
  if (!login) return { ok: false, reason: "empty" };
  if (login.length < CASHIER_LOGIN_MIN || login.length > CASHIER_LOGIN_MAX) {
    return { ok: false, reason: "length" };
  }
  if (!LOGIN_RE.test(login)) return { ok: false, reason: "format" };
  return { ok: true, login };
}

export function normalizeCashierDisplayName(
  value: unknown,
): NormalizeCashierDisplayNameResult {
  if (value === undefined || value === null || value === "") {
    return { ok: true, displayName: "" };
  }
  if (typeof value !== "string") return { ok: false, reason: "type" };
  const displayName = value.trim();
  if (displayName.length > CASHIER_DISPLAY_NAME_MAX) return { ok: false, reason: "length" };
  return { ok: true, displayName };
}

/**
 * Детерминированный синтетический email для Auth.
 * Коллизии с владельцами исключены доменом; между кассирами — sha256(business|login).
 * Local-part ≤ 64 (c+ + 40 hex).
 */
export function cashierSyntheticEmail(businessId: string, login: string): string {
  const business = businessId.trim().toLowerCase();
  const normalized = normalizeCashierLogin(login);
  if (!business || !/^[0-9a-f-]{36}$/i.test(business)) {
    throw new Error("cashierSyntheticEmail: invalid businessId");
  }
  if (!normalized.ok) {
    throw new Error("cashierSyntheticEmail: invalid login");
  }
  const digest = createHash("sha256")
    .update(`nfcmenu:cashier:v1:${business}:${normalized.login}`, "utf8")
    .digest("hex")
    .slice(0, 40);
  return `c+${digest}@${CASHIER_AUTH_EMAIL_DOMAIN}`;
}

export function isCashierSyntheticEmail(email: string): boolean {
  const value = email.trim().toLowerCase();
  return new RegExp(
    `^c\\+[0-9a-f]{40}@${CASHIER_AUTH_EMAIL_DOMAIN.replace(/\./g, "\\.")}$`,
  ).test(value);
}

/** SHA-256 hex of the exact raw invite token (UTF-8). */
export function hashCashierInviteToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** base64url(24 bytes) → 32 chars. */
export function isCashierInviteRawToken(raw: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(raw);
}

export function createCashierInviteTokenMaterial(
  nowMs: number = Date.now(),
): CashierInviteTokenMaterial {
  const raw = randomBytes(24).toString("base64url");
  const tokenHash = hashCashierInviteToken(raw);
  const expiresAt = new Date(nowMs + CASHIER_INVITE_TTL_MS - INVITE_TTL_INSERT_SLACK_MS);
  return { raw, tokenHash, expiresAt };
}

/** Invite deep link for QR / copy (owner UI). */
export function cashierInviteUrl(raw: string): string {
  if (!isCashierInviteRawToken(raw)) {
    throw new Error("cashierInviteUrl: invalid raw token");
  }
  return `${KASSA_ORIGIN}${KASSA_INVITE_PATH_PREFIX}/${raw}`;
}

export function cashierAuthMetadata(): { nfcmenu_role: typeof CASHIER_AUTH_ROLE } {
  return { nfcmenu_role: CASHIER_AUTH_ROLE };
}

type AssertRpcRow = {
  cashier_id?: unknown;
  business_id?: unknown;
  login?: unknown;
  display_name?: unknown;
};

/**
 * Проверка активного кассира по текущему JWT (auth.uid()).
 * Вызывать на каждом серверном запросе кассы с user-scoped Supabase client.
 * Не использует client-supplied business_id.
 */
export async function assertActiveCashierAccount(
  supabase: SupabaseClient,
): Promise<
  { ok: true; context: CashierAccountContext } | { ok: false; message: string }
> {
  const { data, error } = await supabase.rpc("assert_active_cashier_account");
  if (error) {
    return { ok: false, message: error.message || "Кассир не подтверждён" };
  }

  const row = Array.isArray(data) ? (data[0] as AssertRpcRow | undefined) : (data as AssertRpcRow | null);
  if (
    !row ||
    typeof row.cashier_id !== "string" ||
    typeof row.business_id !== "string" ||
    typeof row.login !== "string"
  ) {
    return { ok: false, message: "Кассир не подтверждён" };
  }

  // Expire + archive sync on every kassa request (trial/paid). No Cron required.
  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, message: "Заведение недоступно" };
  }

  let coverage: Awaited<ReturnType<typeof syncBusinessCoverageState>>;
  try {
    coverage = await syncBusinessCoverageState(admin, row.business_id);
  } catch {
    return { ok: false, message: "Заведение недоступно" };
  }

  if (shouldBlockPaidAccess(coverage) || coverage.isArchived) {
    return { ok: false, message: "Заведение недоступно" };
  }

  return {
    ok: true,
    context: {
      cashierId: row.cashier_id,
      businessId: row.business_id,
      login: row.login,
      displayName: typeof row.display_name === "string" ? row.display_name : "",
    },
  };
}

/**
 * Service-role загрузка активной строки кассира по Auth user id.
 * НЕ использовать как единственную проверку доступа: нет проверки nfcmenu_role.
 * Для cashier API предпочитать assertActiveCashierAccount() / RPC assert_active_cashier_account.
 * Этот helper — вспомогательный lookup после getUser, с обязательным assert рядом.
 */
export async function loadActiveCashierAccountByAuthUserId(
  admin: SupabaseClient,
  authUserId: string,
): Promise<
  { ok: true; context: CashierAccountContext } | { ok: false; message: string }
> {
  const userId = authUserId.trim();
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return { ok: false, message: "Некорректный пользователь" };
  }

  const { data, error } = await admin
    .from("cashier_accounts")
    .select("id, business_id, login, display_name, active")
    .eq("auth_user_id", userId)
    .maybeSingle();

  if (error) {
    return { ok: false, message: "Не удалось проверить кассира" };
  }
  if (!data || data.active !== true) {
    return { ok: false, message: "Аккаунт кассира отключён или не найден" };
  }

  if (
    typeof data.id !== "string" ||
    typeof data.business_id !== "string" ||
    typeof data.login !== "string"
  ) {
    return { ok: false, message: "Кассир не подтверждён" };
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("is_blocked, is_archived")
    .eq("id", data.business_id)
    .maybeSingle();

  if (businessError || !business) {
    return { ok: false, message: "Заведение не найдено" };
  }
  const { syncBusinessCoverageState } = await import("@/lib/business-coverage");
  const coverage = await syncBusinessCoverageState(admin, data.business_id);
  if (business.is_blocked === true || coverage.isArchived || business.is_archived === true) {
    return { ok: false, message: "Заведение недоступно" };
  }

  return {
    ok: true,
    context: {
      cashierId: data.id,
      businessId: data.business_id,
      login: data.login,
      displayName: typeof data.display_name === "string" ? data.display_name : "",
    },
  };
}

/** Контракт порядка активации — для check-скрипта и Stage B. */
export const CASHIER_INVITE_ACTIVATION_ORDER = [
  "peek_or_validate_invite",
  "create_or_reuse_auth_user_with_cashier_role",
  "consume_cashier_invite",
  "on_consume_failure_delete_orphaned_auth_user",
] as const;
