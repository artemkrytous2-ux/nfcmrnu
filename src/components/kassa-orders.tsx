"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getKassaAccessToken } from "@/lib/kassa-session";
import type { GuestOrderStatus } from "@/lib/guest-order-session";

const POLL_MS = 4000;
const ORDER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type FilterMode = "new" | "accepted" | "done" | "archive";

type OrderItem = {
  productName: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
};

type OrderAction = "accept" | "mark_ready" | "mark_issued";

type FeedOrder = {
  id: string;
  code: string;
  status: GuestOrderStatus;
  createdAt: string;
  total: number;
  customerName: string;
  customerPhone: string;
  comment: string;
  pickup: string;
  pickupTime: string | null;
  itemCount: number;
  items: OrderItem[];
  paymentMethod: string | null;
  paymentStatus: string | null;
  availableActions: OrderAction[];
};

type Banner =
  | { kind: "info"; text: string }
  | { kind: "error"; text: string }
  | null;

type KassaOrdersProps = {
  venueName: string;
  cashierLabel: string;
  login: string;
  onSignOut: () => void;
  onSessionInvalid: () => void;
  onDisabled: (message: string) => void;
  headerExtra?: ReactNode;
};

const FILTERS: Array<{ id: FilterMode; label: string }> = [
  { id: "new", label: "Новые" },
  { id: "accepted", label: "В работе" },
  { id: "done", label: "Готовы" },
  { id: "archive", label: "Архив" },
];

export function KassaOrders({
  venueName,
  cashierLabel,
  login,
  onSignOut,
  onSessionInvalid,
  onDisabled,
  headerExtra,
}: KassaOrdersProps) {
  const [filter, setFilter] = useState<FilterMode>("new");
  const [orders, setOrders] = useState<FeedOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<Banner>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [actionPendingId, setActionPendingId] = useState<string | null>(null);
  const filterRef = useRef(filter);

  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  const applyDeepLinkOrder = useCallback((orderIdRaw: string) => {
    const orderId = orderIdRaw.trim().toLowerCase();
    if (!ORDER_UUID_RE.test(orderId)) return;
    setHighlightId(orderId);
    setExpandedId(orderId);
  }, []);

  useEffect(() => {
    const readFromLocation = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const orderId = (params.get("order") || "").trim().toLowerCase();
        if (ORDER_UUID_RE.test(orderId)) applyDeepLinkOrder(orderId);
      } catch {
        // ignore
      }
    };

    const timer = window.setTimeout(readFromLocation, 0);

    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if ((data as { type?: unknown }).type !== "kassa-open-order") return;
      const url = typeof (data as { url?: unknown }).url === "string" ? (data as { url: string }).url : "";
      try {
        const parsed = new URL(url, window.location.origin);
        const orderId = (parsed.searchParams.get("order") || "").trim().toLowerCase();
        if (ORDER_UUID_RE.test(orderId)) applyDeepLinkOrder(orderId);
      } catch {
        // ignore
      }
    };

    navigator.serviceWorker?.addEventListener("message", onMessage);
    window.addEventListener("popstate", readFromLocation);

    return () => {
      window.clearTimeout(timer);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      window.removeEventListener("popstate", readFromLocation);
    };
  }, [applyDeepLinkOrder]);

  const getAccessToken = useCallback(async () => getKassaAccessToken(), []);

  const handleAuthFailure = useCallback(
    (status: number, payload: Record<string, unknown> | null, opts?: { quiet?: boolean }) => {
      if (status === 403 && payload?.status === "disabled") {
        onDisabled(
          typeof payload.message === "string"
            ? payload.message
            : "Аккаунт кассира отключён. Обратитесь к владельцу заведения.",
        );
        return true;
      }
      // Definitive auth rejection only — network/5xx must not log the cashier out.
      if (status === 401 || status === 403) {
        onSessionInvalid();
        return true;
      }
      if (!opts?.quiet && status >= 500) {
        setBanner({ kind: "error", text: "Сервер временно недоступен. Повторим через несколько секунд." });
      }
      return false;
    },
    [onDisabled, onSessionInvalid],
  );

  const loadList = useCallback(
    async (opts?: { quiet?: boolean }) => {
      const token = await getAccessToken();
      if (!token) {
        // Quiet poll: never wipe auth on a transient empty session.
        if (opts?.quiet) return;
        onSessionInvalid();
        return;
      }
      if (!opts?.quiet) setLoading(true);
      try {
        const response = await fetch(
          `/api/kassa/orders?filter=${encodeURIComponent(filterRef.current)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          },
        );
        const payload = (await response.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (handleAuthFailure(response.status, payload, opts)) return;
        if (!response.ok || !payload || payload.ok !== true) {
          if (!opts?.quiet) {
            setBanner({
              kind: "error",
              text:
                typeof payload?.message === "string"
                  ? payload.message
                  : "Не удалось загрузить заказы",
            });
          }
          return;
        }
        const list = Array.isArray(payload.orders) ? (payload.orders as FeedOrder[]) : [];
        setOrders(list);
        if (!opts?.quiet) setBanner(null);
      } catch {
        // Offline: keep session; show banner only on interactive loads.
        if (!opts?.quiet) {
          setBanner({ kind: "error", text: "Нет связи. Проверьте интернет и обновите." });
        }
      } finally {
        if (!opts?.quiet) setLoading(false);
      }
    },
    [getAccessToken, handleAuthFailure, onSessionInvalid],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadList();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [filter, loadList]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadList({ quiet: true });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [loadList]);

  // Deep link: resolve status → switch filter tab, expand card.
  useEffect(() => {
    if (!highlightId) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const token = await getAccessToken();
        if (!token || cancelled) return;
        try {
          const response = await fetch(
            `/api/kassa/orders/${encodeURIComponent(highlightId)}`,
            {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            },
          );
          const payload = (await response.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (cancelled || handleAuthFailure(response.status, payload)) return;
          if (!response.ok || !payload || payload.ok !== true || !payload.order) {
            setBanner({ kind: "info", text: "Заказ из уведомления не найден в этой кассе" });
            return;
          }
          const order = payload.order as FeedOrder;
          const nextFilter = filterForStatus(order.status);
          setFilter(nextFilter);
          setExpandedId(order.id);
          setHighlightId(order.id);
          // Soft-clean URL without reload.
          try {
            const url = new URL(window.location.href);
            if (url.searchParams.get("order")) {
              url.searchParams.set("order", order.id);
              window.history.replaceState({}, "", `${url.pathname}?order=${order.id}`);
            }
          } catch {
            // ignore
          }
        } catch {
          // ignore network — list poll may still show the order
        }
      })();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [highlightId, getAccessToken, handleAuthFailure]);

  const runAction = async (orderId: string, action: OrderAction) => {
    if (actionPendingId) return;
    const token = await getAccessToken();
    if (!token) {
      setBanner({ kind: "error", text: "Сессия недоступна. Проверьте вход или обновите страницу." });
      onSessionInvalid();
      return;
    }
    setActionPendingId(orderId);
    setBanner(null);
    try {
      const response = await fetch(
        `/api/kassa/orders/${encodeURIComponent(orderId)}/actions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ action }),
          cache: "no-store",
        },
      );
      const payload = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;

      if (handleAuthFailure(response.status, payload)) return;

      if (response.status === 404) {
        setBanner({ kind: "error", text: "Заказ не найден" });
        await loadList({ quiet: true });
        return;
      }

      if (response.status === 409) {
        setBanner({
          kind: "info",
          text:
            typeof payload?.message === "string"
              ? payload.message
              : "Статус уже изменился — обновляем ленту",
        });
        await loadList({ quiet: true });
        return;
      }

      if (!response.ok || !payload || payload.ok !== true) {
        setBanner({
          kind: "error",
          text:
            typeof payload?.message === "string"
              ? payload.message
              : "Не удалось выполнить действие",
        });
        await loadList({ quiet: true });
        return;
      }

      // Order leaves current tab after successful transition — refresh feed.
      await loadList({ quiet: true });
      setBanner(
        payload.replay === true
          ? { kind: "info", text: "Статус уже был обновлён ранее" }
          : null,
      );
    } catch {
      setBanner({ kind: "error", text: "Нет связи. Действие не отправлено." });
    } finally {
      setActionPendingId(null);
    }
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-xl flex-col px-3 py-6 sm:max-w-2xl sm:px-6 sm:py-10">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-extrabold tracking-[0.04em] text-accent uppercase">
            NFCMENU КАССА
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {venueName}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {cashierLabel}
            <span className="text-muted/70"> · {login}</span>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="text-sm font-semibold text-accent"
            onClick={() => void loadList()}
          >
            Обновить
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="rounded-xl border border-line px-3 py-2 text-sm font-semibold text-muted"
          >
            Выйти
          </button>
        </div>
      </header>

      {headerExtra}

      <div
        className="mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-line bg-card p-1"
        role="tablist"
        aria-label="Фильтр заказов"
      >
        {FILTERS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            onClick={() => {
              setFilter(tab.id);
              setExpandedId(null);
              setBanner(null);
            }}
            className={`min-h-11 min-w-[4.5rem] flex-1 rounded-xl px-2.5 py-2.5 text-sm font-semibold whitespace-nowrap transition ${
              filter === tab.id
                ? "bg-accent text-white"
                : "text-muted hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {banner ? <BannerView banner={banner} /> : null}

      {loading && orders.length === 0 ? (
        <div className="mt-4 grid gap-3">
          <div className="h-36 animate-pulse rounded-2xl bg-card" />
          <div className="h-36 animate-pulse rounded-2xl bg-card" />
        </div>
      ) : null}

      {!loading && orders.length === 0 ? (
        <p className="mt-6 rounded-2xl border border-line bg-card px-4 py-5 text-sm leading-6 text-muted">
          {emptyLabel(filter)}
        </p>
      ) : null}

      <ul className="mt-4 grid gap-3">
        {orders.map((order) => (
          <li key={order.id} id={`kassa-order-${order.id}`}>
            <OrderCard
              order={order}
              expanded={expandedId === order.id}
              highlighted={highlightId === order.id}
              pending={actionPendingId === order.id}
              onToggleExpand={() =>
                setExpandedId((current) => (current === order.id ? null : order.id))
              }
              onAction={(action) => void runAction(order.id, action)}
            />
          </li>
        ))}
      </ul>

      <p className="mt-6 text-center text-xs text-muted">
        Лента обновляется каждые {POLL_MS / 1000} с · те же заказы, что в меню и Telegram
      </p>
    </div>
  );
}

function OrderCard({
  order,
  expanded,
  highlighted,
  pending,
  onToggleExpand,
  onAction,
}: {
  order: FeedOrder;
  expanded: boolean;
  highlighted: boolean;
  pending: boolean;
  onToggleExpand: () => void;
  onAction: (action: OrderAction) => void;
}) {
  const phoneHref = telHref(order.customerPhone);
  const items = Array.isArray(order.items) ? order.items : [];
  const previewItems = expanded ? items : items.slice(0, 4);
  const hiddenCount = expanded ? 0 : Math.max(0, items.length - previewItems.length);

  useEffect(() => {
    if (!highlighted) return;
    const node = document.getElementById(`kassa-order-${order.id}`);
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlighted, order.id]);

  return (
    <article
      className={`rounded-2xl border bg-card px-3.5 py-3.5 sm:px-4 sm:py-4 ${statusBorderClass(
        order.status,
      )} ${highlighted ? "ring-2 ring-accent ring-offset-2 ring-offset-background" : ""}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[15px] font-bold leading-5 text-foreground">
            <span aria-hidden>{statusMarker(order.status)} </span>
            #{order.code}
            <span className="font-semibold text-muted"> · {statusLabel(order.status)}</span>
          </p>
          <p className="mt-1 text-sm text-muted">
            {formatTime(order.createdAt)}
            {order.customerName ? ` · ${order.customerName}` : ""}
          </p>
        </div>
        <p className="shrink-0 text-[15px] font-bold text-foreground">{formatRub(order.total)}</p>
      </div>

      <p className="mt-3 rounded-xl bg-background/60 px-3 py-2 text-sm font-semibold leading-5 text-foreground">
        Получение: {pickupLabel(order.pickup, order.pickupTime)}
      </p>

      {order.comment ? (
        <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm leading-5 text-foreground">
          <span className="font-semibold">Комментарий: </span>
          {order.comment}
        </p>
      ) : null}

      <ul className="mt-3 grid gap-1">
        {previewItems.map((item, index) => (
          <li
            key={`${item.productName}-${index}`}
            className="flex justify-between gap-3 text-sm leading-5 text-muted"
          >
            <span className="min-w-0 text-foreground">
              {item.productName}
              <span className="text-muted"> × {item.quantity}</span>
            </span>
            <span className="shrink-0">{formatRub(item.lineTotal)}</span>
          </li>
        ))}
        {hiddenCount > 0 ? (
          <li className="text-sm text-muted">… ещё {hiddenCount} поз.</li>
        ) : null}
      </ul>

      {expanded ? (
        <div className="mt-3 grid gap-1 text-sm text-muted">
          {order.paymentMethod ? (
            <p>
              Оплата: {paymentMethodLabel(order.paymentMethod)}
              {order.paymentStatus ? ` (${paymentStatusLabel(order.paymentStatus)})` : ""}
            </p>
          ) : null}
          {order.customerPhone ? (
            <p>
              Телефон:{" "}
              <a href={phoneHref || undefined} className="font-medium text-accent">
                {order.customerPhone}
              </a>
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {phoneHref ? (
          <a
            href={phoneHref}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-line px-3 text-sm font-semibold text-foreground sm:flex-none"
          >
            Позвонить
          </a>
        ) : null}

        {order.availableActions.includes("accept") ? (
          <ActionButton
            label="Принять"
            pending={pending}
            onClick={() => onAction("accept")}
          />
        ) : null}
        {order.availableActions.includes("mark_ready") ? (
          <ActionButton
            label="Готов"
            pending={pending}
            onClick={() => onAction("mark_ready")}
          />
        ) : null}
        {order.availableActions.includes("mark_issued") ? (
          <ActionButton
            label="Выдан"
            pending={pending}
            onClick={() => onAction("mark_issued")}
          />
        ) : null}

        <button
          type="button"
          onClick={onToggleExpand}
          className="inline-flex min-h-11 items-center justify-center rounded-xl px-3 text-sm font-semibold text-accent"
        >
          {expanded ? "Свернуть" : "Ещё"}
        </button>
      </div>
    </article>
  );
}

function ActionButton({
  label,
  pending,
  onClick,
}: {
  label: string;
  pending: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={pending}
      onClick={onClick}
      className="panel-btn panel-btn-primary inline-flex min-h-11 min-w-[7rem] flex-1 items-center justify-center sm:flex-none"
    >
      {pending ? "…" : label}
    </button>
  );
}

function BannerView({ banner }: { banner: Exclude<Banner, null> }) {
  return (
    <p
      className={`mt-4 rounded-2xl px-4 py-3 text-sm leading-6 ${
        banner.kind === "error"
          ? "panel-danger-text border border-line bg-card"
          : "border border-line bg-card text-muted"
      }`}
      role={banner.kind === "error" ? "alert" : "status"}
    >
      {banner.text}
    </p>
  );
}

function emptyLabel(filter: FilterMode) {
  if (filter === "new") return "Новых заказов пока нет.";
  if (filter === "accepted") return "В работе пусто.";
  if (filter === "done") return "Готовых к выдаче нет.";
  return "В архиве пока пусто.";
}

function filterForStatus(status: string): FilterMode {
  if (status === "accepted") return "accepted";
  if (status === "done") return "done";
  if (status === "issued" || status === "cancelled") return "archive";
  return "new";
}

function statusMarker(status: string) {
  if (status === "accepted") return "🟡";
  if (status === "done") return "🟢";
  if (status === "issued") return "✅";
  if (status === "cancelled") return "❌";
  return "🔴";
}

function statusBorderClass(status: string) {
  if (status === "new") return "border-rose-400/40";
  if (status === "accepted") return "border-amber-400/40";
  if (status === "done") return "border-emerald-400/40";
  if (status === "issued") return "border-line";
  if (status === "cancelled") return "border-line opacity-90";
  return "border-line";
}

function statusLabel(status: string) {
  if (status === "new") return "Новый";
  if (status === "accepted") return "В работе";
  if (status === "done") return "Готов";
  if (status === "issued") return "Выдан";
  if (status === "cancelled") return "Отменён";
  return status;
}

function pickupLabel(pickup: string, pickupTime: string | null) {
  if (pickup === "now") return "как можно скорее";
  if (pickup === "soon") return "через 15–20 минут";
  if (pickup === "time") {
    return pickupTime?.trim() ? `ко времени ${pickupTime.trim()}` : "ко времени";
  }
  return pickup || "—";
}

function paymentMethodLabel(method: string) {
  if (method === "on_pickup") return "при получении";
  if (method === "manual_transfer") return "перевод";
  return method;
}

function paymentStatusLabel(status: string) {
  if (status === "awaiting") return "ожидает";
  if (status === "paid") return "оплачен";
  if (status === "cancelled") return "отменён";
  return status;
}

function formatRub(value: number) {
  return `${Math.max(0, Math.round(value)).toLocaleString("ru-RU")} ₽`;
}

function formatTime(iso: string) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Build tel: href; digits-only for dialers. Empty if no usable number. */
function telHref(phone: string) {
  let digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) {
    digits = `7${digits.slice(1)}`;
  }
  if (digits.length < 11) return "";
  return `tel:+${digits}`;
}
