"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Copy, ExternalLink } from "lucide-react";
import { getSupabase } from "@/lib/supabase";

type TelegramRecipient = {
  id: string;
  label: string;
  linkedAt: string;
  role?: "owner" | "cashier";
};

type PendingLink = {
  deepLink: string;
  expiresAt: string;
  expiresInSeconds: number;
};

const COLLAPSE_KEY = "nfcmenu.owner.telegram.collapsed";

function readCollapsedPreference() {
  // Первая загрузка / SSR: свёрнуто. Явное «0» в localStorage — раскрыто.
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(COLLAPSE_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

function writeCollapsedPreference(collapsed: boolean) {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    // ignore quota / private mode
  }
}

export function OwnerTelegramNotifications({
  startExpanded = false,
  embedded = false,
}: {
  /** When true, open immediately (lazy mount after user click / restored preference). */
  startExpanded?: boolean;
  /** Nested under «Уведомления» — no outer panel chrome. */
  embedded?: boolean;
} = {}) {
  const [recipients, setRecipients] = useState<TelegramRecipient[] | null>(null);
  const [pendingLink, setPendingLink] = useState<PendingLink | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() =>
    embedded || startExpanded ? false : readCollapsedPreference(),
  );
  const ready = true;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pollRef = useRef<number | null>(null);
  const countAtLinkRef = useRef(0);

  const loadRecipients = useCallback(async () => {
    // Without ?role= — owner + cashier bindings in one list (API supports optional filter).
    const result = await ownerAuthorized("/api/owner/telegram/recipients");
    if (!result.ok) {
      setError(result.message);
      setRecipients([]);
      return false;
    }
    const rows = Array.isArray(result.payload.recipients) ? result.payload.recipients : [];
    setRecipients(rows.filter(isTelegramRecipient));
    setError("");
    return true;
  }, []);

  // Load data only after the section is expanded (or restored open).
  useEffect(() => {
    if (collapsed) return;
    const timer = window.setTimeout(() => {
      void loadRecipients();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [collapsed, loadRecipients]);

  useEffect(() => {
    if (!pendingLink) return;
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [pendingLink]);

  useEffect(() => {
    if (!pendingLink) {
      stopPolling(pollRef);
      return;
    }

    const expiresAtMs = Date.parse(pendingLink.expiresAt);
    if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
      const timer = window.setTimeout(() => {
        setPendingLink(null);
        setNotice("Срок ссылки истёк. Создайте новую.");
        stopPolling(pollRef);
      }, 0);
      return () => window.clearTimeout(timer);
    }

    stopPolling(pollRef);
    pollRef.current = window.setInterval(() => {
      void (async () => {
        const result = await ownerAuthorized("/api/owner/telegram/recipients");
        if (!result.ok) return;
        const rows = Array.isArray(result.payload.recipients) ? result.payload.recipients : [];
        const parsed = rows.filter(isTelegramRecipient);
        setRecipients(parsed);
        if (parsed.length > countAtLinkRef.current) {
          setPendingLink(null);
          setNotice("Telegram подключён.");
          stopPolling(pollRef);
        }
      })();
    }, 4000);

    return () => stopPolling(pollRef);
  }, [pendingLink]);

  useEffect(() => {
    if (collapsed) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadRecipients();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [collapsed, loadRecipients]);

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      writeCollapsedPreference(next);
      return next;
    });
  };

  const createLink = async () => {
    setCreating(true);
    setError("");
    setNotice("");
    // Единая ссылка = owner-токен: тот же функционал уведомлений и кнопок заказа.
    // Роль cashier в API/БД сохраняем для уже привязанных аккаунтов.
    const result = await ownerAuthorized("/api/owner/telegram/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "owner" }),
    });
    setCreating(false);

    if (!result.ok) {
      setError(result.message);
      return;
    }

    const pending = parsePendingLink(result.payload);
    if (!pending) {
      setError("Не удалось создать ссылку");
      return;
    }

    countAtLinkRef.current = recipients?.length ?? 0;
    setPendingLink(pending);
    setNowMs(Date.now());
    setNotice("Ссылка создана. Откройте Telegram и нажмите Start.");
  };

  const copyLink = async () => {
    if (!pendingLink) return;
    try {
      await navigator.clipboard.writeText(pendingLink.deepLink);
      setNotice("Ссылка скопирована");
    } catch {
      setError("Не удалось скопировать ссылку");
    }
  };

  const disconnect = async (recipientId: string) => {
    setDisconnectingId(recipientId);
    setError("");
    setNotice("");
    const result = await ownerAuthorized("/api/owner/telegram/recipients", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipientId }),
    });
    setDisconnectingId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice("Получатель отключён");
    await loadRecipients();
  };

  const remainingSeconds = pendingLink
    ? Math.max(0, Math.floor((Date.parse(pendingLink.expiresAt) - nowMs) / 1000))
    : 0;

  useEffect(() => {
    if (!(pendingLink && remainingSeconds <= 0)) return;
    const timer = window.setTimeout(() => {
      setPendingLink(null);
      setNotice("Срок ссылки истёк. Создайте новую.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingLink, remainingSeconds]);

  const body = (
        <div id="owner-telegram-panel" className={embedded ? "grid gap-4" : "panel-collapse-body"}>
          {!embedded ? (
            <p className="panel-muted">
              Одна ссылка для всех сотрудников: подключите Telegram, чтобы получать уведомления о новых
              заказах и работать с ними в боте. Не связано с кнопками «Связаться с кассиром» у гостя (они
              в «Способах оплаты»).
            </p>
          ) : null}
          {error ? (
            <p className="panel-danger-text text-sm leading-6" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="panel-ok-text text-sm leading-6" role="status">
              {notice}
            </p>
          ) : null}

          <div className={embedded ? "grid gap-3" : "panel-nested"}>
            <p className="panel-eyebrow text-accent">Подключить Telegram</p>
            <p className="panel-muted mt-2">
              Нажмите «Подключить Telegram», откройте ссылку в приложении и нажмите{" "}
              <span className="text-foreground">Start</span> у бота. Ссылка одноразовая и действует 20
              минут. Её можно передать любому сотруднику — функционал одинаковый.
            </p>

            {pendingLink ? (
              <div className="mt-4 grid gap-3">
                <p className="text-sm text-foreground">
                  Ссылка действует ещё {formatRemaining(remainingSeconds)}.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <a
                    href={pendingLink.deepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <ExternalLink className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Открыть Telegram
                  </a>
                  <button
                    type="button"
                    onClick={() => void copyLink()}
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Скопировать ссылку
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void loadRecipients()}
                  className="justify-self-start text-sm text-muted"
                >
                  Обновить список
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void createLink()}
                disabled={creating}
                className="panel-btn panel-btn-ghost mt-4 w-full sm:w-auto"
              >
                {creating ? "Создаём ссылку…" : "Подключить Telegram"}
              </button>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <p className="panel-eyebrow text-accent">Подключённые чаты</p>
              <button
                type="button"
                onClick={() => void loadRecipients()}
                className="text-xs text-muted"
              >
                Обновить
              </button>
            </div>

            {recipients === null ? (
              <div className="mt-3 h-20 animate-pulse rounded-2xl bg-background" />
            ) : recipients.length === 0 ? (
              <p className="mt-3 text-sm text-muted">Пока нет подключённых чатов.</p>
            ) : (
              <ul className="mt-3 grid gap-3">
                {recipients.map((recipient) => (
                  <li
                    key={recipient.id}
                    className="flex flex-col gap-3 rounded-2xl border border-line bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold tracking-[-0.02em]">
                        {recipient.label.trim() || "Telegram"}
                      </p>
                      <p className="mt-1 text-[12px] text-muted">
                        Подключён {formatDate(recipient.linkedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={disconnectingId === recipient.id}
                      onClick={() => void disconnect(recipient.id)}
                      className="panel-btn panel-btn-ghost shrink-0"
                    >
                      {disconnectingId === recipient.id ? "Отключаем…" : "Отключить"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
  );

  if (embedded) {
    return body;
  }

  return (
    <section className="panel-card panel-card-flush mt-6">
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-expanded={ready ? !collapsed : false}
        aria-controls="owner-telegram-panel"
        className="panel-collapse-trigger"
      >
        <span className="panel-section-title">Уведомления в Telegram</span>
        <ChevronDown
          className={`size-5 shrink-0 text-muted transition-transform ${collapsed ? "" : "rotate-180"}`}
        />
      </button>
      {!collapsed ? body : null}
    </section>
  );
}

async function ownerAuthorized(path: string, init?: RequestInit) {
  try {
    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return { ok: false as const, message: "Войдите снова" };

    const response = await fetch(path, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok || !payload || payload.ok !== true) {
      return {
        ok: false as const,
        message:
          typeof payload?.message === "string"
            ? payload.message
            : "Не удалось выполнить запрос",
      };
    }
    return { ok: true as const, payload };
  } catch {
    return { ok: false as const, message: "Не удалось выполнить запрос" };
  }
}

function parsePendingLink(payload: Record<string, unknown>): PendingLink | null {
  const deepLink = typeof payload.deepLink === "string" ? payload.deepLink : "";
  const expiresAt = typeof payload.expiresAt === "string" ? payload.expiresAt : "";
  const expiresInSeconds =
    typeof payload.expiresInSeconds === "number" ? payload.expiresInSeconds : 0;
  if (!deepLink || !expiresAt) return null;
  return { deepLink, expiresAt, expiresInSeconds };
}

function isTelegramRecipient(row: unknown): row is TelegramRecipient {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.linkedAt === "string"
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRemaining(totalSeconds: number) {
  const seconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes <= 0) return `${rest} с`;
  return `${minutes} мин ${rest.toString().padStart(2, "0")} с`;
}

function stopPolling(ref: { current: number | null }) {
  if (ref.current != null) {
    window.clearInterval(ref.current);
    ref.current = null;
  }
}
