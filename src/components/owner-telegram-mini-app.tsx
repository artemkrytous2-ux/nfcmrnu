"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Copy, ExternalLink } from "lucide-react";
import { getSupabase } from "@/lib/supabase";

type BotStatus = {
  connected: boolean;
  name: string;
  username: string;
  botLink: string;
  menuUrl: string;
};

const COLLAPSE_KEY = "nfcmenu.owner.telegram-mini-app.collapsed";
const BOTFATHER_URL = "https://t.me/BotFather";

export function OwnerTelegramMiniApp({ startExpanded = false }: { startExpanded?: boolean }) {
  const [collapsed, setCollapsed] = useState(() => (startExpanded ? false : readCollapsed(COLLAPSE_KEY)));
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [token, setToken] = useState("");
  const [stepReady, setStepReady] = useState(false);
  const [error, setError] = useState("");
  const [retryable, setRetryable] = useState(false);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(startExpanded);

  useEffect(() => {
    if (collapsed) return;
    let active = true;
    void ownerAuthorized("/api/owner/telegram-mini-app").then((result) => {
      if (!active) return;
      setLoading(false);
      if (!result.ok) {
        setError(ownerMessage(result.message));
        setRetryable(false);
        setStatus(null);
        return;
      }
      setStatus(readStatus(result.payload));
      setError("");
      setRetryable(false);
    });
    return () => {
      active = false;
    };
  }, [collapsed]);

  const connect = async () => {
    setPending(true);
    setNotice("");
    setError("");
    setRetryable(false);
    const result = await ownerAuthorized("/api/owner/telegram-mini-app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "connect", token }),
    });
    setPending(false);
    if (!result.ok) {
      setError(ownerMessage(result.message));
      setRetryable(result.retry);
      setStepReady(true);
      return;
    }
    const next = readStatus(result.payload);
    if (!next.connected) {
      setError("Не удалось завершить подключение. Повторите попытку.");
      setRetryable(true);
      setStepReady(true);
      return;
    }
    setToken("");
    setStatus(next);
    setNotice("");
  };

  const disconnect = async () => {
    if (!window.confirm("Отключить Telegram-приложение этого заведения?")) return;
    setPending(true);
    setNotice("");
    setError("");
    setRetryable(false);
    const result = await ownerAuthorized("/api/owner/telegram-mini-app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "disconnect" }),
    });
    setPending(false);
    if (!result.ok) {
      setError(ownerMessage(result.message));
      setRetryable(result.retry);
      return;
    }
    setStatus(readStatus(result.payload));
    setStepReady(false);
    setNotice("Приложение отключено.");
  };

  const copyText = async (value: string, okText: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(okText);
      setError("");
    } catch {
      setError("Не удалось скопировать. Скопируйте текст вручную.");
    }
  };

  const showConnectStep = stepReady || token.trim().length > 0 || retryable;

  return (
    <section className="panel-card panel-card-flush mt-6">
      <button
        type="button"
        className="panel-collapse-trigger"
        aria-expanded={!collapsed}
        onClick={() => {
          setCollapsed((current) => {
            const next = !current;
            writeCollapsed(COLLAPSE_KEY, next);
            if (!next) setLoading(true);
            return next;
          });
        }}
      >
        <span className="panel-section-title">Telegram-приложение</span>
        <ChevronDown className={`size-5 shrink-0 text-muted transition-transform ${collapsed ? "" : "rotate-180"}`} />
      </button>
      {collapsed ? null : (
        <div className="grid gap-3 border-t border-line px-4 py-4">
          {loading && !status ? (
            <p className="text-sm leading-6 text-muted">Проверяем подключение…</p>
          ) : status?.connected ? (
            <div className="grid gap-3">
              <p className="text-sm font-semibold text-foreground">Шаг 3. Всё готово</p>
              <p className="text-sm leading-6 text-foreground">{status.name || status.username}</p>
              <p className="text-sm leading-6 text-muted">@{status.username}</p>
              <p className="break-all text-sm leading-6 text-muted">{status.botLink}</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  className="panel-btn panel-btn-primary gap-2"
                  onClick={() => void copyText(status.botLink, "Ссылка скопирована")}
                >
                  <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                  Скопировать ссылку
                </button>
                <a
                  href={status.botLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="panel-btn panel-btn-ghost gap-2 text-center"
                >
                  <ExternalLink className="size-4" aria-hidden="true" strokeWidth={1.75} />
                  Открыть бота
                </a>
              </div>
              <button
                type="button"
                className="panel-btn panel-btn-ghost justify-self-start"
                disabled={pending}
                onClick={() => void disconnect()}
              >
                {pending ? "Отключаем…" : "Отключить"}
              </button>
            </div>
          ) : (
            <div className="grid gap-4">
              <div className="grid gap-2">
                <p className="text-sm font-semibold text-foreground">Шаг 1. Создайте бота</p>
                <p className="text-sm leading-6 text-muted">
                  Создайте собственного Telegram-бота для вашего заведения.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <a
                    href={BOTFATHER_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="panel-btn panel-btn-ghost gap-2"
                    onClick={() => setStepReady(true)}
                  >
                    <ExternalLink className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Открыть BotFather
                  </a>
                  <button
                    type="button"
                    className="panel-btn panel-btn-ghost gap-2"
                    onClick={() => {
                      setStepReady(true);
                      void copyText("/newbot", "Команда /newbot скопирована.");
                    }}
                  >
                    <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Скопировать /newbot
                  </button>
                </div>
                <ol className="grid gap-1 text-sm leading-6 text-muted">
                  <li>1. Откройте BotFather.</li>
                  <li>2. Отправьте команду /newbot.</li>
                  <li>3. Укажите название и username бота.</li>
                  <li>4. Скопируйте полученный токен.</li>
                </ol>
              </div>
              {showConnectStep ? (
                <div className="grid gap-2">
                  <p className="text-sm font-semibold text-foreground">Шаг 2. Подключите бота</p>
                  <label className="grid gap-2 text-sm">
                    <span className="text-muted">Токен бота</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={token}
                      onChange={(event) => setToken(event.target.value)}
                      className="panel-field"
                      placeholder="Вставьте токен из BotFather"
                    />
                  </label>
                  <button
                    type="button"
                    className="panel-btn panel-btn-primary"
                    disabled={pending || token.trim().length < 20}
                    onClick={() => void connect()}
                  >
                    {pending ? "Подключаем…" : retryable ? "Повторить попытку" : "Подключить Telegram"}
                  </button>
                  {pending ? (
                    <p className="text-sm leading-6 text-muted" role="status">
                      Подключаем бота и готовим приложение…
                    </p>
                  ) : null}
                </div>
              ) : (
                <button
                  type="button"
                  className="justify-self-start text-sm text-muted"
                  onClick={() => setStepReady(true)}
                >
                  У меня уже есть токен
                </button>
              )}
            </div>
          )}
          {error ? (
            <p className="text-sm panel-danger-text" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? <p className="text-sm text-muted">{notice}</p> : null}
        </div>
      )}
    </section>
  );
}

function ownerMessage(message: string) {
  if (/\b(webhook|api|secret|environment|database|server|sql|supabase)\b/i.test(message)) {
    return "Не удалось подключить Telegram. Повторите попытку.";
  }
  return message;
}

function readStatus(payload: Record<string, unknown>): BotStatus {
  return {
    connected: payload.connected === true,
    name: typeof payload.name === "string" ? payload.name : "",
    username: typeof payload.username === "string" ? payload.username : "",
    botLink: typeof payload.botLink === "string" ? payload.botLink : "",
    menuUrl: typeof payload.menuUrl === "string" ? payload.menuUrl : "",
  };
}

function readCollapsed(key: string) {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(key) !== "0";
  } catch {
    return true;
  }
}

function writeCollapsed(key: string, collapsed: boolean) {
  try {
    window.localStorage.setItem(key, collapsed ? "1" : "0");
  } catch {
    // ignore
  }
}

async function ownerAuthorized(path: string, init?: RequestInit) {
  try {
    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return { ok: false as const, message: "Войдите снова", retry: false };
    const response = await fetch(path, {
      ...init,
      headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok || !payload || payload.ok !== true) {
      const retry = payload?.retry === true || response.status === 429 || response.status >= 500;
      const fallback =
        response.status === 401 ? "Войдите снова" : "Не удалось выполнить действие. Повторите попытку.";
      return {
        ok: false as const,
        message: typeof payload?.message === "string" ? payload.message : fallback,
        retry,
      };
    }
    return { ok: true as const, payload };
  } catch {
    return { ok: false as const, message: "Нет связи. Повторите попытку.", retry: true };
  }
}
