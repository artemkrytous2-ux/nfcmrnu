import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { isExistingAccountError } from "@/lib/owner-account";
import { getSupabaseServerUrl } from "@/lib/supabase-url";
import {
  cashierAuthMetadata,
  cashierSyntheticEmail,
  hashCashierInviteToken,
  isCashierInviteRawToken,
} from "@/lib/cashier-auth";

export const CASHIER_PASSWORD_MIN = 8;
export const CASHIER_PASSWORD_MAX = 72;

export type CashierInvitePeek =
  | {
      ok: true;
      status: "pending";
      login: string;
      displayName: string;
      venueName: string;
      expiresAt: string;
      expiresInSeconds: number;
    }
  | {
      ok: false;
      status: "invalid" | "expired" | "used" | "unavailable" | "migration_required" | "error";
      message: string;
      httpStatus: number;
    };

export type CashierSessionTokens = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number | null;
};

export type CashierActivateResult =
  | {
      ok: true;
      alreadyActivated: boolean;
      login: string;
      displayName: string;
      venueName: string;
      /** Null only if Auth account linked but sign-in failed — invite is already consumed. */
      session: CashierSessionTokens | null;
    }
  | {
      ok: false;
      status: string;
      message: string;
      httpStatus: number;
    };

type InviteRow = {
  id: string;
  business_id: string;
  login: string;
  display_name: string;
  expires_at: string;
  consumed_at: string | null;
};

/** Public peek — never returns token_hash, email, auth ids. */
export async function peekCashierInvite(
  admin: SupabaseClient,
  rawToken: string,
  nowMs: number = Date.now(),
): Promise<CashierInvitePeek> {
  if (!isCashierInviteRawToken(rawToken)) {
    return {
      ok: false,
      status: "invalid",
      message: "Ссылка приглашения недействительна",
      httpStatus: 400,
    };
  }

  const tokenHash = hashCashierInviteToken(rawToken);
  const { data, error } = await admin
    .from("cashier_invites")
    .select("id, business_id, login, display_name, expires_at, consumed_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    if (isMissingRelation(error.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Активация кассира временно недоступна",
        httpStatus: 503,
      };
    }
    return {
      ok: false,
      status: "error",
      message: "Не удалось проверить приглашение",
      httpStatus: 500,
    };
  }

  if (!data || !isInviteRow(data)) {
    return {
      ok: false,
      status: "invalid",
      message: "Ссылка приглашения недействительна",
      httpStatus: 404,
    };
  }

  if (data.consumed_at != null) {
    return {
      ok: false,
      status: "used",
      message: "Это приглашение уже использовано",
      httpStatus: 409,
    };
  }

  const expiresAtMs = Date.parse(data.expires_at);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return {
      ok: false,
      status: "expired",
      message: "Срок действия приглашения истёк. Попросите владельца создать новое.",
      httpStatus: 410,
    };
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("name, is_blocked, is_archived")
    .eq("id", data.business_id)
    .maybeSingle();

  if (businessError || !business) {
    return {
      ok: false,
      status: "unavailable",
      message: "Заведение недоступно",
      httpStatus: 404,
    };
  }
  const { syncBusinessCoverageState } = await import("@/lib/business-coverage");
  const coverage = await syncBusinessCoverageState(admin, data.business_id);
  if (business.is_blocked === true || coverage.isArchived || business.is_archived === true) {
    return {
      ok: false,
      status: "unavailable",
      message: "Заведение недоступно для активации",
      httpStatus: 403,
    };
  }

  const venueName =
    typeof business.name === "string" && business.name.trim() ? business.name.trim() : "Заведение";

  return {
    ok: true,
    status: "pending",
    login: data.login,
    displayName: data.display_name,
    venueName,
    expiresAt: data.expires_at,
    expiresInSeconds: Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)),
  };
}

/**
 * Activate invite: create/reuse Auth user → consume_cashier_invite → session tokens.
 * Password never logged. business_id/login only from invite row / RPC.
 */
export async function activateCashierInvite(args: {
  admin: SupabaseClient;
  rawToken: string;
  password: string;
  nowMs?: number;
}): Promise<CashierActivateResult> {
  const passwordCheck = validateCashierPassword(args.password);
  if (!passwordCheck.ok) {
    return {
      ok: false,
      status: "invalid",
      message: passwordCheck.message,
      httpStatus: 400,
    };
  }

  const peek = await peekCashierInvite(args.admin, args.rawToken, args.nowMs);
  if (!peek.ok) {
    return {
      ok: false,
      status: peek.status,
      message: peek.message,
      httpStatus: peek.httpStatus,
    };
  }

  const tokenHash = hashCashierInviteToken(args.rawToken);

  // business_id / login only from DB invite (re-read under activation path).
  const { data: invite, error: inviteError } = await args.admin
    .from("cashier_invites")
    .select("id, business_id, login, display_name, expires_at, consumed_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (inviteError || !invite || !isInviteRow(invite) || invite.consumed_at != null) {
    return {
      ok: false,
      status: invite?.consumed_at ? "used" : "invalid",
      message: invite?.consumed_at
        ? "Это приглашение уже использовано"
        : "Ссылка приглашения недействительна",
      httpStatus: invite?.consumed_at ? 409 : 404,
    };
  }

  let email: string;
  try {
    email = cashierSyntheticEmail(invite.business_id, invite.login);
  } catch {
    return {
      ok: false,
      status: "error",
      message: "Некорректные данные приглашения",
      httpStatus: 500,
    };
  }

  const authUser = await resolveCashierAuthUser(args.admin, email, args.password);
  if (!authUser.ok) {
    return {
      ok: false,
      status: authUser.status,
      message: authUser.message,
      httpStatus: authUser.httpStatus,
    };
  }

  const { data: consumeData, error: consumeError } = await args.admin.rpc("consume_cashier_invite", {
    p_token_hash: tokenHash,
    p_auth_user_id: authUser.userId,
  });

  if (consumeError || !isConsumeOk(consumeData)) {
    if (authUser.created) {
      const cleaned = await deleteAuthUserBestEffort(args.admin, authUser.userId);
      if (!cleaned) {
        // Orphan remains: next attempt reuses synthetic email (documented recovery).
      }
    }
    return {
      ok: false,
      status: mapConsumeStatus(consumeError?.message ?? ""),
      message: mapConsumeMessage(consumeError?.message ?? ""),
      httpStatus: mapConsumeHttp(consumeError?.message ?? ""),
    };
  }

  const session = await createCashierSessionTokens(email, args.password);

  const alreadyActivated =
    typeof consumeData === "object" &&
    consumeData !== null &&
    (consumeData as { already_activated?: unknown }).already_activated === true;

  return {
    ok: true,
    alreadyActivated,
    login: invite.login,
    displayName: invite.display_name,
    venueName: peek.venueName,
    session: session.ok ? session.session : null,
  };
}

export function validateCashierPassword(
  password: unknown,
): { ok: true } | { ok: false; message: string } {
  if (typeof password !== "string") {
    return { ok: false, message: "Введите пароль" };
  }
  if (password.length < CASHIER_PASSWORD_MIN || password.length > CASHIER_PASSWORD_MAX) {
    return {
      ok: false,
      message: `Пароль должен быть от ${CASHIER_PASSWORD_MIN} до ${CASHIER_PASSWORD_MAX} символов`,
    };
  }
  return { ok: true };
}

async function resolveCashierAuthUser(
  admin: SupabaseClient,
  email: string,
  password: string,
): Promise<
  | { ok: true; userId: string; created: boolean }
  | { ok: false; status: string; message: string; httpStatus: number }
> {
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: cashierAuthMetadata(),
  });

  if (created.data.user?.id && isUuid(created.data.user.id)) {
    return { ok: true, userId: created.data.user.id, created: true };
  }

  if (created.error && isExistingAccountError(created.error)) {
    const found = await findAuthUserIdByEmail(admin, email);
    if (!found.ok) {
      return { ok: false, status: "error", message: found.message, httpStatus: 500 };
    }
    if (!found.userId) {
      return {
        ok: false,
        status: "conflict",
        message: "Не удалось подготовить аккаунт кассира. Повторите попытку.",
        httpStatus: 409,
      };
    }

    // Recovery / retry: reuse orphan Auth user (no row yet) or idempotent same user.
    // Binding checks stay in consume_cashier_invite RPC.
    const updated = await admin.auth.admin.updateUserById(found.userId, {
      password,
      email_confirm: true,
      app_metadata: cashierAuthMetadata(),
      ban_duration: "none",
    });
    if (updated.error || !updated.data.user?.id) {
      return {
        ok: false,
        status: "error",
        message: "Не удалось обновить аккаунт кассира",
        httpStatus: 500,
      };
    }

    return { ok: true, userId: found.userId, created: false };
  }

  return {
    ok: false,
    status: "error",
    message: "Не удалось создать аккаунт кассира",
    httpStatus: 500,
  };
}

async function createCashierSessionTokens(
  email: string,
  password: string,
): Promise<
  | {
      ok: true;
      session: {
        access_token: string;
        refresh_token: string;
        expires_in: number;
        expires_at: number | null;
      };
    }
  | { ok: false }
> {
  const url = getSupabaseServerUrl();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return { ok: false };

  const client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await client.auth.signInWithPassword({ email, password });
  const session = data.session;
  if (error || !session?.access_token || !session.refresh_token) {
    return { ok: false };
  }

  return {
    ok: true,
    session: {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_in: typeof session.expires_in === "number" ? session.expires_in : 3600,
      expires_at: typeof session.expires_at === "number" ? session.expires_at : null,
    },
  };
}

async function deleteAuthUserBestEffort(admin: SupabaseClient, userId: string) {
  try {
    const { error } = await admin.auth.admin.deleteUser(userId);
    return !error;
  } catch {
    return false;
  }
}

async function findAuthUserIdByEmail(
  admin: SupabaseClient,
  email: string,
): Promise<{ ok: true; userId: string | null } | { ok: false; message: string }> {
  const normalized = email.trim().toLowerCase();
  for (let page = 1; page <= 20; page += 1) {
    const listed = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (listed.error) {
      return { ok: false, message: "Не удалось проверить аккаунт кассира" };
    }
    const users = (listed.data.users ?? []) as User[];
    const match = users.find((user) => (user.email ?? "").trim().toLowerCase() === normalized);
    if (match?.id) return { ok: true, userId: match.id };
    if (users.length < 200) return { ok: true, userId: null };
  }
  return { ok: true, userId: null };
}

function isConsumeOk(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && (data as { ok?: unknown }).ok === true);
}

function mapConsumeMessage(message: string) {
  if (/уже использовано/i.test(message)) return "Это приглашение уже использовано";
  if (/истекло/i.test(message)) return "Срок действия приглашения истёк";
  if (/недействительн/i.test(message)) return "Ссылка приглашения недействительна";
  if (/уже привязан/i.test(message)) return "Аккаунт уже привязан к другому кассиру";
  if (/login кассира уже занят/i.test(message)) return "Этот логин уже активирован";
  if (/роль cashier/i.test(message)) return "Не удалось подтвердить роль кассира";
  if (/владелец/i.test(message)) return "Владелец заведения не может активировать приглашение кассира";
  if (/недоступно/i.test(message)) return "Заведение недоступно для активации";
  return "Не удалось активировать приглашение";
}

function mapConsumeStatus(message: string) {
  if (/уже использовано|уже привязан|уже занят/i.test(message)) return "used";
  if (/истекло/i.test(message)) return "expired";
  if (/недействительн/i.test(message)) return "invalid";
  return "error";
}

function mapConsumeHttp(message: string) {
  if (/уже использовано|уже привязан|уже занят/i.test(message)) return 409;
  if (/истекло/i.test(message)) return 410;
  if (/недействительн/i.test(message)) return 404;
  if (/недоступно|владелец/i.test(message)) return 403;
  return 400;
}

function isMissingRelation(message: string) {
  return /cashier_invites|cashier_accounts|does not exist|schema cache/i.test(message);
}

function isUuid(value: string) {
  return /^[0-9a-f-]{36}$/i.test(value);
}

function isInviteRow(row: unknown): row is InviteRow {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.business_id === "string" &&
    typeof value.login === "string" &&
    typeof value.display_name === "string" &&
    typeof value.expires_at === "string"
  );
}
