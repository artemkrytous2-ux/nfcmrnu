"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { AuthFrame, authPrimaryButton, authSecondaryLink } from "@/components/auth-frame";
import { PasswordField } from "@/components/password-field";
import { KassaPwaRegister } from "@/components/kassa-pwa-register";
import { kassaAppHomePath } from "@/lib/kassa-host";
import { ensureKassaSession } from "@/lib/kassa-session";
import { getKassaSupabase } from "@/lib/kassa-supabase";

type PeekOk = {
  login: string;
  displayName: string;
  venueName: string;
  expiresAt: string;
  expiresInSeconds: number;
};

type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "form"; peek: PeekOk }
  | {
      kind: "success";
      venueName: string;
      displayName: string;
      login: string;
      sessionSaved: boolean;
    };

export function KassaInviteActivate({ token }: { token: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/kassa/invites/${encodeURIComponent(token)}`, {
            cache: "no-store",
          });
          const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
          if (!active) return;
          if (!response.ok || !payload || payload.ok !== true) {
            setPhase({
              kind: "error",
              message:
                typeof payload?.message === "string"
                  ? payload.message
                  : "Не удалось проверить приглашение",
            });
            return;
          }
          const peek = parsePeek(payload);
          if (!peek) {
            setPhase({ kind: "error", message: "Не удалось проверить приглашение" });
            return;
          }
          setPhase({ kind: "form", peek });
        } catch {
          if (active) {
            setPhase({ kind: "error", message: "Не удалось проверить приглашение" });
          }
        }
      })();
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [token]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phase.kind !== "form") return;

    if (password !== passwordConfirm) {
      setFormError("Пароли не совпадают");
      return;
    }
    if (password.length < 8 || password.length > 72) {
      setFormError("Пароль должен быть от 8 до 72 символов");
      return;
    }

    setPending(true);
    setFormError("");
    try {
      const response = await fetch(`/api/kassa/invites/${encodeURIComponent(token)}/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, passwordConfirm }),
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok || !payload || payload.ok !== true) {
        setFormError(
          typeof payload?.message === "string" ? payload.message : "Не удалось активировать аккаунт",
        );
        setPending(false);
        return;
      }

      const session = payload.session as
        | {
            access_token?: unknown;
            refresh_token?: unknown;
          }
        | null
        | undefined;

      let sessionSaved = false;
      if (
        session &&
        typeof session.access_token === "string" &&
        typeof session.refresh_token === "string"
      ) {
        const { error } = await getKassaSupabase().auth.setSession({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
        });
        if (!error) {
          const verified = await ensureKassaSession();
          sessionSaved = Boolean(verified?.access_token);
        }
      }

      setPassword("");
      setPasswordConfirm("");
      setPhase({
        kind: "success",
        venueName: typeof payload.venueName === "string" ? payload.venueName : phase.peek.venueName,
        displayName:
          typeof payload.displayName === "string" ? payload.displayName : phase.peek.displayName,
        login: typeof payload.login === "string" ? payload.login : phase.peek.login,
        sessionSaved,
      });
    } catch {
      setFormError("Не удалось активировать аккаунт");
    }
    setPending(false);
  };

  if (phase.kind === "loading") {
    return (
      <>
        <KassaPwaRegister />
        <AuthFrame title="Активация кассы">
          <div className="h-24 animate-pulse rounded-2xl bg-card" />
        </AuthFrame>
      </>
    );
  }

  if (phase.kind === "error") {
    return (
      <>
        <KassaPwaRegister />
        <AuthFrame title="Приглашение недоступно">
          <p className="panel-danger-text text-[15px] leading-6" role="alert">
            {phase.message}
          </p>
          <p className="mt-4 text-sm text-muted">
            Попросите владельца заведения создать новое приглашение в разделе «Кассиры (КАССА)».
          </p>
        </AuthFrame>
      </>
    );
  }

  if (phase.kind === "success") {
    const label = phase.displayName.trim() || phase.login;
    const home = kassaAppHomePath();
    if (!phase.sessionSaved) {
      return (
        <>
          <KassaPwaRegister />
          <AuthFrame title="Аккаунт активирован">
            <p className="panel-ok-text text-[15px] leading-6" role="status">
              Аккаунт «{label}» для «{phase.venueName}» создан. Пароль установлен.
            </p>
            <p className="mt-4 text-sm text-muted">
              Автоматический вход не удался. Войдите с логином{" "}
              <span className="text-foreground">{phase.login}</span> и только что заданным паролем.
              Повторно использовать эту ссылку приглашения не нужно.
            </p>
            <Link href={home} className={`${authPrimaryButton} mt-6 inline-flex justify-center`}>
              Перейти ко входу
            </Link>
          </AuthFrame>
        </>
      );
    }
    return (
      <>
        <KassaPwaRegister />
        <AuthFrame title="Касса активирована">
          <p className="panel-ok-text text-[15px] leading-6" role="status">
            Аккаунт «{label}» для «{phase.venueName}» готов. Сессия сохранена на этом устройстве.
          </p>
          <p className="mt-4 text-sm text-muted">
            Логин: <span className="text-foreground">{phase.login}</span>. Сессия восстановится после
            перезагрузки. Заказы появятся на следующем этапе.
          </p>
          <Link href={home} className={`${authSecondaryLink} mt-6 inline-flex justify-center`}>
            Открыть кассу
          </Link>
        </AuthFrame>
      </>
    );
  }

  const label = phase.peek.displayName.trim() || phase.peek.login;

  return (
    <>
      <KassaPwaRegister />
      <AuthFrame title="Активация кассы">
        <p className="text-[15px] leading-6 text-muted">
          Заведение: <span className="text-foreground">{phase.peek.venueName}</span>
          <br />
          Кассир: <span className="text-foreground">{label}</span>
          <br />
          Логин: <span className="text-foreground">{phase.peek.login}</span>
        </p>
        <p className="mt-3 text-sm text-muted">
          Задайте пароль один раз. Ссылка одноразовая. Не передавайте её другим людям.
        </p>

        <form onSubmit={(event) => void onSubmit(event)} className="mt-6 grid gap-4">
          <PasswordField
            id="kassa-invite-password"
            label="Пароль"
            value={password}
            autoComplete="new-password"
            onChange={setPassword}
          />
          <PasswordField
            id="kassa-invite-password-confirm"
            label="Подтверждение пароля"
            value={passwordConfirm}
            autoComplete="new-password"
            onChange={setPasswordConfirm}
          />
          <p className="text-xs text-muted">Пароль: от 8 до 72 символов.</p>
          {formError ? (
            <p className="panel-danger-text text-sm leading-6" role="alert">
              {formError}
            </p>
          ) : null}
          <button type="submit" disabled={pending} className={authPrimaryButton}>
            {pending ? "Активируем…" : "Активировать и войти"}
          </button>
        </form>
      </AuthFrame>
    </>
  );
}

function parsePeek(payload: Record<string, unknown>): PeekOk | null {
  if (
    typeof payload.login !== "string" ||
    typeof payload.displayName !== "string" ||
    typeof payload.venueName !== "string" ||
    typeof payload.expiresAt !== "string"
  ) {
    return null;
  }
  return {
    login: payload.login,
    displayName: payload.displayName,
    venueName: payload.venueName,
    expiresAt: payload.expiresAt,
    expiresInSeconds:
      typeof payload.expiresInSeconds === "number" ? payload.expiresInSeconds : 0,
  };
}
