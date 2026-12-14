import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerUrl } from "@/lib/supabase-url";
import {
  assertActiveCashierAccount,
  cashierSyntheticEmail,
  normalizeCashierLogin,
} from "@/lib/cashier-auth";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { validateCashierPassword } from "@/lib/cashier-activate-server";

const GENERIC_LOGIN_ERROR = "Неверный логин или пароль";

export type CashierLoginResult =
  | {
      ok: true;
      session: {
        access_token: string;
        refresh_token: string;
        expires_in: number;
        expires_at: number | null;
      };
      context: {
        login: string;
        displayName: string;
        venueName: string;
      };
    }
  | { ok: false; status: string; message: string; httpStatus: number };

/**
 * Resolve slug+login+password → session.
 * Does not reveal whether slug/login exist (except disabled-after-auth).
 * business_id never taken from the client.
 */
export async function loginCashierWithSlug(args: {
  admin: SupabaseClient;
  slugRaw: unknown;
  loginRaw: unknown;
  password: string;
}): Promise<CashierLoginResult> {
  const passwordCheck = validateCashierPassword(args.password);
  if (!passwordCheck.ok) {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  const slug = normalizeVenueSlug(args.slugRaw);
  const loginResult = normalizeCashierLogin(args.loginRaw);
  if (!slug || !loginResult.ok) {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  const { data: business, error: businessError } = await args.admin
    .from("businesses")
    .select("id, name, is_blocked, is_archived")
    .eq("slug", slug)
    .maybeSingle();

  if (businessError) {
    if (/does not exist|schema cache/i.test(businessError.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Касса временно недоступна",
        httpStatus: 503,
      };
    }
    return { ok: false, status: "error", message: "Не удалось выполнить вход", httpStatus: 500 };
  }

  if (!business || typeof business.id !== "string") {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }
  const { syncBusinessCoverageState } = await import("@/lib/business-coverage");
  const coverage = await syncBusinessCoverageState(args.admin, business.id);
  if (business.is_blocked === true || coverage.isArchived || business.is_archived === true) {
    // Same generic message — do not leak venue state to strangers.
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  const { data: cashier, error: cashierError } = await args.admin
    .from("cashier_accounts")
    .select("id, login, display_name, active")
    .eq("business_id", business.id)
    .eq("login", loginResult.login)
    .maybeSingle();

  if (cashierError) {
    if (/cashier_accounts|does not exist|schema cache/i.test(cashierError.message)) {
      return {
        ok: false,
        status: "migration_required",
        message: "Касса временно недоступна",
        httpStatus: 503,
      };
    }
    return { ok: false, status: "error", message: "Не удалось выполнить вход", httpStatus: 500 };
  }

  if (!cashier || typeof cashier.id !== "string") {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  let email: string;
  try {
    email = cashierSyntheticEmail(business.id, loginResult.login);
  } catch {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  const session = await signInCashierSession(email, args.password);
  if (!session.ok) {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  const userScoped = createUserScopedClient(session.session.access_token);
  if (!userScoped) {
    return { ok: false, status: "error", message: "Не удалось выполнить вход", httpStatus: 500 };
  }

  const asserted = await assertActiveCashierAccount(userScoped);
  if (!asserted.ok) {
    if (/отключ/i.test(asserted.message)) {
      return {
        ok: false,
        status: "disabled",
        message: "Аккаунт кассира отключён. Обратитесь к владельцу заведения.",
        httpStatus: 403,
      };
    }
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  if (asserted.context.businessId !== business.id) {
    return { ok: false, status: "invalid", message: GENERIC_LOGIN_ERROR, httpStatus: 401 };
  }

  const venueName =
    typeof business.name === "string" && business.name.trim() ? business.name.trim() : "Заведение";

  return {
    ok: true,
    session: session.session,
    context: {
      login: asserted.context.login,
      displayName: asserted.context.displayName,
      venueName,
    },
  };
}

export function normalizeVenueSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value.trim().toLowerCase();
  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) return null;
  return slug;
}

async function signInCashierSession(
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

function createUserScopedClient(accessToken: string): SupabaseClient | null {
  const url = getSupabaseServerUrl();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
