"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authFieldClass, authPrimaryButton, authSecondaryLink } from "@/components/auth-frame";
import { ConnectionRetryPanel } from "@/components/connection-retry-panel";
import { PasswordField } from "@/components/password-field";
import {
  CONNECTION_BOOT_MESSAGE,
  createConnectionBootWatch,
} from "@/lib/connection-boot";
import { businessKindChoices, businessKindForCreate, type BusinessKind } from "@/lib/business-kind";
import { isExistingAccountError, validateOwnerAccount } from "@/lib/owner-account";
import { slugFromVenueName } from "@/lib/activation-plans";
import { getSupabase } from "@/lib/supabase";
import {
  normalizeVenueSlug,
  validateVenueName,
  validateVenueSlug,
  venuePublicAbsoluteUrl,
} from "@/lib/venue-slug";

type Phase =
  | "checking"
  | "signedOut"
  | "checkingBusiness"
  | "needsVenue"
  | "creatingVenue"
  | "redirecting"
  | "error"
  | "connectionError";
type Mode = "login" | "register";
type SlugStatus = "idle" | "checking" | "available" | "taken" | "invalid";

const DRAFT_KEY = "nfcmenu.try.venue-draft.v1";

type VenueDraft = {
  name: string;
  slug: string;
  kind: BusinessKind;
};

export function TryGate() {
  const router = useRouter();
  const [phase, setPhaseState] = useState<Phase>("checking");
  const [mode, setMode] = useState<Mode>("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [venueName, setVenueName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [kind, setKind] = useState<BusinessKind>("food");
  const [slugStatus, setSlugStatus] = useState<SlugStatus>("idle");
  const [slugMessage, setSlugMessage] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [formError, setFormError] = useState("");
  const [formNotice, setFormNotice] = useState("");
  const [gateError, setGateError] = useState("");
  const [pending, setPending] = useState(false);
  const [hasSignedInUser, setHasSignedInUser] = useState(false);
  const signedInUserIdRef = useRef<string | null>(null);
  const businessRequest = useRef(0);
  const phaseRef = useRef<Phase>("checking");
  const attemptRef = useRef(0);
  const runBootRef = useRef<() => void>(() => {});
  const accessTokenRef = useRef<string | null>(null);
  const slugCheckSeq = useRef(0);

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
          setPhase("redirecting");
          router.replace("/admin");
          return;
        }

        watch.disarm();
        const draft = readVenueDraft();
        if (draft) {
          setVenueName(draft.name);
          setSlug(draft.slug);
          setKind(draft.kind);
          setSlugTouched(Boolean(draft.slug));
        }
        setPhase("needsVenue");
      } catch {
        if (!active || !watch.isCurrent(attempt) || current !== businessRequest.current) return;
        if (isConnectionError(phaseRef.current)) return;
        watch.disarm();
        setGateError(CONNECTION_BOOT_MESSAGE);
        setPhase("connectionError");
      }
    };

    const applyAuthenticated = async (session: Session, attempt: number) => {
      try {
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
          accessTokenRef.current = null;
          setAccountEmail("");
          setGateError("Сессия не подтверждена. Войдите снова.");
          setPhase("signedOut");
          return;
        }

        accessTokenRef.current = session.access_token;
        setAccountEmail(userData.user.email ?? session.user.email ?? "");
        if (signedInUserIdRef.current === userData.user.id) return;

        rememberSignedInUser(userData.user.id);
        setPhase("checkingBusiness");
        watch.kick(attempt);
        void loadBusiness(userData.user.id, attempt);
      } catch {
        if (!active || !watch.isCurrent(attempt)) return;
        if (isConnectionError(phaseRef.current)) return;
        watch.disarm();
        setGateError(CONNECTION_BOOT_MESSAGE);
        setPhase("connectionError");
      }
    };

    const applySession = (session: Session | null, attempt: number) => {
      if (!active || !watch.isCurrent(attempt)) return;
      if (isConnectionError(phaseRef.current)) return;

      if (!session?.user?.id) {
        watch.disarm();
        clearSignedInUser();
        accessTokenRef.current = null;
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
      accessTokenRef.current = null;
      setGateError("");
      setPhase("checking");

      void (async () => {
        try {
          await establishTrySession();
          if (!active || !watch.isCurrent(attempt)) return;
          if (isConnectionError(phaseRef.current)) return;
          const { data } = await supabase.auth.getSession();
          if (!active || !watch.isCurrent(attempt)) return;
          if (isConnectionError(phaseRef.current)) return;
          applySession(data.session, attempt);
        } catch {
          if (!active || !watch.isCurrent(attempt)) return;
          if (isConnectionError(phaseRef.current)) return;
          watch.disarm();
          setGateError(CONNECTION_BOOT_MESSAGE);
          setPhase("connectionError");
        }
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

  const slugValidationError = slug ? validateVenueSlug(slug) : null;
  const displaySlugStatus: SlugStatus = !slug
    ? "idle"
    : slugValidationError
      ? "invalid"
      : slugStatus;
  const displaySlugMessage = !slug ? "" : slugValidationError ? slugValidationError : slugMessage;

  useEffect(() => {
    if (!slug || validateVenueSlug(slug)) return;

    const seq = ++slugCheckSeq.current;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled || seq !== slugCheckSeq.current) return;
      setSlugStatus("checking");
      setSlugMessage("Проверяем адрес…");
    });

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/try/slug-available?slug=${encodeURIComponent(slug)}`);
          const json = (await response.json().catch(() => null)) as {
            available?: unknown;
            message?: unknown;
          } | null;
          if (cancelled || seq !== slugCheckSeq.current) return;
          if (!response.ok || !json) {
            setSlugStatus("invalid");
            setSlugMessage("Не удалось проверить адрес");
            return;
          }
          if (json.available === true) {
            setSlugStatus("available");
            setSlugMessage("Адрес свободен");
            return;
          }
          setSlugStatus("taken");
          setSlugMessage(
            typeof json.message === "string" && json.message.trim()
              ? json.message.trim()
              : "Такой адрес страницы уже занят",
          );
        } catch {
          if (cancelled || seq !== slugCheckSeq.current) return;
          setSlugStatus("invalid");
          setSlugMessage("Не удалось проверить адрес");
        }
      })();
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [slug]);

  const retryConnection = () => {
    runBootRef.current();
  };

  const onVenueNameChange = (value: string) => {
    setVenueName(value);
    if (!slugTouched) {
      const suggested = slugFromVenueName(value, "venue");
      if (suggested.startsWith("demo-")) {
        setSlug("");
      } else {
        setSlug(suggested);
      }
    }
  };

  const onSlugChange = (value: string) => {
    setSlugTouched(true);
    setSlug(normalizeVenueSlug(value));
  };

  const createVenue = async (token: string) => {
    const nameError = validateVenueName(venueName);
    if (nameError) return { ok: false as const, message: nameError };
    const slugError = validateVenueSlug(slug);
    if (slugError) return { ok: false as const, message: slugError };
    if (!businessKindForCreate(kind)) {
      return { ok: false as const, message: "Выберите тип сайта" };
    }

    const response = await fetch("/api/try/register-business", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: venueName.trim(),
        slug,
        kind,
      }),
    });
    const json = (await response.json().catch(() => null)) as {
      ok?: unknown;
      status?: unknown;
      message?: unknown;
    } | null;

    if (response.ok && json?.ok === true) {
      clearVenueDraft();
      return { ok: true as const };
    }

    const status = typeof json?.status === "string" ? json.status : "";
    const message =
      typeof json?.message === "string" && json.message.trim()
        ? json.message.trim()
        : "Не удалось создать заведение";

    if (status === "already_has_business") {
      clearVenueDraft();
      return { ok: true as const };
    }

    return { ok: false as const, message };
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
    const nameError = validateVenueName(venueName);
    if (nameError) {
      setFormError(nameError);
      return;
    }
    const slugError = validateVenueSlug(slug);
    if (slugError) {
      setFormError(slugError);
      return;
    }
    if (displaySlugStatus === "taken" || displaySlugStatus === "checking") {
      setFormError(
        displaySlugStatus === "checking"
          ? "Дождитесь проверки адреса страницы"
          : "Такой адрес страницы уже занят",
      );
      return;
    }
    if (!businessKindForCreate(kind)) {
      setFormError("Выберите тип сайта");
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

    if (error) {
      setPending(false);
      setFormError(authFormError(error.message, "register", error));
      return;
    }

    const identities = data.user?.identities;
    if (data.user && Array.isArray(identities) && identities.length === 0) {
      setPending(false);
      setFormError("Такая почта уже зарегистрирована. Войдите в аккаунт.");
      setMode("login");
      return;
    }

    writeVenueDraft({ name: venueName.trim(), slug, kind });

    if (!data.session?.access_token) {
      setPending(false);
      setPassword("");
      setFormNotice(
        "Аккаунт создан. Подтвердите почту по ссылке из письма, затем войдите — заведение будет создано сразу после входа.",
      );
      setMode("login");
      return;
    }

    accessTokenRef.current = data.session.access_token;
    setPhase("creatingVenue");
    const created = await createVenue(data.session.access_token);
    setPending(false);
    setPassword("");

    if (!created.ok) {
      setFormError(created.message);
      setPhase("needsVenue");
      return;
    }

    setPhase("redirecting");
    router.replace("/admin");
  };

  const submitVenue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const token = accessTokenRef.current;
    if (!token) {
      setFormError("Сессия истекла. Войдите снова.");
      setPhase("signedOut");
      return;
    }
    const nameError = validateVenueName(venueName);
    if (nameError) {
      setFormError(nameError);
      return;
    }
    const slugError = validateVenueSlug(slug);
    if (slugError) {
      setFormError(slugError);
      return;
    }
    if (displaySlugStatus === "taken" || displaySlugStatus === "checking") {
      setFormError(
        displaySlugStatus === "checking"
          ? "Дождитесь проверки адреса страницы"
          : "Такой адрес страницы уже занят",
      );
      return;
    }

    setPending(true);
    setFormError("");
    setPhase("creatingVenue");
    const created = await createVenue(token);
    setPending(false);

    if (!created.ok) {
      setFormError(created.message);
      setPhase("needsVenue");
      return;
    }

    setPhase("redirecting");
    router.replace("/admin");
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

  if (
    phase === "checking" ||
    phase === "checkingBusiness" ||
    phase === "redirecting" ||
    phase === "creatingVenue"
  ) {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
        <div className="mt-6 h-40 animate-pulse rounded-3xl bg-card" />
        {phase === "redirecting" ? (
          <p className="mt-4 text-sm text-muted">Открываем личный кабинет…</p>
        ) : null}
        {phase === "creatingVenue" ? (
          <p className="mt-4 text-sm text-muted">Создаём заведение и подключаем 14 дней…</p>
        ) : null}
      </div>
    );
  }

  if (phase === "error" && !hasSignedInUser) {
    return (
      <div className="mx-auto w-full max-w-md px-5 py-16 sm:px-8">
        <section className="panel-card mt-0">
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

  if (phase === "needsVenue") {
    return (
      <div className="min-h-dvh w-full">
        <div className="flex min-h-dvh w-full items-center justify-center px-4 py-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="panel-card mt-0 w-full max-w-md">
            <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <h1 className="panel-h1 mt-6">Создайте заведение</h1>
            <p className="mt-3 text-[15px] leading-6 text-muted">
              {accountEmail ? (
                <>
                  Аккаунт <span className="text-foreground">{accountEmail}</span> готов. Укажите название и адрес
                  страницы — сразу откроется полный доступ на 14 дней.
                </>
              ) : (
                <>Укажите название и адрес страницы — сразу откроется полный доступ на 14 дней.</>
              )}
            </p>
            <form onSubmit={(event) => void submitVenue(event)} className="mt-6 grid gap-4">
              <VenueFields
                venueName={venueName}
                slug={slug}
                kind={kind}
                slugStatus={displaySlugStatus}
                slugMessage={displaySlugMessage}
                onVenueNameChange={onVenueNameChange}
                onSlugChange={onSlugChange}
                onKindChange={setKind}
              />
              {formError ? (
                <p className="text-[15px] text-accent" role="alert">
                  {formError}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={pending || displaySlugStatus === "taken" || displaySlugStatus === "checking"}
                className={authPrimaryButton}
              >
                {pending ? "Создаём…" : "Открыть на 14 дней"}
              </button>
            </form>
            <button
              type="button"
              onClick={() => void signOut()}
              className="mt-4 inline-flex justify-center text-[15px] text-muted"
            >
              Выйти
            </button>
          </section>
        </div>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <section className="panel-card mt-0">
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

  if (phase === "signedOut") {
    return (
      <div className="min-h-dvh w-full">
        <div className="flex min-h-dvh w-full items-center justify-center px-4 py-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="panel-card mt-0 w-full max-w-md">
            <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <h1 className="panel-h1 mt-6">
              {mode === "register" ? "Попробовать бесплатно" : "Вход"}
            </h1>
            <p className="mt-3 text-[15px] leading-6 text-muted">
              {mode === "register"
                ? "Создайте аккаунт и настоящее заведение. Полный доступ к NFCMENU на 14 дней — без демо-ограничений."
                : "Войдите, чтобы открыть кабинет своего заведения."}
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

            <form
              onSubmit={mode === "register" ? (event) => void signUp(event) : (event) => void signIn(event)}
              className="mt-6 grid gap-4"
            >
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
              {mode === "register" ? (
                <VenueFields
                  venueName={venueName}
                  slug={slug}
                  kind={kind}
                  slugStatus={displaySlugStatus}
                  slugMessage={displaySlugMessage}
                  onVenueNameChange={onVenueNameChange}
                  onSlugChange={onSlugChange}
                  onKindChange={setKind}
                />
              ) : null}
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
              <button
                type="submit"
                disabled={
                  pending ||
                  (mode === "register" &&
                    (displaySlugStatus === "taken" || displaySlugStatus === "checking"))
                }
                className={authPrimaryButton}
              >
                {pending
                  ? mode === "register"
                    ? "Создаём…"
                    : "Входим…"
                  : mode === "register"
                    ? "Создать заведение на 14 дней"
                    : "Войти"}
              </button>
              {mode === "login" ? (
                <Link href="/try/recover" className="justify-self-center text-[15px] text-muted">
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

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <div className="h-12 w-56 animate-pulse rounded-2xl bg-card" />
      <div className="mt-6 h-40 animate-pulse rounded-3xl bg-card" />
    </div>
  );
}

function VenueFields({
  venueName,
  slug,
  kind,
  slugStatus,
  slugMessage,
  onVenueNameChange,
  onSlugChange,
  onKindChange,
}: {
  venueName: string;
  slug: string;
  kind: BusinessKind;
  slugStatus: SlugStatus;
  slugMessage: string;
  onVenueNameChange: (value: string) => void;
  onSlugChange: (value: string) => void;
  onKindChange: (value: BusinessKind) => void;
}) {
  const publicUrlPreview = venuePublicAbsoluteUrl(slug);
  const slugTone =
    slugStatus === "available"
      ? "text-accent"
      : slugStatus === "taken" || slugStatus === "invalid"
        ? "text-accent"
        : "text-muted";

  return (
    <div className="grid gap-4">
      <label className="grid gap-2 text-[15px]" htmlFor="try-venue-name">
        <span className="text-muted">Название заведения</span>
        <input
          id="try-venue-name"
          type="text"
          autoComplete="organization"
          value={venueName}
          onChange={(event) => onVenueNameChange(event.target.value)}
          className={authFieldClass}
          style={{ fontSize: "16px" }}
        />
      </label>
      <label className="grid gap-2 text-[15px]" htmlFor="try-slug">
        <span className="text-muted">Адрес страницы</span>
        <input
          id="try-slug"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={slug}
          onChange={(event) => onSlugChange(event.target.value)}
          className={authFieldClass}
          style={{ fontSize: "16px" }}
          placeholder="coffee-house"
        />
        <span className="text-[13px] leading-5 text-muted">
          Публичная ссылка:{" "}
          <span className="break-all text-foreground">{publicUrlPreview}</span>
        </span>
        {slugMessage ? <span className={`text-[13px] leading-5 ${slugTone}`}>{slugMessage}</span> : null}
      </label>
      <label className="grid gap-2 text-[15px]" htmlFor="try-kind">
        <span className="text-muted">Тип сайта</span>
        <select
          id="try-kind"
          value={kind}
          onChange={(event) => onKindChange(businessKindForCreate(event.target.value) ?? "food")}
          className={authFieldClass}
          style={{ fontSize: "16px" }}
        >
          {businessKindChoices.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function isConnectionError(phase: Phase) {
  return phase === "connectionError";
}

function tryRedirectUrl() {
  return `${window.location.origin}/try`;
}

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

function readVenueDraft(): VenueDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VenueDraft>;
    const name = typeof parsed.name === "string" ? parsed.name : "";
    const slug = normalizeVenueSlug(parsed.slug);
    const kind = businessKindForCreate(parsed.kind) ?? "food";
    if (!name && !slug) return null;
    return { name, slug, kind };
  } catch {
    return null;
  }
}

function writeVenueDraft(draft: VenueDraft) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    /* ignore quota */
  }
}

function clearVenueDraft() {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
}
