"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { AdminInstallPrompt } from "@/components/admin-install-prompt";
import { AdminPanel } from "@/components/admin-panel";
import { authFieldClass, authPrimaryButton, authSecondaryLink } from "@/components/auth-frame";
import { ConnectionRetryPanel } from "@/components/connection-retry-panel";
import { PasswordField } from "@/components/password-field";
import {
  CONNECTION_BOOT_MESSAGE,
  createConnectionBootWatch,
} from "@/lib/connection-boot";
import { getSupabase } from "@/lib/supabase";

type Phase =
  | "checking"
  | "signedOut"
  | "checkingBusiness"
  | "ready"
  | "missing"
  | "error"
  | "connectionError";

export function OwnerGate() {
  const [phase, setPhaseState] = useState<Phase>("checking");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [userId, setUserId] = useState<string | null>(null);
  const [businessId, setBusinessId] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [gateError, setGateError] = useState("");
  const [pending, setPending] = useState(false);
  const signedInUserId = useRef<string | null>(null);
  const phaseRef = useRef<Phase>("checking");
  const businessRequest = useRef(0);
  const attemptRef = useRef(0);
  const runBootRef = useRef<() => void>(() => {});

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  useEffect(() => {
    let active = true;
    let supabase: SupabaseClient;
    try {
      supabase = getSupabase();
    } catch {
      queueMicrotask(() => {
        if (!active) return;
        setGateError("Supabase не настроен. Проверьте .env.local и перезапустите приложение.");
        setPhase("error");
      });
      return () => {
        active = false;
      };
    }
    const watch = createConnectionBootWatch(() => {
      if (!active) return;
      const current = phaseRef.current;
      if (current !== "checking" && current !== "checkingBusiness") return;
      setGateError(CONNECTION_BOOT_MESSAGE);
      setPhase("connectionError");
    });
    const loadBusiness = async (ownerId: string, attempt: number) => {
      const current = ++businessRequest.current;
      try {
        const { data, error } = await supabase
          .from("businesses")
          .select("id")
          .eq("owner_id", ownerId)
          .maybeSingle();

        if (!active || !watch.isCurrent(attempt) || current !== businessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;

        const foundId = data && typeof data.id === "string" ? data.id : null;
        if (error) {
          watch.disarm();
          setBusinessId(null);
          setGateError(CONNECTION_BOOT_MESSAGE);
          setPhase("connectionError");
          return;
        }
        if (data && !foundId) {
          watch.disarm();
          setBusinessId(null);
          setGateError("Не удалось проверить заведение. Обновите страницу.");
          setPhase("error");
          return;
        }

        watch.disarm();
        setGateError("");
        setBusinessId(foundId);
        setPhase(foundId ? "ready" : "missing");
      } catch {
        if (!active || !watch.isCurrent(attempt) || current !== businessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;
        watch.disarm();
        setBusinessId(null);
        setGateError(CONNECTION_BOOT_MESSAGE);
        setPhase("connectionError");
      }
    };

    const applySession = (session: Session | null, attempt: number) => {
      if (!active || !watch.isCurrent(attempt)) return;
      if (isConnectionError(phaseRef.current)) return;

      if (!session) {
        watch.disarm();
        signedInUserId.current = null;
        setUserId(null);
        setBusinessId(null);
        setAccountEmail("");
        setPhase("signedOut");
        return;
      }

      setAccountEmail(session.user.email ?? "");
      // Same user may arrive from getSession + onAuthStateChange — do not disarm
      // or restart loadBusiness while the first boot is still in flight.
      if (signedInUserId.current === session.user.id) return;

      signedInUserId.current = session.user.id;
      setUserId(session.user.id);
      setPhase("checkingBusiness");
      watch.kick(attempt);
      window.setTimeout(() => {
        if (active && watch.isCurrent(attempt)) void loadBusiness(session.user.id, attempt);
      }, 0);
    };

    const runBoot = () => {
      const attempt = watch.beginAttempt();
      attemptRef.current = attempt;
      setGateError("");
      setPhase("checking");
      void supabase.auth
        .getSession()
        .then(({ data }) => {
          applySession(data.session, attempt);
        })
        .catch(() => {
          if (!active || !watch.isCurrent(attempt)) return;
          if (isConnectionError(phaseRef.current)) return;
          watch.disarm();
          setGateError(CONNECTION_BOOT_MESSAGE);
          setPhase("connectionError");
        });
    };
    runBootRef.current = runBoot;

    queueMicrotask(() => {
      if (active) runBoot();
    });

    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      if (isConnectionError(phaseRef.current)) return;
      applySession(session, attemptRef.current);
    });

    return () => {
      active = false;
      watch.dispose();
      data.subscription.unsubscribe();
    };
  }, [setPhase]);

  const retryConnection = () => {
    signedInUserId.current = null;
    runBootRef.current();
  };

  const signIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextEmail = email.trim();
    if (!nextEmail || !password) {
      setFormError("Введите почту и пароль");
      return;
    }

    setPending(true);
    setFormError("");
    const { error } = await getSupabase().auth.signInWithPassword({
      email: nextEmail,
      password,
    });
    setPending(false);

    if (error) setFormError(loginError(error.message));
    else setPassword("");
  };

  const signOut = async () => {
    setPending(true);
    await getSupabase().auth.signOut();
    setPassword("");
    setPending(false);
  };

  if (phase === "connectionError") {
    return <ConnectionRetryPanel message={gateError || CONNECTION_BOOT_MESSAGE} onRetry={retryConnection} />;
  }

  if (phase === "checking" || phase === "checkingBusiness") {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
        <div className="mt-6 h-40 animate-pulse rounded-2xl bg-card" />
      </div>
    );
  }

  if (phase === "error" && !userId) {
    return (
      <div className="mx-auto w-full max-w-md px-5 py-16 sm:px-8">
        <section className="panel-card mt-0">
          <p className="text-sm text-accent" role="alert">
            {gateError}
          </p>
        </section>
      </div>
    );
  }

  if (phase === "signedOut") {
    return (
      <div className="min-h-dvh w-full">
        <AdminInstallPrompt enabled />
        <div className="flex min-h-dvh w-full items-center justify-center px-4 py-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="panel-card mt-0 w-full max-w-md">
            <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <h1 className="panel-h1 mt-6">
              Вход в личный кабинет
            </h1>
            <form onSubmit={signIn} className="mt-6 grid gap-4">
              <label className="grid gap-2 text-[15px]" htmlFor="owner-email">
                <span className="text-muted">Электронная почта</span>
                <input
                  id="owner-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className={authFieldClass}
                  style={{ fontSize: "16px" }}
                />
              </label>
              <PasswordField
                id="owner-password"
                label="Пароль"
                value={password}
                autoComplete="current-password"
                onChange={setPassword}
              />
              <Link href="/admin/recover" className="justify-self-start text-[15px] text-muted">
                Забыли пароль?
              </Link>
              {formError ? (
                <p className="text-[15px] text-accent" role="alert">
                  {formError}
                </p>
              ) : null}
              <button type="submit" disabled={pending} className={authPrimaryButton}>
                {pending ? "Входим…" : "Войти"}
              </button>
            </form>
            <Link href="/#tariffs" className={`${authSecondaryLink} mt-4`}>
              Подключить NFCMENU
            </Link>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div>
      <AdminInstallPrompt enabled={phase === "ready" || phase === "missing" || phase === "error"} />
      {phase === "ready" && userId && businessId ? (
        <AdminPanel businessId={businessId} accountEmail={accountEmail} onSignOut={() => void signOut()} />
      ) : (
        <div className="mx-auto flex w-full max-w-xl items-center justify-end px-4 pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-6">
          <button
            type="button"
            onClick={signOut}
            disabled={pending}
            className="inline-flex h-11 shrink-0 items-center rounded-full border border-line px-3 text-xs text-muted disabled:opacity-60"
          >
            Выйти
          </button>
        </div>
      )}
      {phase === "missing" ? (
        <div className="mx-auto w-full max-w-6xl px-5 pb-16 sm:px-8">
          <section className="panel-card mt-0">
            <h1 className="panel-h1">Заведение пока не создано</h1>
            <p className="panel-muted mt-2 max-w-xl">
              Аккаунт найден, но заведение ещё не создано. Откройте «Попробовать бесплатно», укажите
              название и адрес страницы — или дождитесь, пока администратор NFCMENU привяжет заведение.
            </p>
            <Link href="/try" className={`${authPrimaryButton} mt-6 max-w-xs`}>
              Создать заведение на 14 дней
            </Link>
          </section>
        </div>
      ) : null}
      {phase === "error" ? (
        <div className="mx-auto w-full max-w-6xl px-5 pb-16 sm:px-8">
          <section className="panel-card mt-0">
            <p className="text-sm text-accent" role="alert">
              {gateError}
            </p>
            <button type="button" className={`${authPrimaryButton} mt-6 max-w-xs`} onClick={retryConnection}>
              Повторить
            </button>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function isConnectionError(phase: Phase) {
  return phase === "connectionError";
}

function loginError(message: string) {
  const text = message.toLowerCase();
  if (text.includes("invalid login")) return "Неверная почта или пароль";
  if (text.includes("email not confirmed")) return "Почта ещё не подтверждена";
  return "Не удалось войти. Проверьте почту и пароль.";
}
