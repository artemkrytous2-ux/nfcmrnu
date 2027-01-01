"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import Link from "next/link";
import { authFieldClass, authPrimaryButton, authSecondaryLink } from "@/components/auth-frame";
import { PasswordField } from "@/components/password-field";
import { KassaInstallPrompt } from "@/components/kassa-install-prompt";
import { KassaOrders } from "@/components/kassa-orders";
import { KassaPushOptIn } from "@/components/kassa-push-optin";
import { KassaPwaRegister } from "@/components/kassa-pwa-register";
import {
  CONNECTION_BOOT_MESSAGE,
  createConnectionBootWatch,
} from "@/lib/connection-boot";
import { unsubscribeKassaPush } from "@/lib/kassa-push-client";
import { ensureKassaSession } from "@/lib/kassa-session";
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

/**
 * Cashier gate — login chrome mirrors OwnerGate (/admin) exactly
 * (`panel-card`, authFieldClass, authPrimaryButton, centered min-h-dvh).
 * Session: supabase-js persistSession + storageKey `nfcmenu-kassa-auth`.
 */
export function KassaGate({ initialLoginHint = "" }: { initialLoginHint?: string } = {}) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [slug, setSlug] = useState("");
  const [login, setLogin] = useState(initialLoginHint);
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);
  const readyUserId = useRef<string | null>(null);
  const probeSeq = useRef(0);
  const phaseRef = useRef<Phase>({ kind: "checking" });
  const bootWatchRef = useRef<ReturnType<typeof createConnectionBootWatch> | null>(null);
  const retryBusyRef = useRef(false);
  const [retryPending, setRetryPending] = useState(false);

  phaseRef.current = phase;

  const finishPhase = useCallback((next: Phase) => {
    bootWatchRef.current?.disarm();
    setPhase(next);
  }, []);

  /** Apply probe result only if this probeSeq is still current (timeout/retry invalidate). */
  const commitProbePhase = useCallback(
    (seq: number, next: Phase) => {
      if (seq !== probeSeq.current) return;
      finishPhase(next);
    },
    [finishPhase],
  );

  const probeCashierSession = useCallback(async (session: Session | null, opts?: { softNetwork?: boolean }) => {
    const seq = ++probeSeq.current;
    let current = session;
    let refreshedOnce = false;

    while (true) {
      if (seq !== probeSeq.current) return;

      if (!current?.access_token) {
        readyUserId.current = null;
        commitProbePhase(seq, { kind: "signedOut" });
        return;
      }

      try {
        const response = await fetch("/api/kassa/session", {
          headers: { Authorization: `Bearer ${current.access_token}` },
          cache: "no-store",
        });
        if (seq !== probeSeq.current) return;

        const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (seq !== probeSeq.current) return;

        if (response.status === 403 && payload?.status === "disabled") {
          readyUserId.current = null;
          commitProbePhase(seq, {
            kind: "disabled",
            message:
              typeof payload.message === "string"
                ? payload.message
                : "Аккаунт кассира отключён. Обратитесь к владельцу заведения.",
          });
          return;
        }

        // Stale JWT: refresh once, then re-probe — do not wipe storage yet.
        if (response.status === 401 && !refreshedOnce) {
          const { data, error } = await getKassaSupabase().auth.refreshSession();
          if (seq !== probeSeq.current) return;
          if (!error && data.session?.access_token) {
            refreshedOnce = true;
            current = data.session;
            continue;
          }
          readyUserId.current = null;
          commitProbePhase(seq, { kind: "signedOut" });
          return;
        }

        if (response.status === 401) {
          readyUserId.current = null;
          commitProbePhase(seq, { kind: "signedOut" });
          return;
        }

        if (!response.ok || !payload || payload.ok !== true) {
          // Network / 5xx: keep tokens; show recoverable error (PWA offline-ish).
          if (opts?.softNetwork || response.status >= 500 || response.status === 0) {
            commitProbePhase(seq, {
              kind: "error",
              message: CONNECTION_BOOT_MESSAGE,
            });
            return;
          }
          readyUserId.current = null;
          commitProbePhase(seq, { kind: "signedOut" });
          return;
        }

        if (
          typeof payload.login !== "string" ||
          typeof payload.displayName !== "string" ||
          typeof payload.venueName !== "string"
        ) {
          readyUserId.current = null;
          commitProbePhase(seq, { kind: "signedOut" });
          return;
        }

        readyUserId.current = current.user.id;
        commitProbePhase(seq, {
          kind: "ready",
          cashier: {
            login: payload.login,
            displayName: payload.displayName,
            venueName: payload.venueName,
          },
        });
        return;
      } catch {
        if (seq !== probeSeq.current) return;
        // Do not signOut on transport errors — session stays in localStorage.
        commitProbePhase(seq, {
          kind: "error",
          message: CONNECTION_BOOT_MESSAGE,
        });
        return;
      }
    }
  }, [commitProbePhase]);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    const watch = createConnectionBootWatch(() => {
      if (!active) return;
      if (phaseRef.current.kind !== "checking") return;
      // Invalidate in-flight probe so a late signedOut/ready cannot overwrite this error.
      // Keep tokens — timeout is not proof of signed-out; never signOut here.
      probeSeq.current += 1;
      setPhase({ kind: "error", message: CONNECTION_BOOT_MESSAGE });
    });
    bootWatchRef.current = watch;

    const beginCheckingProbe = (session: Session | null) => {
      setPhase({ kind: "checking" });
      watch.beginAttempt();
      void probeCashierSession(session, { softNetwork: true });
    };

    const timer = window.setTimeout(() => {
      let supabase;
      try {
        supabase = getKassaSupabase();
      } catch {
        if (active) setPhase({ kind: "error", message: "Supabase не настроен для кассы." });
        return;
      }

      watch.beginAttempt();

      // Prefer auth state machine (INITIAL_SESSION) so we don't treat "not hydrated yet" as logged out.
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (!active) return;

        if (event === "SIGNED_OUT") {
          readyUserId.current = null;
          finishPhase({ kind: "signedOut" });
          return;
        }

        if (event === "INITIAL_SESSION" || event === "SIGNED_IN") {
          beginCheckingProbe(session);
          return;
        }

        if (event === "TOKEN_REFRESHED" || event === "USER_UPDATED") {
          // Soft re-probe while already in the app — do not flash the checking skeleton.
          if (phaseRef.current.kind === "ready") {
            void probeCashierSession(session, { softNetwork: true });
            return;
          }
          if (phaseRef.current.kind === "checking") {
            void probeCashierSession(session, { softNetwork: true });
          }
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();

      // Fallback if INITIAL_SESSION was already emitted before subscribe.
      void ensureKassaSession().then((session) => {
        if (!active) return;
        if (readyUserId.current) return;
        if (phaseRef.current.kind === "error" || phaseRef.current.kind === "ready") return;
        beginCheckingProbe(session);
      });
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
      watch.dispose();
      unsubscribe?.();
    };
  }, [finishPhase, probeCashierSession]);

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

      const { data, error } = await getKassaSupabase().auth.setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      });
      if (error || !data.session) {
        setFormError("Не удалось сохранить сессию");
        setPending(false);
        return;
      }

      // Confirm persistence before leaving the form (PWA cold start relies on this write).
      const verified = await ensureKassaSession();
      if (!verified?.access_token) {
        setFormError("Сессия не сохранилась на устройстве. Разрешите хранение данных для сайта.");
        setPending(false);
        return;
      }

      setPassword("");
      await probeCashierSession(verified, { softNetwork: true });
    } catch {
      setFormError("Не удалось выполнить вход");
    }
    setPending(false);
  };

  const signOut = async () => {
    setPending(true);
    try {
      const session = await ensureKassaSession();
      await unsubscribeKassaPush(session?.access_token ?? null);
    } catch {
      // best-effort
    }
    await getKassaSupabase().auth.signOut();
    setPassword("");
    readyUserId.current = null;
    setPhase({ kind: "signedOut" });
    setPending(false);
  };

  const retrySession = () => {
    if (retryBusyRef.current) return;
    retryBusyRef.current = true;
    setRetryPending(true);
    setPhase({ kind: "checking" });
    bootWatchRef.current?.beginAttempt();
    void ensureKassaSession()
      .then((session) => {
        // Stale ensureKassaSession from a previous retry must not win.
        if (phaseRef.current.kind !== "checking") return;
        return probeCashierSession(session, { softNetwork: true });
      })
      .finally(() => {
        retryBusyRef.current = false;
        setRetryPending(false);
      });
  };

  if (phase.kind === "checking") {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <KassaPwaRegister />
        <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
        <div className="mt-6 h-40 animate-pulse rounded-2xl bg-card" />
      </div>
    );
  }

  if (phase.kind === "error") {
    return (
      <div className="mx-auto w-full max-w-md px-5 py-16 sm:px-8">
        <KassaPwaRegister />
        <section className="panel-card mt-0">
          <p className="text-sm text-accent" role="alert">
            {phase.message}
          </p>
          <button
            type="button"
            className={`${authPrimaryButton} mt-6`}
            disabled={retryPending}
            onClick={retrySession}
          >
            {retryPending ? "Повтор…" : "Повторить"}
          </button>
          <button
            type="button"
            className={`${authSecondaryLink} mt-3`}
            disabled={pending}
            onClick={() => void signOut()}
          >
            Выйти
          </button>
        </section>
      </div>
    );
  }

  if (phase.kind === "disabled") {
    return (
      <div className="mx-auto w-full max-w-md px-5 py-16 sm:px-8">
        <KassaPwaRegister />
        <section className="panel-card mt-0">
          <h1 className="panel-h1">Доступ закрыт</h1>
          <p className="mt-4 text-[15px] text-accent" role="alert">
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
        </section>
      </div>
    );
  }

  if (phase.kind === "signedOut") {
    return (
      <div className="min-h-dvh w-full">
        <KassaPwaRegister />
        <KassaInstallPrompt enabled />
        <div className="flex min-h-dvh w-full items-center justify-center px-4 py-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="panel-card mt-0 w-full max-w-md">
            <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <h1 className="panel-h1 mt-6">Вход в кассу</h1>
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
                <p className="text-[15px] text-accent" role="alert">
                  {formError}
                </p>
              ) : null}
              <button type="submit" disabled={pending} className={authPrimaryButton}>
                {pending ? "Входим…" : "Войти"}
              </button>
            </form>
            <p className="mt-4 text-center text-[13px] leading-5 text-muted">
              Нужен доступ? Попросите владельца создать приглашение в разделе «Кассиры (КАССА)».
            </p>
          </section>
        </div>
      </div>
    );
  }

  // ready
  return (
    <div>
      <KassaPwaRegister />
      <KassaInstallPrompt enabled />
      {/* Same placement idea as guest ready-push sheet: overlay sibling, not in-page card. */}
      <KassaPushOptIn enabled />
      <KassaOrders
        venueName={phase.cashier.venueName}
        cashierLabel={phase.cashier.displayName.trim() || phase.cashier.login}
        login={phase.cashier.login}
        onSignOut={() => void signOut()}
        onSessionInvalid={() => {
          void (async () => {
            // Only clear storage after refresh proves the session is gone.
            const session = await ensureKassaSession();
            if (session?.access_token) {
              await probeCashierSession(session, { softNetwork: true });
              return;
            }
            try {
              await unsubscribeKassaPush(null);
            } catch {
              // ignore
            }
            await getKassaSupabase().auth.signOut();
            readyUserId.current = null;
            setPhase({ kind: "signedOut" });
          })();
        }}
        onDisabled={(message) => setPhase({ kind: "disabled", message })}
      />
    </div>
  );
}
