"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authFieldClass, authPrimaryButton, authSecondaryLink } from "@/components/auth-frame";
import { ConnectionRetryPanel } from "@/components/connection-retry-panel";
import { DemoEditor } from "@/components/demo-editor";
import { PasswordField } from "@/components/password-field";
import {
  CONNECTION_BOOT_MESSAGE,
  createConnectionBootWatch,
} from "@/lib/connection-boot";
import { isExistingAccountError, validateOwnerAccount } from "@/lib/owner-account";
import { getSupabase } from "@/lib/supabase";

type Phase =
  | "checking"
  | "signedOut"
  | "checkingBusiness"
  | "demoReady"
  | "redirecting"
  | "error"
  | "connectionError";
type Mode = "login" | "register";

export function TryGate() {
  const router = useRouter();
  const [phase, setPhaseState] = useState<Phase>("checking");
  const [mode, setMode] = useState<Mode>("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [demoUserId, setDemoUserId] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [formNotice, setFormNotice] = useState("");
  const [gateError, setGateError] = useState("");
  const [pending, setPending] = useState(false);
  /** Mirror of signedInUserIdRef for render branches (refs must not be read during render). */
  const [hasSignedInUser, setHasSignedInUser] = useState(false);
  const signedInUserIdRef = useRef<string | null>(null);
  const businessRequest = useRef(0);
  const phaseRef = useRef<Phase>("checking");
  const attemptRef = useRef(0);
  const runBootRef = useRef<() => void>(() => {});

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const clearSignedInUser = useCallback(() => {
    signedInUserIdRef.current = null;
    setHasSignedInUser(false);
  }, []);

  const rememberSignedInUser = useCallback((userId: string) => {
    signedInUserIdRef.current = userId;
    setHasSignedInUser(true);
  }, []);

  useEffect(() => {
    let active = true;
    let supabase: SupabaseClient;
    try {
      supabase = getSupabase();
    } catch {
      // Defer: avoid synchronous setState inside the effect body (react-hooks/set-state-in-effect).
      queueMicrotask(() => {
        if (!active) return;
        setGateError("Supabase не настроен. Проверьте .env.local и перезапустите приложение.");
        setPhase("error");
      });
      return;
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
        setGateError(CONNECTION_BOOT_MESSAGE);
        setPhase("connectionError");
        return;
      }
      if (data && !foundId) {
        watch.disarm();
        setGateError("Не удалось проверить заведение. Обновите страницу.");
        setPhase("error");
        return;
      }

      setGateError("");
      if (foundId) {
        watch.disarm();
        setDemoUserId(null);
        setPhase("redirecting");
        router.replace("/admin");
        return;
      }

      watch.disarm();
      setDemoUserId(ownerId);
      setPhase("demoReady");
    };

    const applyAuthenticated = async (session: Session, attempt: number) => {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (!active || !watch.isCurrent(attempt)) return;
      if (isConnectionError(phaseRef.current)) return;

      if (userError) {
        watch.disarm();
        setGateError(CONNECTION_BOOT_MESSAGE);
        setPhase("connectionError");
        return;
      }
      if (!userData.user || userData.user.id !== session.user.id) {
        watch.disarm();
        clearSignedInUser();
        setAccountEmail("");
        setGateError("Сессия не подтверждена. Войдите снова.");
        setPhase("signedOut");
        return;
      }

      setAccountEmail(userData.user.email ?? session.user.email ?? "");
      if (signedInUserIdRef.current === userData.user.id) return;

      rememberSignedInUser(userData.user.id);
      setPhase("checkingBusiness");
      watch.kick(attempt);
      void loadBusiness(userData.user.id, attempt);
    };

    const applySession = (session: Session | null, attempt: number) => {
      if (!active || !watch.isCurrent(attempt)) return;
      if (isConnectionError(phaseRef.current)) return;

      if (!session?.user?.id) {
        watch.disarm();
        clearSignedInUser();
        setDemoUserId(null);
        setAccountEmail("");
        setGateError("");
        setPhase("signedOut");
        return;
      }
      void applyAuthenticated(session, attempt);
    };

    const runBoot = () => {
      const attempt = watch.beginAttempt();
      attemptRef.current = attempt;
      clearSignedInUser();
      setGateError("");
      setPhase("checking");

      void (async () => {
        await establishTrySession();
        if (!active || !watch.isCurrent(attempt)) return;
        if (isConnectionError(phaseRef.current)) return;
        const { data } = await supabase.auth.getSession();
        if (!active || !watch.isCurrent(attempt)) return;
        if (isConnectionError(phaseRef.current)) return;
        applySession(data.session, attempt);
      })();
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
  }, [router, setPhase, clearSignedInUser, rememberSignedInUser]);

  const retryConnection = () => {
    runBootRef.current();
  };

  const signIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const account = validateOwnerAccount(email, password);
    if (typeof account === "string") {
      setFormError(tryAccountMessage(account));
      setFormNotice("");
      return;
    }

    setPending(true);
    setFormError("");
    setFormNotice("");
    const { error } = await getSupabase().auth.signInWithPassword({
      email: account.email,
      password,
    });
    setPending(false);

    if (error) {
      setFormError(authFormError(error.message, "login"));
      return;
    }
    setPassword("");
  };

  const signUp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const account = validateOwnerAccount(email, password);
    if (typeof account === "string") {
      setFormError(tryAccountMessage(account));
      setFormNotice("");
      return;
    }

    setPending(true);
    setFormError("");
    setFormNotice("");

    const { data, error } = await getSupabase().auth.signUp({
      email: account.email,
      password,
      options: {
        emailRedirectTo: tryRedirectUrl(),
      },
    });
    setPending(false);

    if (error) {
      setFormError(authFormError(error.message, "register", error));
      return;
    }

    const identities = data.user?.identities;
    if (data.user && Array.isArray(identities) && identities.length === 0) {
      setFormError("Такая почта уже зарегистрирована. Войдите в аккаунт.");
      setMode("login");
      return;
    }

    if (!data.session) {
      setPassword("");
      setFormNotice(
        "Аккаунт создан. Подтвердите почту по ссылке из письма, затем войдите. Заведение при регистрации не создаётся.",
      );
      setMode("login");
      return;
    }

    setPassword("");
  };

  const signOut = async () => {
    setPending(true);
    await getSupabase().auth.signOut();
    setPassword("");
    setFormNotice("");
    setPending(false);
  };

  if (phase === "connectionError") {
    return (
      <ConnectionRetryPanel message={gateError || CONNECTION_BOOT_MESSAGE} onRetry={retryConnection} />
    );
  }

  if (phase === "checking" || phase === "checkingBusiness" || phase === "redirecting") {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
        <div className="mt-6 h-40 animate-pulse rounded-3xl bg-card" />
        {phase === "redirecting" ? (
          <p className="mt-4 text-sm text-muted">У вас уже есть заведение — открываем кабинет…</p>
        ) : null}
      </div>
    );
  }

  if (phase === "error" && !hasSignedInUser) {
    return (
      <div className="mx-auto w-full max-w-md px-5 py-16 sm:px-8">
        <section className="rounded-3xl border border-line bg-card p-6 sm:p-8">
          <p className="text-sm text-accent" role="alert">
            {gateError}
          </p>
          <Link href="/" className={`${authSecondaryLink} mt-6`}>
            На главную
          </Link>
        </section>
      </div>
    );
  }

  if (phase === "signedOut") {
    return (
      <div className="min-h-dvh w-full">
        <div className="flex min-h-dvh w-full items-center justify-center px-4 py-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="panel-card mt-0 w-full max-w-md">
            <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <h1 className="panel-h1 mt-6">
              {mode === "register" ? "Попробовать бесплатно" : "Вход в демо"}
            </h1>
            <p className="mt-3 text-[15px] leading-6 text-muted">
              {mode === "register"
                ? "Создайте аккаунт, чтобы открыть персональную демоверсию. Настоящее заведение при регистрации не создаётся."
                : "Войдите в аккаунт, чтобы продолжить персональную демоверсию."}
            </p>

            <div className="mt-5 grid grid-cols-2 gap-2 rounded-full border border-line p-1">
              <button
                type="button"
                onClick={() => {
                  setMode("register");
                  setFormError("");
                  setFormNotice("");
                }}
                className={`h-10 rounded-full text-sm font-medium transition-colors ${
                  mode === "register" ? "bg-accent text-[#062117]" : "text-muted"
                }`}
              >
                Регистрация
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setFormError("");
                  setFormNotice("");
                }}
                className={`h-10 rounded-full text-sm font-medium transition-colors ${
                  mode === "login" ? "bg-accent text-[#062117]" : "text-muted"
                }`}
              >
                Вход
              </button>
            </div>

            <form onSubmit={mode === "register" ? signUp : signIn} className="mt-6 grid gap-4">
              <label className="grid gap-2 text-[15px]" htmlFor="try-email">
                <span className="text-muted">Электронная почта</span>
                <input
                  id="try-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className={authFieldClass}
                  style={{ fontSize: "16px" }}
                />
              </label>
              <PasswordField
                id="try-password"
                label="Пароль"
                value={password}
                autoComplete={mode === "register" ? "new-password" : "current-password"}
                onChange={setPassword}
              />
              {formError ? (
                <p className="text-[15px] text-accent" role="alert">
                  {formError}
                </p>
              ) : null}
              {formNotice ? (
                <p className="text-[15px] text-muted" role="status">
                  {formNotice}
                </p>
              ) : null}
              {mode === "register" ? (
                <p className="rounded-2xl border border-accent/40 bg-accent/10 px-3 py-3 text-[13px] leading-5 text-foreground">
                  После регистрации на вашу почту придёт письмо от Supabase для подтверждения email. Откройте
                  письмо и перейдите по ссылке, чтобы активировать аккаунт и начать пользоваться бесплатной
                  демоверсией NFCMENU.
                </p>
              ) : null}
              <button type="submit" disabled={pending} className={authPrimaryButton}>
                {pending
                  ? mode === "register"
                    ? "Создаём…"
                    : "Входим…"
                  : mode === "register"
                    ? "Создать аккаунт"
                    : "Войти"}
              </button>
              {mode === "login" ? (
                <Link
                  href="/try/recover"
                  className="justify-self-center text-[15px] text-muted"
                >
                  Забыли пароль?
                </Link>
              ) : null}
            </form>

            <Link href="/admin" className={`${authSecondaryLink} mt-4`}>
              Уже есть заведение? Войти в кабинет
            </Link>
            <Link href="/" className="mt-3 inline-flex justify-center text-[15px] text-muted">
              На главную
            </Link>
          </section>
        </div>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <section className="rounded-3xl border border-line bg-card p-6 sm:p-8">
          <p className="text-sm text-accent" role="alert">
            {gateError}
          </p>
          <button type="button" className={`${authPrimaryButton} mt-6 max-w-xs`} onClick={retryConnection}>
            Повторить
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="mt-4 inline-flex h-10 items-center rounded-full border border-line px-4 text-sm"
          >
            Выйти
          </button>
        </section>
      </div>
    );
  }

  if (phase === "demoReady" && demoUserId) {
    return (
      <DemoEditor
        userId={demoUserId}
        accountEmail={accountEmail}
        onSignOut={() => void signOut()}
      />
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
      <div className="mt-6 h-40 animate-pulse rounded-3xl bg-card" />
    </div>
  );
}

function isConnectionError(phase: Phase) {
  return phase === "connectionError";
}

function tryRedirectUrl() {
  return `${window.location.origin}/try`;
}

/** Подтверждение почты / PKCE: клиент создан с detectSessionInUrl=false, поэтому разбираем URL вручную. */
async function establishTrySession() {
  if (typeof window === "undefined") return false;
  const supabase = getSupabase();
  const url = new URL(window.location.href);
  const code = url.searchParams.get("code");
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    window.history.replaceState({}, "", "/try");
    return !error;
  }

  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const accessToken = hash.get("access_token");
  const refreshToken = hash.get("refresh_token");
  if (accessToken && refreshToken) {
    const { error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    window.history.replaceState({}, "", "/try");
    return !error;
  }

  return false;
}

function tryAccountMessage(message: string) {
  if (message.includes("от 8 до 72")) return "Пароль должен быть от 8 до 72 символов";
  if (message.includes("корректную почту")) return "Введите корректную электронную почту";
  return "Введите почту и пароль";
}

function authFormError(
  message: string,
  mode: Mode,
  error?: { message?: string; code?: string; status?: number },
) {
  if (error && isExistingAccountError(error)) {
    return "Такая почта уже зарегистрирована. Войдите в аккаунт.";
  }
  const text = message.toLowerCase();
  if (text.includes("invalid login")) return "Неверная почта или пароль";
  if (text.includes("email not confirmed")) {
    return "Почта ещё не подтверждена. Откройте ссылку из письма и войдите снова.";
  }
  if (text.includes("already") && text.includes("registered")) {
    return "Такая почта уже зарегистрирована. Войдите в аккаунт.";
  }
  if (text.includes("password") && (text.includes("weak") || text.includes("least"))) {
    return "Пароль слишком простой. Используйте не менее 8 символов.";
  }
  if (text.includes("rate") || text.includes("too many")) {
    return "Слишком много попыток. Подождите немного и повторите.";
  }
  return mode === "register"
    ? "Не удалось создать аккаунт. Проверьте почту и пароль."
    : "Не удалось войти. Проверьте почту и пароль.";
}
