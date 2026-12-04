"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Copy, ExternalLink } from "lucide-react";
import { getSupabase } from "@/lib/supabase";

type TelegramRecipient = {
  id: string;
  label: string;
  linkedAt: string;
  role: "owner" | "cashier";
};

type PendingLink = {
  deepLink: string;
  expiresAt: string;
  expiresInSeconds: number;
  kind: "owner" | "cashier";
};

type CashierInvite = {
  id: string;
  label: string;
  kind: "cashier";
  status: "pending" | "used" | "expired";
  createdAt: string;
  expiresAt: string;
  expiresInSeconds: number;
  consumedAt: string | null;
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
}: {
  /** When true, open immediately (lazy mount after user click / restored preference). */
  startExpanded?: boolean;
} = {}) {
  const [ownerRecipients, setOwnerRecipients] = useState<TelegramRecipient[] | null>(null);
  const [cashiers, setCashiers] = useState<TelegramRecipient[] | null>(null);
  const [invites, setInvites] = useState<CashierInvite[] | null>(null);
  const [pendingOwnerLink, setPendingOwnerLink] = useState<PendingLink | null>(null);
  const [pendingCashierLink, setPendingCashierLink] = useState<PendingLink | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creatingOwner, setCreatingOwner] = useState(false);
  const [creatingCashier, setCreatingCashier] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() =>
    startExpanded ? false : readCollapsedPreference(),
  );
  const ready = true;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const ownerPollRef = useRef<number | null>(null);
  const cashierPollRef = useRef<number | null>(null);
  const ownerCountAtLinkRef = useRef(0);
  const cashierCountAtLinkRef = useRef(0);

  const loadOwnerRecipients = useCallback(async () => {
    const result = await ownerAuthorized("/api/owner/telegram/recipients?role=owner");
    if (!result.ok) {
      setError(result.message);
      setOwnerRecipients([]);
      return false;
    }
    const rows = Array.isArray(result.payload.recipients) ? result.payload.recipients : [];
    const parsed = rows.filter(isTelegramRecipient).map(withDefaultRole("owner"));
    setOwnerRecipients(parsed);
    setError("");
    return true;
  }, []);

  const loadCashiers = useCallback(async () => {
    const result = await ownerAuthorized("/api/owner/telegram/recipients?role=cashier");
    if (!result.ok) {
      setError(result.message);
      setCashiers([]);
      return false;
    }
    const rows = Array.isArray(result.payload.recipients) ? result.payload.recipients : [];
    const parsed = rows.filter(isTelegramRecipient).map(withDefaultRole("cashier"));
    setCashiers(parsed);
    setError("");
    return true;
  }, []);

  const loadInvites = useCallback(async () => {
    const result = await ownerAuthorized("/api/owner/telegram/link?kind=cashier");
    if (!result.ok) {
      // Soft: invites list is secondary to connected cashiers.
      setInvites([]);
      return false;
    }
    const rows = Array.isArray(result.payload.invites) ? result.payload.invites : [];
    setInvites(rows.filter(isCashierInvite));
    return true;
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadOwnerRecipients(), loadCashiers(), loadInvites()]);
  }, [loadOwnerRecipients, loadCashiers, loadInvites]);

  // Load data only after the section is expanded (or restored open).
  useEffect(() => {
    if (collapsed) return;
    const timer = window.setTimeout(() => {
      void refreshAll();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [collapsed, refreshAll]);

  useEffect(() => {
    if (!pendingOwnerLink && !pendingCashierLink) return;
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [pendingOwnerLink, pendingCashierLink]);

  useEffect(() => {
    if (!pendingOwnerLink) {
      stopPolling(ownerPollRef);
      return;
    }

    const expiresAtMs = Date.parse(pendingOwnerLink.expiresAt);
    if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
      const timer = window.setTimeout(() => {
        setPendingOwnerLink(null);
        setNotice("Срок ссылки истёк. Создайте новую.");
        stopPolling(ownerPollRef);
      }, 0);
      return () => window.clearTimeout(timer);
    }

    stopPolling(ownerPollRef);
    ownerPollRef.current = window.setInterval(() => {
      void (async () => {
        const result = await ownerAuthorized("/api/owner/telegram/recipients?role=owner");
        if (!result.ok) return;
        const rows = Array.isArray(result.payload.recipients) ? result.payload.recipients : [];
        const parsed = rows.filter(isTelegramRecipient).map(withDefaultRole("owner"));
        setOwnerRecipients(parsed);
        if (parsed.length > ownerCountAtLinkRef.current) {
          setPendingOwnerLink(null);
          setNotice("Telegram владельца подключён.");
          stopPolling(ownerPollRef);
        }
      })();
    }, 4000);

    return () => stopPolling(ownerPollRef);
  }, [pendingOwnerLink]);

  useEffect(() => {
    if (!pendingCashierLink) {
      stopPolling(cashierPollRef);
      return;
    }

    const expiresAtMs = Date.parse(pendingCashierLink.expiresAt);
    if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
      const timer = window.setTimeout(() => {
        setPendingCashierLink(null);
        setNotice("Срок приглашения кассира истёк. Создайте новое.");
        stopPolling(cashierPollRef);
        void loadInvites();
      }, 0);
      return () => window.clearTimeout(timer);
    }

    stopPolling(cashierPollRef);
    cashierPollRef.current = window.setInterval(() => {
      void (async () => {
        const [cashiersResult] = await Promise.all([
          ownerAuthorized("/api/owner/telegram/recipients?role=cashier"),
          loadInvites(),
        ]);
        if (!cashiersResult.ok) return;
        const rows = Array.isArray(cashiersResult.payload.recipients)
          ? cashiersResult.payload.recipients
          : [];
        const parsed = rows.filter(isTelegramRecipient).map(withDefaultRole("cashier"));
        setCashiers(parsed);
        if (parsed.length > cashierCountAtLinkRef.current) {
          setPendingCashierLink(null);
          setNotice("Кассир подключён.");
          stopPolling(cashierPollRef);
        }
      })();
    }, 4000);

    return () => stopPolling(cashierPollRef);
  }, [pendingCashierLink, loadInvites]);

  useEffect(() => {
    if (collapsed) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshAll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [collapsed, refreshAll]);

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      writeCollapsedPreference(next);
      return next;
    });
  };

  const createOwnerLink = async () => {
    setCreatingOwner(true);
    setError("");
    setNotice("");
    const result = await ownerAuthorized("/api/owner/telegram/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "owner" }),
    });
    setCreatingOwner(false);

    if (!result.ok) {
      setError(result.message);
      return;
    }

    const pending = parsePendingLink(result.payload, "owner");
    if (!pending) {
      setError("Не удалось создать ссылку");
      return;
    }

    ownerCountAtLinkRef.current = ownerRecipients?.length ?? 0;
    setPendingOwnerLink(pending);
    setNowMs(Date.now());
    setNotice("Ссылка создана. Откройте Telegram и нажмите Start.");
  };

  const createCashierInvite = async () => {
    setCreatingCashier(true);
    setError("");
    setNotice("");
    const result = await ownerAuthorized("/api/owner/telegram/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "cashier" }),
    });
    setCreatingCashier(false);

    if (!result.ok) {
      setError(result.message);
      return;
    }

    const pending = parsePendingLink(result.payload, "cashier");
    if (!pending) {
      setError("Не удалось создать приглашение");
      return;
    }

    cashierCountAtLinkRef.current = cashiers?.length ?? 0;
    setPendingCashierLink(pending);
    setNowMs(Date.now());
    setNotice("Приглашение кассира создано. Передайте ссылку — срок 20 минут.");
    await loadInvites();
  };

  const copyLink = async (link: PendingLink | null, successMessage: string) => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.deepLink);
      setNotice(successMessage);
    } catch {
      setError("Не удалось скопировать ссылку");
    }
  };

  const disconnect = async (recipientId: string, kind: "owner" | "cashier") => {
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
    setNotice(kind === "cashier" ? "Кассир отключён" : "Получатель отключён");
    if (kind === "cashier") {
      await Promise.all([loadCashiers(), loadInvites()]);
    } else {
      await loadOwnerRecipients();
    }
  };

  const ownerRemainingSeconds = pendingOwnerLink
    ? Math.max(0, Math.floor((Date.parse(pendingOwnerLink.expiresAt) - nowMs) / 1000))
    : 0;
  const cashierRemainingSeconds = pendingCashierLink
    ? Math.max(0, Math.floor((Date.parse(pendingCashierLink.expiresAt) - nowMs) / 1000))
    : 0;

  useEffect(() => {
    if (!(pendingOwnerLink && ownerRemainingSeconds <= 0)) return;
    const timer = window.setTimeout(() => {
      setPendingOwnerLink(null);
      setNotice("Срок ссылки истёк. Создайте новую.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingOwnerLink, ownerRemainingSeconds]);

  useEffect(() => {
    if (!(pendingCashierLink && cashierRemainingSeconds <= 0)) return;
    const timer = window.setTimeout(() => {
      setPendingCashierLink(null);
      setNotice("Срок приглашения кассира истёк. Создайте новое.");
      void loadInvites();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingCashierLink, cashierRemainingSeconds, loadInvites]);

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

      {!collapsed ? (
        <div id="owner-telegram-panel" className="panel-collapse-body">
          <p className="panel-muted">
            Подключение бота, чтобы вы получали уведомления о новых заказах. Не связано с кнопками
            «Связаться с кассиром» у гостя (они в «Способах оплаты»).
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

          <div className="panel-nested">
            <p className="panel-eyebrow text-accent">Ваш Telegram</p>
            <p className="panel-muted mt-2">
              Нажмите «Подключить Telegram», откройте ссылку в приложении и нажмите{" "}
              <span className="text-foreground">Start</span> у бота. Ссылка одноразовая и действует
              20 минут. Это привязка владельца — отдельно от кассиров.
            </p>

            {pendingOwnerLink ? (
              <div className="mt-4 grid gap-3">
                <p className="text-sm text-foreground">
                  Ссылка действует ещё {formatRemaining(ownerRemainingSeconds)}.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <a
                    href={pendingOwnerLink.deepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <ExternalLink className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Открыть Telegram
                  </a>
                  <button
                    type="button"
                    onClick={() => void copyLink(pendingOwnerLink, "Ссылка скопирована")}
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Скопировать ссылку
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void loadOwnerRecipients()}
                  className="justify-self-start text-sm text-muted"
                >
                  Обновить список
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void createOwnerLink()}
                disabled={creatingOwner}
                className="panel-btn panel-btn-ghost mt-4 w-full sm:w-auto"
              >
                {creatingOwner ? "Создаём ссылку…" : "Подключить Telegram"}
              </button>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <p className="panel-eyebrow text-accent">Подключённые чаты владельца</p>
              <button
                type="button"
                onClick={() => void loadOwnerRecipients()}
                className="text-xs text-muted"
              >
                Обновить
              </button>
            </div>

            {ownerRecipients === null ? (
              <div className="mt-3 h-20 animate-pulse rounded-2xl bg-background" />
            ) : ownerRecipients.length === 0 ? (
              <p className="mt-3 text-sm text-muted">Пока нет подключённых чатов владельца.</p>
            ) : (
              <ul className="mt-3 grid gap-3">
                {ownerRecipients.map((recipient) => (
                  <li
                    key={recipient.id}
                    className="flex flex-col gap-3 rounded-2xl border border-line bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold tracking-[-0.02em]">
                        {recipient.label.trim() || "Telegram владельца"}
                      </p>
                      <p className="mt-1 text-[12px] text-muted">
                        Подключён {formatDate(recipient.linkedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={disconnectingId === recipient.id}
                      onClick={() => void disconnect(recipient.id, "owner")}
                      className="panel-btn panel-btn-ghost shrink-0"
                    >
                      {disconnectingId === recipient.id ? "Отключаем…" : "Отключить"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="panel-nested mt-2">
            <p className="panel-eyebrow text-accent">Кассиры</p>
            <p className="panel-muted mt-2">
              Персональные одноразовые приглашения для кассиров. Кассир получает уведомления только
              этого заведения и может работать с заказами в боте, но не получает доступ к кабинету
              владельца, подписке и настройкам.
            </p>

            {pendingCashierLink ? (
              <div className="mt-4 grid gap-3">
                <p className="text-sm text-foreground">
                  Приглашение действует ещё {formatRemaining(cashierRemainingSeconds)}.
                </p>
                <p className="text-xs text-muted">Статус: ожидает подключения</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <a
                    href={pendingCashierLink.deepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <ExternalLink className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Открыть Telegram
                  </a>
                  <button
                    type="button"
                    onClick={() =>
                      void copyLink(pendingCashierLink, "Ссылка приглашения скопирована")
                    }
                    className="panel-btn panel-btn-ghost gap-2"
                  >
                    <Copy className="size-4" aria-hidden="true" strokeWidth={1.75} />
                    Скопировать ссылку
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void createCashierInvite()}
                disabled={creatingCashier}
                className="panel-btn panel-btn-ghost mt-4 w-full sm:w-auto"
              >
                {creatingCashier ? "Создаём приглашение…" : "Пригласить кассира"}
              </button>
            )}

            <div className="mt-5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium text-foreground">Приглашения</p>
                <button
                  type="button"
                  onClick={() => void loadInvites()}
                  className="text-xs text-muted"
                >
                  Обновить
                </button>
              </div>
              {invites === null ? (
                <div className="mt-3 h-16 animate-pulse rounded-2xl bg-background" />
              ) : invites.length === 0 ? (
                <p className="mt-3 text-sm text-muted">Пока нет приглашений кассиров.</p>
              ) : (
                <ul className="mt-3 grid gap-2">
                  {invites.map((invite) => (
                    <li
                      key={invite.id}
                      className="rounded-2xl border border-line bg-background px-4 py-3"
                    >
                      <p className="text-sm font-medium text-foreground">
                        {inviteStatusLabel(invite.status)}
                      </p>
                      <p className="mt-1 text-[12px] text-muted">
                        Создано {formatDate(invite.createdAt)}
                        {invite.status === "pending"
                          ? ` · осталось ${formatRemaining(
                              Math.max(
                                0,
                                Math.floor((Date.parse(invite.expiresAt) - nowMs) / 1000),
                              ),
                            )}`
                          : invite.status === "used" && invite.consumedAt
                            ? ` · использовано ${formatDate(invite.consumedAt)}`
                            : ` · истекло ${formatDate(invite.expiresAt)}`}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium text-foreground">Подключённые кассиры</p>
                <button
                  type="button"
                  onClick={() => void loadCashiers()}
                  className="text-xs text-muted"
                >
                  Обновить
                </button>
              </div>
              {cashiers === null ? (
                <div className="mt-3 h-16 animate-pulse rounded-2xl bg-background" />
              ) : cashiers.length === 0 ? (
                <p className="mt-3 text-sm text-muted">Пока нет подключённых кассиров.</p>
              ) : (
                <ul className="mt-3 grid gap-3">
                  {cashiers.map((cashier) => (
                    <li
                      key={cashier.id}
                      className="flex flex-col gap-3 rounded-2xl border border-line bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="text-[15px] font-semibold tracking-[-0.02em]">
                          {cashier.label.trim() || "Кассир"}
                        </p>
                        <p className="mt-1 text-[12px] text-muted">
                          Подключён {formatDate(cashier.linkedAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={disconnectingId === cashier.id}
                        onClick={() => void disconnect(cashier.id, "cashier")}
                        className="panel-btn panel-btn-ghost shrink-0"
                      >
                        {disconnectingId === cashier.id ? "Отключаем…" : "Отключить"}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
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

function parsePendingLink(
  payload: Record<string, unknown>,
  fallbackKind: "owner" | "cashier",
): PendingLink | null {
  const deepLink = typeof payload.deepLink === "string" ? payload.deepLink : "";
  const expiresAt = typeof payload.expiresAt === "string" ? payload.expiresAt : "";
  const expiresInSeconds =
    typeof payload.expiresInSeconds === "number" ? payload.expiresInSeconds : 0;
  const kind =
    payload.kind === "cashier" || payload.kind === "owner" ? payload.kind : fallbackKind;
  if (!deepLink || !expiresAt) return null;
  return { deepLink, expiresAt, expiresInSeconds, kind };
}

function withDefaultRole(role: "owner" | "cashier") {
  return (row: TelegramRecipient): TelegramRecipient => ({
    ...row,
    role: row.role === "cashier" || row.role === "owner" ? row.role : role,
  });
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

function isCashierInvite(row: unknown): row is CashierInvite {
  if (!row || typeof row !== "object") return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.expiresAt === "string" &&
    typeof value.createdAt === "string" &&
    (value.status === "pending" || value.status === "used" || value.status === "expired")
  );
}

function inviteStatusLabel(status: CashierInvite["status"]) {
  if (status === "pending") return "Ожидает подключения";
  if (status === "used") return "Использовано";
  return "Истекло";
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
