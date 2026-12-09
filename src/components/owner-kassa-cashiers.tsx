"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Copy } from "lucide-react";
import { getSupabase } from "@/lib/supabase";

type CashierRow = {
  id: string;
  login: string;
  displayName: string;
  active: boolean;
  createdAt: string;
  disabledAt: string | null;
};

type InviteRow = {
  id: string;
  login: string;
  displayName: string;
  status: "pending" | "expired" | "used";
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
};

type CreatedInvite = {
  inviteUrl: string;
  login: string;
  displayName: string;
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

export function OwnerKassaCashiers({
  startExpanded = false,
}: {
  startExpanded?: boolean;
} = {}) {
  const [cashiers, setCashiers] = useState<CashierRow[] | null>(null);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [collapsed, setCollapsed] = useState(() =>
    startExpanded ? false : readCollapsedPreference(),
  );
  const [showForm, setShowForm] = useState(false);
  const [login, setLogin] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(async () => {
    const result = await ownerAuthorized("/api/owner/cashiers");
    if (!result.ok) {
      setError(result.message);
      setCashiers([]);
      setInvites([]);
      return;
    }
    const rows = Array.isArray(result.payload.cashiers) ? result.payload.cashiers : [];
    const inviteRows = Array.isArray(result.payload.invites) ? result.payload.invites : [];
    setCashiers(rows.filter(isCashierRow));
    setInvites(inviteRows.filter(isInviteRow));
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

    if (!inviteUrl || !expiresAt) {
      setError("Не удалось создать приглашение");
      return;
    }

    setQrDataUrl(null);
    setCreated({
      inviteUrl,
      login: nextLogin,
      displayName: nextName,
      expiresAt,
      expiresInSeconds,
    });
    setShowForm(false);
    setLogin("");
    setDisplayName("");
    setNotice("Приглашение создано. Передайте ссылку кассиру один раз.");
    setNowMs(Date.now());
    await load();
  };

  const copyInvite = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.inviteUrl);
      setNotice("Ссылка скопирована");
    } catch {
      setError("Не удалось скопировать ссылку");
    }
  };

  const disableCashier = async (cashier: CashierRow) => {
    const label = cashier.displayName.trim() || cashier.login;
    if (!window.confirm(`Отключить кассира «${label}»? Доступ к кассе будет закрыт.`)) return;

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
    setNotice(
      result.payload.sessionsRevoked === true
        ? "Кассир отключён, сессии отозваны."
        : "Кассир отключён. Доступ закрыт проверкой active (отзыв сессий недоступен или не удался).",
    );
    await load();
  };

  const enableCashier = async (cashier: CashierRow) => {
    const label = cashier.displayName.trim() || cashier.login;
    if (!window.confirm(`Снова включить кассира «${label}»?`)) return;

    setBusyId(cashier.id);
    setError("");
    setNotice("");
    const result = await ownerAuthorized(`/api/owner/cashiers/${cashier.id}/enable`, {
      method: "POST",
    });
    setBusyId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice("Кассир снова активен.");
    await load();
  };

  const remainingSeconds = created
    ? Math.max(0, Math.floor((Date.parse(created.expiresAt) - nowMs) / 1000))
    : 0;

  useEffect(() => {
    if (!(created && remainingSeconds <= 0)) return;
    const timer = window.setTimeout(() => {
      setCreated(null);
      setQrDataUrl(null);
      setNotice("Срок приглашения истёк. Создайте новое.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [created, remainingSeconds]);

  const pendingInvites = invites.filter((row) => row.status === "pending");
  const otherInvites = invites.filter((row) => row.status !== "pending");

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

      {!collapsed ? (
        <div id="owner-kassa-cashiers-panel" className="panel-collapse-body">
          <p className="panel-muted">
            Отдельное приложение NFCMENU «КАССА» для сотрудников. Не связано с Telegram-уведомлениями.
            Кассир активирует аккаунт по одноразовой ссылке и задаёт пароль сам. Заказы те же, что в
            меню и Telegram.
          </p>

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
            <div className="panel-nested">
              <p className="panel-eyebrow text-accent">Ссылка приглашения</p>
              <p className="panel-muted mt-2">
                Одноразовая ссылка для{" "}
                <span className="text-foreground">{created.displayName || created.login}</span> (
                <span className="text-foreground">{created.login}</span>). Действует{" "}
                <span className="text-foreground">48 часов</span>. Показывается только сейчас — из базы
                её восстановить нельзя.
              </p>
              <p className="mt-3 text-sm text-foreground">
                Осталось {formatRemaining(remainingSeconds)}.
              </p>
              <p className="mt-2 break-all text-sm text-muted">{created.inviteUrl}</p>
              <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start">
                {qrDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={qrDataUrl}
                    alt="QR-код приглашения кассира"
                    width={220}
                    height={220}
                    className="rounded-2xl border border-line bg-white p-2"
                  />
                ) : (
                  <div className="h-[220px] w-[220px] animate-pulse rounded-2xl bg-background" />
                )}
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => void copyInvite()}
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Скопировать ссылку
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreated(null);
                      setQrDataUrl(null);
                    }}
                    className="text-sm text-muted"
                  >
                    Скрыть ссылку
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          <div className="panel-nested">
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
                className="mt-4 grid gap-3"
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
                  Логин: латиница, цифры, точка, _ и - (3–64). Ссылка одноразовая, 48 часов. Пароль
                  задаёт кассир при активации.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={creating}
                    className="panel-btn panel-btn-primary"
                  >
                    {creating ? "Создаём…" : "Создать приглашение"}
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
              <p className="panel-eyebrow text-accent">Кассиры</p>
              <button type="button" onClick={() => void load()} className="text-xs text-muted">
                Обновить
              </button>
            </div>

            {cashiers === null ? (
              <div className="mt-3 h-20 animate-pulse rounded-2xl bg-background" />
            ) : cashiers.length === 0 ? (
              <p className="mt-3 text-sm text-muted">Пока нет активированных кассиров.</p>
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
                      <p className="mt-1 text-[12px] text-muted">
                        Логин: {cashier.login} ·{" "}
                        {cashier.active ? (
                          <span className="text-accent">активен</span>
                        ) : (
                          <span className="text-[tomato]">отключён</span>
                        )}
                      </p>
                      <p className="mt-1 text-[12px] text-muted">
                        Создан {formatDate(cashier.createdAt)}
                        {!cashier.active && cashier.disabledAt
                          ? ` · отключён ${formatDate(cashier.disabledAt)}`
                          : ""}
                      </p>
                    </div>
                    {cashier.active ? (
                      <button
                        type="button"
                        disabled={busyId === cashier.id}
                        onClick={() => void disableCashier(cashier)}
                        className="panel-btn panel-btn-ghost shrink-0"
                      >
                        {busyId === cashier.id ? "Отключаем…" : "Отключить"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === cashier.id}
                        onClick={() => void enableCashier(cashier)}
                        className="panel-btn panel-btn-ghost shrink-0"
                      >
                        {busyId === cashier.id ? "Включаем…" : "Включить"}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {pendingInvites.length > 0 || otherInvites.length > 0 ? (
            <div>
              <p className="panel-eyebrow text-accent">Приглашения</p>
              <ul className="mt-3 grid gap-3">
                {[...pendingInvites, ...otherInvites].map((invite) => (
                  <li
                    key={invite.id}
                    className="rounded-2xl border border-line bg-background px-4 py-3"
                  >
                    <p className="text-[15px] font-semibold tracking-[-0.02em]">
                      {invite.displayName.trim() || invite.login}
                    </p>
                    <p className="mt-1 text-[12px] text-muted">
                      Логин: {invite.login} · {inviteStatusLabel(invite.status)}
                    </p>
                    <p className="mt-1 text-[12px] text-muted">
                      Создано {formatDate(invite.createdAt)}
                      {invite.status === "pending"
                        ? ` · до ${formatDate(invite.expiresAt)}`
                        : invite.status === "used" && invite.consumedAt
                          ? ` · активировано ${formatDate(invite.consumedAt)}`
                          : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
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

function isInviteRow(row: unknown): row is InviteRow {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.login === "string" &&
    typeof value.displayName === "string" &&
    (value.status === "pending" || value.status === "expired" || value.status === "used") &&
    typeof value.createdAt === "string" &&
    typeof value.expiresAt === "string"
  );
}

function inviteStatusLabel(status: InviteRow["status"]) {
  if (status === "pending") return "ожидает активации";
  if (status === "expired") return "истекло";
  return "использовано";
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
