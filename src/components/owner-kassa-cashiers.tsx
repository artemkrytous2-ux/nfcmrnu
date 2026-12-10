"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { ChevronDown, Copy, Share2 } from "lucide-react";
import { getSupabase } from "@/lib/supabase";

type CashierRow = {
  id: string;
  login: string;
  displayName: string;
  active: boolean;
  createdAt: string;
  disabledAt: string | null;
};

type CreatedInvite = {
  inviteUrl: string;
  login: string;
  displayName: string;
  venueSlug: string;
  expiresAt: string;
  expiresInSeconds: number;
};

const COLLAPSE_KEY = "nfcmenu.owner.kassa-cashiers.collapsed";

function readCollapsedPreference() {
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
    // ignore
  }
}

/**
 * Owner KASSA cashiers — create invite (cashier sets password), list active only.
 * Disable revokes access via existing RPC; row leaves the management list (active=false).
 * Orders history is untouched (no FK from orders → cashier_accounts).
 */
export function OwnerKassaCashiers({
  startExpanded = false,
  embedded = false,
  venueSlug = "",
}: {
  startExpanded?: boolean;
  embedded?: boolean;
  /** Public venue code (slug) for cashier login. */
  venueSlug?: string;
} = {}) {
  const [cashiers, setCashiers] = useState<CashierRow[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [collapsed, setCollapsed] = useState(() =>
    embedded || startExpanded ? false : readCollapsedPreference(),
  );
  const [showForm, setShowForm] = useState(false);
  const [login, setLogin] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copyAck, setCopyAck] = useState("");
  const [shareBusy, setShareBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [inviteDeadlineMs, setInviteDeadlineMs] = useState<number | null>(null);
  const copyAckTimerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    const result = await ownerAuthorized("/api/owner/cashiers");
    if (!result.ok) {
      setError(result.message);
      setCashiers([]);
      return;
    }
    const rows = Array.isArray(result.payload.cashiers) ? result.payload.cashiers : [];
    // Management list: only acting cashiers (disabled stay in DB for audit / invite FK).
    setCashiers(rows.filter(isCashierRow).filter((row) => row.active));
    setError("");
  }, []);

  useEffect(() => {
    if (collapsed) return;
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [collapsed, load]);

  useEffect(() => {
    if (!created) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const { generateMarketingQr } = await import("@/lib/marketing-qr-generate");
          const assets = await generateMarketingQr(created.inviteUrl, { width: 220, margin: 2 });
          if (active) setQrDataUrl(assets.png);
        } catch {
          if (active) setQrDataUrl(null);
        }
      })();
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [created]);

  useEffect(() => {
    if (!created) return;
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [created]);

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      writeCollapsedPreference(next);
      return next;
    });
  };

  const createInvite = async () => {
    setCreating(true);
    setError("");
    setNotice("");
    const result = await ownerAuthorized("/api/owner/cashiers/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login, displayName }),
    });
    setCreating(false);

    if (!result.ok) {
      setError(result.message);
      return;
    }

    const inviteUrl = typeof result.payload.inviteUrl === "string" ? result.payload.inviteUrl : "";
    const expiresAt = typeof result.payload.expiresAt === "string" ? result.payload.expiresAt : "";
    const nextLogin = typeof result.payload.login === "string" ? result.payload.login : login;
    const nextName =
      typeof result.payload.displayName === "string" ? result.payload.displayName : displayName;
    const expiresInSeconds =
      typeof result.payload.expiresInSeconds === "number" ? result.payload.expiresInSeconds : 0;
    const slug =
      (typeof result.payload.venueSlug === "string" && result.payload.venueSlug.trim()) ||
      venueSlug.trim();

    if (!inviteUrl || !expiresAt) {
      setError("Не удалось создать приглашение");
      return;
    }
    if (!slug) {
      setError("Не удалось определить код заведения. Обновите страницу.");
      return;
    }

    setQrDataUrl(null);
    setCopyAck("");
    const safeSeconds = Number.isFinite(expiresInSeconds) ? Math.max(1, expiresInSeconds) : 48 * 60 * 60;
    const createdAtMs = Date.now();
    setInviteDeadlineMs(createdAtMs + safeSeconds * 1000);
    setCreated({
      inviteUrl,
      login: nextLogin,
      displayName: nextName,
      venueSlug: slug,
      expiresAt,
      expiresInSeconds: safeSeconds,
    });
    setShowForm(false);
    setLogin("");
    setDisplayName("");
    setNotice("Кассир создан. Передайте код заведения и логин.");
    setNowMs(createdAtMs);
    await load();
  };

  const clearCopyAckTimer = () => {
    if (copyAckTimerRef.current != null) {
      window.clearTimeout(copyAckTimerRef.current);
      copyAckTimerRef.current = null;
    }
  };

  const showCopyAck = (message: string) => {
    clearCopyAckTimer();
    setCopyAck(message);
    copyAckTimerRef.current = window.setTimeout(() => {
      setCopyAck("");
      copyAckTimerRef.current = null;
    }, 2500);
  };

  const copyText = async (
    event: MouseEvent<HTMLButtonElement> | undefined,
    value: string,
    ack: string,
  ) => {
    event?.preventDefault();
    event?.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setError("");
      showCopyAck(ack);
    } catch {
      setCopyAck("");
      setError("Не удалось скопировать. Выделите значение вручную.");
    }
  };

  const copyInvite = async (event?: MouseEvent<HTMLButtonElement>) => {
    if (!created) return;
    await copyText(event, created.inviteUrl, "Ссылка скопирована");
  };

  const shareInvite = async (event?: MouseEvent<HTMLButtonElement>) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (!created || shareBusy) return;
    const shareData = {
      title: "Приглашение в NFCMENU КАССА",
      text: `Код заведения: ${created.venueSlug}\nЛогин: ${created.login}\nСсылка для задания пароля: ${created.inviteUrl}`,
      url: created.inviteUrl,
    };
    if (typeof navigator.share !== "function") {
      await copyInvite();
      return;
    }
    setShareBusy(true);
    try {
      await navigator.share(shareData);
      showCopyAck("Отправлено");
    } catch (shareError) {
      const name =
        shareError && typeof shareError === "object" && "name" in shareError
          ? String(shareError.name)
          : "";
      if (name !== "AbortError") {
        setError("Не удалось поделиться");
      }
    } finally {
      setShareBusy(false);
    }
  };

  const disableCashier = async (cashier: CashierRow) => {
    const label = cashier.displayName.trim() || cashier.login;
    if (
      !window.confirm(
        `Отключить кассира «${label}»?\n\nВход в КАССУ будет закрыт, запись исчезнет из списка. История заказов сохранится.`,
      )
    ) {
      return;
    }

    setBusyId(cashier.id);
    setError("");
    setNotice("");
    const result = await ownerAuthorized(`/api/owner/cashiers/${cashier.id}/disable`, {
      method: "POST",
    });
    setBusyId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // Optimistic remove from management list (server keeps active=false for audit / invite FK).
    setCashiers((current) => (current ? current.filter((row) => row.id !== cashier.id) : current));
    setNotice(
      result.payload.sessionsRevoked === true
        ? "Кассир отключён и убран из списка. Сессии отозваны."
        : "Кассир отключён и убран из списка. Доступ закрыт.",
    );
    await load();
  };

  const remainingSeconds = (() => {
    if (!created) return 0;
    const fromDeadline =
      inviteDeadlineMs != null && Number.isFinite(inviteDeadlineMs)
        ? Math.max(0, Math.floor((inviteDeadlineMs - nowMs) / 1000))
        : null;
    if (fromDeadline != null) return fromDeadline;
    const parsed = Date.parse(created.expiresAt);
    if (Number.isFinite(parsed)) return Math.max(0, Math.floor((parsed - nowMs) / 1000));
    return Math.max(0, created.expiresInSeconds);
  })();

  useEffect(() => {
    if (!created) return;
    if (remainingSeconds > 0) return;
    const timer = window.setTimeout(() => {
      setInviteDeadlineMs(null);
      setCreated(null);
      setQrDataUrl(null);
      setCopyAck("");
      setNotice("Срок ссылки для задания пароля истёк. Создайте кассира заново.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [created, remainingSeconds]);

  useEffect(() => {
    return () => clearCopyAckTimer();
  }, []);

  const body = (
    <div id="owner-kassa-cashiers-panel" className={embedded ? "grid gap-4" : "panel-collapse-body"}>
      {!embedded ? (
        <p className="panel-muted">
          Приложение NFCMENU «КАССА». Кассир задаёт пароль сам по ссылке активации, затем входит по
          коду заведения и логину.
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

      {created ? (
        <div className="rounded-2xl border border-accent/30 bg-accent/10 px-4 py-4">
          <p className="panel-eyebrow text-accent">Данные для входа кассира</p>
          <p className="mt-2 text-sm font-semibold text-foreground">
            {created.displayName.trim() || created.login}
          </p>
          <p className="mt-3 text-sm leading-6 text-foreground">
            Передайте кассиру код заведения и логин. Пароль кассир придумает самостоятельно при
            первом входе.
          </p>

          <div className="mt-4 grid gap-3">
            <CredentialRow
              label="Код заведения"
              value={created.venueSlug}
              onCopy={(event) =>
                void copyText(event, created.venueSlug, "Код заведения скопирован")
              }
            />
            <CredentialRow
              label="Логин"
              value={created.login}
              onCopy={(event) => void copyText(event, created.login, "Логин скопирован")}
            />
          </div>

          {copyAck ? (
            <p className="panel-ok-text mt-3 text-sm leading-6" role="status">
              {copyAck}
            </p>
          ) : null}

          <div className="mt-4 rounded-2xl border border-line bg-background/70 px-3 py-3">
            <p className="text-xs font-semibold tracking-[0.04em] text-muted uppercase">
              Ссылка для первого входа
            </p>
            <p className="mt-1 text-xs leading-5 text-muted">
              По ней кассир задаёт пароль один раз. Действует 48 часов · осталось{" "}
              {formatRemaining(remainingSeconds)}.
            </p>
            <p className="mt-2 break-all text-xs text-muted">{created.inviteUrl}</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {qrDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrDataUrl}
                  alt="QR-код для задания пароля кассира"
                  width={160}
                  height={160}
                  className="rounded-2xl border border-line bg-white p-2"
                />
              ) : (
                <div className="h-[160px] w-[160px] animate-pulse rounded-2xl bg-card" />
              )}
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={(event) => void copyInvite(event)}
                  className="panel-btn panel-btn-ghost gap-2"
                >
                  <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                  Скопировать ссылку
                </button>
                <button
                  type="button"
                  onClick={(event) => void shareInvite(event)}
                  disabled={shareBusy}
                  className="panel-btn panel-btn-ghost gap-2"
                >
                  <Share2 className="size-4" aria-hidden="true" strokeWidth={1.75} />
                  {shareBusy ? "Открываем…" : "Поделиться"}
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            className="mt-4 text-sm text-muted"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              clearCopyAckTimer();
              setCopyAck("");
              setInviteDeadlineMs(null);
              setCreated(null);
              setQrDataUrl(null);
            }}
          >
            Скрыть карточку
          </button>
        </div>
      ) : null}

      <div className={embedded ? "grid gap-3" : "panel-nested"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="panel-eyebrow text-accent">Добавить кассира</p>
          {!showForm && !created ? (
            <button
              type="button"
              onClick={() => {
                setShowForm(true);
                setError("");
                setNotice("");
              }}
              className="panel-btn panel-btn-ghost"
            >
              Добавить кассира
            </button>
          ) : null}
        </div>

        {showForm ? (
          <form
            className="mt-2 grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void createInvite();
            }}
          >
            <label className="grid gap-1.5 text-sm">
              <span className="text-muted">Логин</span>
              <input
                value={login}
                onChange={(event) => setLogin(event.target.value)}
                className="panel-field"
                placeholder="например, kasir1"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="text-muted">Отображаемое имя</span>
              <input
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                className="panel-field"
                placeholder="Например, Анна"
                autoComplete="off"
              />
            </label>
            <p className="text-xs leading-5 text-muted">
              Пароль вы не задаёте и не видите — кассир придумает его сам при первом входе. Код
              заведения:{" "}
              <span className="font-semibold text-foreground">{venueSlug || "—"}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={creating} className="panel-btn panel-btn-primary">
                {creating ? "Создаём…" : "Создать кассира"}
              </button>
              <button
                type="button"
                disabled={creating}
                onClick={() => {
                  setShowForm(false);
                  setLogin("");
                  setDisplayName("");
                }}
                className="panel-btn panel-btn-ghost"
              >
                Отмена
              </button>
            </div>
          </form>
        ) : null}
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <p className="panel-eyebrow text-accent">Действующие кассиры</p>
          <button type="button" onClick={() => void load()} className="text-xs text-muted">
            Обновить
          </button>
        </div>

        {cashiers === null ? (
          <div className="mt-3 h-20 animate-pulse rounded-2xl bg-background" />
        ) : cashiers.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Пока нет действующих кассиров.</p>
        ) : (
          <ul className="mt-3 grid gap-3">
            {cashiers.map((cashier) => (
              <li
                key={cashier.id}
                className="flex flex-col gap-3 rounded-2xl border border-line bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold tracking-[-0.02em]">
                    {cashier.displayName.trim() || cashier.login}
                  </p>
                  <p className="mt-1 text-[12px] text-muted">Логин: {cashier.login}</p>
                  <p className="mt-1 text-[12px] text-muted">
                    Создан {formatDate(cashier.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyId === cashier.id}
                  onClick={() => void disableCashier(cashier)}
                  className="panel-btn panel-btn-ghost shrink-0"
                >
                  {busyId === cashier.id ? "Отключаем…" : "Отключить"}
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
        aria-expanded={!collapsed}
        aria-controls="owner-kassa-cashiers-panel"
        className="panel-collapse-trigger"
      >
        <span className="panel-section-title">Кассиры (КАССА)</span>
        <ChevronDown
          className={`size-5 shrink-0 text-muted transition-transform ${collapsed ? "" : "rotate-180"}`}
        />
      </button>
      {!collapsed ? body : null}
    </section>
  );
}

function CredentialRow({
  label,
  value,
  onCopy,
}: {
  label: string;
  value: string;
  onCopy: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-line bg-background/80 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <p className="mt-1 break-all text-[15px] font-semibold text-foreground">{value}</p>
      </div>
      <button
        type="button"
        onClick={onCopy}
        className="panel-btn panel-btn-ghost gap-2 shrink-0"
      >
        <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
        Копировать
      </button>
    </div>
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
          typeof payload?.message === "string" ? payload.message : "Не удалось выполнить запрос",
      };
    }
    return { ok: true as const, payload };
  } catch {
    return { ok: false as const, message: "Не удалось выполнить запрос" };
  }
}

function isCashierRow(row: unknown): row is CashierRow {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.login === "string" &&
    typeof value.displayName === "string" &&
    typeof value.active === "boolean" &&
    typeof value.createdAt === "string"
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRemaining(totalSeconds: number) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours} ч ${minutes} мин`;
  if (minutes > 0) return `${minutes} мин ${seconds} с`;
  return `${seconds} с`;
}
