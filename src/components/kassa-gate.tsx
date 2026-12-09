"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { AuthFrame, authFieldClass, authPrimaryButton } from "@/components/auth-frame";
import { PasswordField } from "@/components/password-field";
import { KassaInstallPrompt } from "@/components/kassa-install-prompt";
import { KassaOrders } from "@/components/kassa-orders";
import { KassaPushOptIn } from "@/components/kassa-push-optin";
import { KassaPwaRegister } from "@/components/kassa-pwa-register";
import { unsubscribeKassaPush } from "@/lib/kassa-push-client";
import { getKassaSupabase } from "@/lib/kassa-supabase";

type CashierView = {
  login: string;
  displayName: string;
  venueName: string;
};

type Phase =
  | { kind: "checking" }
  | { kind: "signedOut" }
  | { kind: "disabled"; message: string }
  | { kind: "ready"; cashier: CashierView }
  | { kind: "error"; message: string };

export function KassaGate({ initialLoginHint = "" }: { initialLoginHint?: string } = {}) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [slug, setSlug] = useState("");
  const [login, setLogin] = useState(initialLoginHint);
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);

  const applySession = useCallback(async (session: Session | null) => {
    if (!session?.access_token) {
      setPhase({ kind: "signedOut" });
      return;
    }

    try {
      const response = await fetch("/api/kassa/session", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;

      if (response.status === 403 && payload?.status === "disabled") {
        setPhase({
          kind: "disabled",
          message:
            typeof payload.message === "string"
              ? payload.message
              : "Аккаунт кассира отключён. Обратитесь к владельцу заведения.",
        });
        return;
      }

      if (!response.ok || !payload || payload.ok !== true) {
        setPhase({ kind: "signedOut" });
        return;
      }

      if (
        typeof payload.login !== "string" ||
        typeof payload.displayName !== "string" ||
        typeof payload.venueName !== "string"
      ) {
        setPhase({ kind: "signedOut" });
        return;
      }

      setPhase({
        kind: "ready",
        cashier: {
          login: payload.login,
          displayName: payload.displayName,
          venueName: payload.venueName,
        },
      });
    } catch {
      setPhase({ kind: "error", message: "Не удалось проверить сессию кассы" });
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    const timer = window.setTimeout(() => {
      let supabase;
      try {
        supabase = getKassaSupabase();
      } catch {
        if (active) setPhase({ kind: "error", message: "Supabase не настроен для кассы." });
        return;
      }

      void supabase.auth.getSession().then(({ data }) => {
        if (!active) return;
        void applySession(data.session);
      });

      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (!active) return;
        if (event === "SIGNED_OUT") {
          setPhase({ kind: "signedOut" });
          return;
        }
        if (event === "TOKEN_REFRESHED" || event === "SIGNED_IN" || event === "INITIAL_SESSION") {
          void applySession(session);
        }
        if (event === "USER_UPDATED") {
          void applySession(session);
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, [applySession]);

  const signIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setFormError("");
    try {
      const response = await fetch("/api/kassa/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, login, password }),
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok || !payload || payload.ok !== true) {
        setFormError(
          typeof payload?.message === "string" ? payload.message : "Неверный логин или пароль",
        );
        setPending(false);
        return;
      }

      const session = payload.session as
        | { access_token?: unknown; refresh_token?: unknown }
        | undefined;
      if (
        !session ||
        typeof session.access_token !== "string" ||
        typeof session.refresh_token !== "string"
      ) {
        setFormError("Не удалось сохранить сессию");
        setPending(false);
        return;
      }

      const { error } = await getKassaSupabase().auth.setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      });
      if (error) {
        setFormError("Не удалось сохранить сессию");
        setPending(false);
        return;
      }

      setPassword("");
      // onAuthStateChange / applySession will move to ready
    } catch {
      setFormError("Не удалось выполнить вход");
    }
    setPending(false);
  };

  const signOut = async () => {
    setPending(true);
    try {
      const { data } = await getKassaSupabase().auth.getSession();
      await unsubscribeKassaPush(data.session?.access_token ?? null);
    } catch {
      // best-effort
    }
    await getKassaSupabase().auth.signOut();
    setPassword("");
    setPhase({ kind: "signedOut" });
    setPending(false);
  };

  return (
    <>
      <KassaPwaRegister />
      <KassaInstallPrompt enabled={phase.kind === "ready" || phase.kind === "signedOut"} />

      {phase.kind === "checking" ? (
        <AuthFrame title="КАССА">
          <div className="h-24 animate-pulse rounded-2xl bg-card" />
          <p className="mt-4 text-sm text-muted">Проверяем сессию…</p>
        </AuthFrame>
      ) : null}

      {phase.kind === "error" ? (
        <AuthFrame title="КАССА">
          <p className="panel-danger-text text-[15px] leading-6" role="alert">
            {phase.message}
          </p>
        </AuthFrame>
      ) : null}

      {phase.kind === "disabled" ? (
        <AuthFrame title="Доступ закрыт">
          <p className="panel-danger-text text-[15px] leading-6" role="alert">
            {phase.message}
          </p>
          <button
            type="button"
            className={`${authPrimaryButton} mt-6`}
            disabled={pending}
            onClick={() => void signOut()}
          >
            Выйти
          </button>
        </AuthFrame>
      ) : null}

      {phase.kind === "signedOut" ? (
        <AuthFrame title="Вход в кассу">
          <p className="text-sm text-muted">
            Введите код заведения (slug), логин кассира и пароль. Сессия сохранится на этом устройстве.
          </p>
          <form onSubmit={(event) => void signIn(event)} className="mt-6 grid gap-4">
            <label className="grid gap-2 text-[15px]" htmlFor="kassa-slug">
              <span className="text-muted">Код заведения</span>
              <input
                id="kassa-slug"
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
                className={authFieldClass}
                autoComplete="organization"
                spellCheck={false}
                style={{ fontSize: "16px" }}
                required
              />
            </label>
            <label className="grid gap-2 text-[15px]" htmlFor="kassa-login">
              <span className="text-muted">Логин</span>
              <input
                id="kassa-login"
                value={login}
                onChange={(event) => setLogin(event.target.value)}
                className={authFieldClass}
                autoComplete="username"
                spellCheck={false}
                style={{ fontSize: "16px" }}
                required
              />
            </label>
            <PasswordField
              id="kassa-password"
              label="Пароль"
              value={password}
              autoComplete="current-password"
              onChange={setPassword}
            />
            {formError ? (
              <p className="panel-danger-text text-sm leading-6" role="alert">
                {formError}
              </p>
            ) : null}
            <button type="submit" disabled={pending} className={authPrimaryButton}>
              {pending ? "Входим…" : "Войти"}
            </button>
          </form>
        </AuthFrame>
      ) : null}

      {phase.kind === "ready" ? (
        <>
          <KassaOrders
            venueName={phase.cashier.venueName}
            cashierLabel={phase.cashier.displayName.trim() || phase.cashier.login}
            login={phase.cashier.login}
            onSignOut={() => void signOut()}
            onSessionInvalid={() => {
              void (async () => {
                try {
                  const { data } = await getKassaSupabase().auth.getSession();
                  await unsubscribeKassaPush(data.session?.access_token ?? null);
                } catch {
                  // ignore
                }
                await getKassaSupabase().auth.signOut();
                setPhase({ kind: "signedOut" });
              })();
            }}
            onDisabled={(message) => setPhase({ kind: "disabled", message })}
            headerExtra={<KassaPushOptIn enabled />}
          />
        </>
      ) : null}
    </>
  );
}
