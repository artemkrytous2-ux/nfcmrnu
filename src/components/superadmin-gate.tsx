"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { SuperadminHome } from "@/components/superadmin-home";
import { SuperadminInboxBell } from "@/components/superadmin-inbox-bell";
import { authFieldClass, authPrimaryButton } from "@/components/auth-frame";
import { ConnectionRetryPanel } from "@/components/connection-retry-panel";
import {
  CONNECTION_BOOT_MESSAGE,
  createConnectionBootWatch,
} from "@/lib/connection-boot";
import { getSupabase } from "@/lib/supabase";

type Phase = "checking" | "signedOut" | "allowed" | "denied" | "error" | "connectionError";

type SessionStatus = "superadmin" | "forbidden" | "anonymous" | "error";

export function SuperadminGate() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [formError, setFormError] = useState("");
  const [gateError, setGateError] = useState("");
  const [pending, setPending] = useState(false);
  const signedInUserId = useRef<string | null>(null);
  const phaseRef = useRef<Phase>("checking");
  const accessRequest = useRef(0);
  const attemptRef = useRef(0);
  const runBootRef = useRef<() => void>(() => {});

  phaseRef.current = phase;

  useEffect(() => {
    let active = true;
    let supabase: SupabaseClient;
    try {
      supabase = getSupabase();
    } catch {
      setGateError("Supabase не настроен. Проверьте .env.local и перезапустите приложение.");
      setPhase("error");
      return;
    }

    const watch = createConnectionBootWatch(() => {
      if (!active) return;
      if (phaseRef.current !== "checking") return;
      setGateError(CONNECTION_BOOT_MESSAGE);
      setPhase("connectionError");
    });

    const confirmAccess = async (attempt: number) => {
      const current = ++accessRequest.current;
      try {
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (!active || !watch.isCurrent(attempt) || current !== accessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;

        if (userError || !userData.user) {
          // Network/API failure — keep tokens; show retry. Do not treat as signed out.
          if (userError) {
            watch.disarm();
            setGateError(CONNECTION_BOOT_MESSAGE);
            setPhase("connectionError");
            return;
          }
          watch.disarm();
          signedInUserId.current = null;
          setAccountEmail("");
          setPhase("signedOut");
          return;
        }

        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!active || !watch.isCurrent(attempt) || current !== accessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;

        if (!token) {
          watch.disarm();
          signedInUserId.current = null;
          setPhase("signedOut");
          return;
        }

        let response: Response;
        try {
          response = await fetch("/api/superadmin/session", {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          });
        } catch {
          if (!active || !watch.isCurrent(attempt) || current !== accessRequest.current) return;
          watch.disarm();
          setGateError(CONNECTION_BOOT_MESSAGE);
          setPhase("connectionError");
          return;
        }

        const payload = (await response.json().catch(() => null)) as { status?: SessionStatus } | null;
        if (!active || !watch.isCurrent(attempt) || current !== accessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;

        if (payload?.status === "superadmin") {
          watch.disarm();
          setGateError("");
          setPhase("allowed");
          return;
        }
        if (payload?.status === "forbidden") {
          watch.disarm();
          setGateError("");
          setPhase("denied");
          return;
        }
        if (payload?.status === "anonymous") {
          watch.disarm();
          signedInUserId.current = null;
          setPhase("signedOut");
          return;
        }

        watch.disarm();
        setGateError(CONNECTION_BOOT_MESSAGE);
        setPhase("connectionError");
      } catch {
        if (!active || !watch.isCurrent(attempt) || current !== accessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;
        watch.disarm();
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
        setAccountEmail("");
        setPhase("signedOut");
        return;
      }

      setAccountEmail(session.user.email ?? "");
      if (signedInUserId.current === session.user.id) return;

      signedInUserId.current = session.user.id;
      setPhase("checking");
      watch.kick(attempt);
      window.setTimeout(() => {
        if (active && watch.isCurrent(attempt)) void confirmAccess(attempt);
      }, 0);
    };

    const runBoot = () => {
      const attempt = watch.beginAttempt();
      attemptRef.current = attempt;
      signedInUserId.current = null;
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

    runBoot();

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
  }, []);

  const retryConnection = () => {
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
    signedInUserId.current = null;
    await getSupabase().auth.signOut();
    setPassword("");
    setPending(false);
  };

  if (phase === "connectionError") {
    return <ConnectionRetryPanel message={gateError || CONNECTION_BOOT_MESSAGE} onRetry={retryConnection} />;
  }

  if (phase === "checking") {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
        <div className="mt-6 h-40 animate-pulse rounded-2xl bg-card" />
      </div>
    );
  }

  if (phase === "error" && !accountEmail) {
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
      <div className="min-h-dvh w-full overflow-y-auto">
        <div className="flex min-h-dvh w-full items-center justify-center px-4 py-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="panel-card mt-0 w-full max-w-md">
            <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <h1 className="panel-h1 mt-6">
              Вход для администратора
            </h1>
            <p className="mt-4 text-[15px] leading-6 text-muted">
              Страница только для администратора NFCMENU. Регистрации на сайте нет.
            </p>
            <form onSubmit={signIn} className="mt-6 grid gap-4">
              <label className="grid gap-2 text-[15px]">
                <span className="text-muted">Электронная почта</span>
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className={authFieldClass}
                />
              </label>
              <label className="grid gap-2 text-[15px]">
                <span className="text-muted">Пароль</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className={authFieldClass}
                />
              </label>
              {formError ? (
                <p className="text-sm text-accent" role="alert">
                  {formError}
                </p>
              ) : null}
              <button type="submit" disabled={pending} className={authPrimaryButton}>
                {pending ? "Входим…" : "Войти"}
              </button>
            </form>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-w-0"
      style={{
        ["--sa-header-h" as string]: "calc(3.5rem + env(safe-area-inset-top, 0px))",
      }}
    >
      <header className="sticky top-0 z-40 border-b border-line bg-background/95 pt-[env(safe-area-inset-top,0px)] backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8">
          <div className="min-w-0">
            <Link href="/" className="block text-[12px] font-extrabold tracking-[0.04em] text-accent uppercase sm:text-[13px]">
              NFCMENU
            </Link>
            <p className="truncate text-sm font-semibold leading-tight text-foreground">Админ-панель</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {phase === "allowed" ? <SuperadminInboxBell /> : null}
            <p className="panel-muted hidden max-w-[12rem] truncate text-sm lg:block">
              {accountEmail || "Администратор"}
            </p>
            <button
              type="button"
              onClick={signOut}
              disabled={pending}
              className="panel-btn panel-btn-ghost h-9 shrink-0 px-2.5 text-sm sm:px-3"
            >
              Выйти
            </button>
          </div>
        </div>
      </header>
      {phase === "allowed" ? <SuperadminHome /> : null}
      {phase === "denied" ? (
        <div className="mx-auto w-full max-w-6xl px-5 pb-16 sm:px-8">
          <section className="panel-card mt-0">
            <h1 className="panel-h1">Доступ запрещён</h1>
            <p className="panel-muted mt-2 max-w-xl">
              Этот аккаунт не является администратором NFCMENU.
            </p>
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
