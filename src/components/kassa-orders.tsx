"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getKassaAccessToken } from "@/lib/kassa-session";
import type { GuestOrderStatus } from "@/lib/guest-order-session";
import {
  armStaffOrderAlertSoundUnlock,
  playStaffOrderAlertSound,
  unlockStaffOrderAlertSound,
} from "@/lib/staff-order-alert-sound";

const POLL_MS = 4000;
const FETCH_LIMIT = 80;
const ORDER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UI tabs — «Все» is the cashier home. Backed by existing API filters only. */
type FilterMode = "all" | "new" | "accepted" | "done" | "issued";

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

type StatusCounts = {
  all: number;
  new: number;
  accepted: number;
  done: number;
  issued: number;
};

type KassaOrdersProps = {
  venueName: string;
  cashierLabel: string;
  login: string;
  onSignOut: () => void;
  onSessionInvalid: () => void;
  onDisabled: (message: string) => void;
  headerExtra?: ReactNode;
};

const FILTERS: Array<{ id: FilterMode; label: string; short: string }> = [
  { id: "all", label: "Все заказы", short: "Все" },
  { id: "new", label: "Новые", short: "Новые" },
  { id: "accepted", label: "Принятые", short: "Принят." },
  { id: "done", label: "Готовые", short: "Готов." },
  { id: "issued", label: "Выданные", short: "Выдан." },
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
  const [filter, setFilter] = useState<FilterMode>("all");
  const [allOrders, setAllOrders] = useState<FeedOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<Banner>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [actionPendingId, setActionPendingId] = useState<string | null>(null);
  const [newOrderAlert, setNewOrderAlert] = useState<{
    id: string;
    code: string;
  } | null>(null);
  /** null = not primed (first successful snapshot → no sound). */
  const knownNewIdsRef = useRef<Set<string> | null>(null);
  const loadListRef = useRef<(opts?: { quiet?: boolean }) => Promise<void>>(
    async () => undefined,
  );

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
      if (status === 401 || status === 403) {
        onSessionInvalid();
        return true;
      }
      if (!opts?.quiet && status >= 500) {
        setBanner({
          kind: "error",
          text: "Сервер временно недоступен. Повторим через несколько секунд.",
        });
      }
      return false;
    },
    [onDisabled, onSessionInvalid],
  );

  /**
   * Load via existing API filters only: `active` + `archive`.
   * Merge client-side → «Все заказы» + counters without new endpoints.
   */
  const loadList = useCallback(
    async (opts?: { quiet?: boolean }) => {
      const token = await getAccessToken();
      if (!token) {
        if (opts?.quiet) return;
        onSessionInvalid();
        return;
      }
      if (!opts?.quiet) setLoading(true);
      try {
        const headers = { Authorization: `Bearer ${token}` };
        const [activeRes, archiveRes] = await Promise.all([
          fetch(`/api/kassa/orders?filter=active&limit=${FETCH_LIMIT}`, {
            headers,
            cache: "no-store",
          }),
          fetch(`/api/kassa/orders?filter=archive&limit=${FETCH_LIMIT}`, {
            headers,
            cache: "no-store",
          }),
        ]);

        const activePayload = (await activeRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (handleAuthFailure(activeRes.status, activePayload, opts)) return;

        const archivePayload = (await archiveRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (handleAuthFailure(archiveRes.status, archivePayload, opts)) return;

        if (
          !activeRes.ok ||
          !activePayload ||
          activePayload.ok !== true ||
          !archiveRes.ok ||
          !archivePayload ||
          archivePayload.ok !== true
        ) {
          if (!opts?.quiet) {
            const message =
              (typeof activePayload?.message === "string" && activePayload.message) ||
              (typeof archivePayload?.message === "string" && archivePayload.message) ||
              "Не удалось загрузить заказы";
            setBanner({ kind: "error", text: message });
          }
          return;
        }

        const activeList = Array.isArray(activePayload.orders)
          ? (activePayload.orders as FeedOrder[])
          : [];
        const archiveList = Array.isArray(archivePayload.orders)
          ? (archivePayload.orders as FeedOrder[])
          : [];
        setAllOrders(mergeOrders(activeList, archiveList));
        if (!opts?.quiet) setBanner(null);
      } catch {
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
    loadListRef.current = loadList;
  }, [loadList]);

  useEffect(() => {
    armStaffOrderAlertSoundUnlock();
    const timer = window.setTimeout(() => {
      void loadList();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadList]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadList({ quiet: true });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [loadList]);

  // Wake / network / tab focus: refresh immediately (orders created while offline).
  useEffect(() => {
    let lastRefreshAt = 0;
    const refreshSoon = () => {
      const now = Date.now();
      if (now - lastRefreshAt < 800) return;
      lastRefreshAt = now;
      void loadListRef.current({ quiet: true });
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshSoon();
    };
    const onPageShow = () => refreshSoon();
    const onOnline = () => refreshSoon();
    const onFocus = () => refreshSoon();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Detect newly arrived status=new orders once (not on every poll of the same set).
  useEffect(() => {
    const currentNew = allOrders.filter((order) => order.status === "new");
    const currentIds = new Set(currentNew.map((order) => order.id));
    const known = knownNewIdsRef.current;

    if (known === null) {
      // First snapshot after load — baseline, no alert (including reconnect catch-up seed).
      if (allOrders.length > 0 || !loading) {
        knownNewIdsRef.current = currentIds;
      }
      return;
    }

    const fresh = currentNew.filter((order) => !known.has(order.id));
    knownNewIdsRef.current = currentIds;

    if (fresh.length === 0) {
      setNewOrderAlert((current) => {
        if (!current) return current;
        return currentIds.has(current.id) ? current : null;
      });
      return;
    }

    const newest = [...fresh].sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
    )[0];
    if (!newest) return;

    setNewOrderAlert({ id: newest.id, code: newest.code || shortCode(newest.id) });
    setHighlightId(newest.id);
    playStaffOrderAlertSound();
  }, [allOrders, loading]);

  // Deep link: keep «Все» so the order stays visible after status changes; jump to tab only for focus.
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
          setFilter(filterForStatus(order.status));
          setExpandedId(order.id);
          setHighlightId(order.id);
          setAllOrders((current) => upsertOrder(current, order));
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

  const counts = useMemo(() => countOrders(allOrders), [allOrders]);

  const orders = useMemo(
    () => allOrders.filter((order) => matchesFilter(order, filter)),
    [allOrders, filter],
  );

  const runAction = async (orderId: string, action: OrderAction) => {
    if (actionPendingId) return;
    const current = allOrders.find((row) => row.id === orderId);
    if (current && !current.availableActions.includes(action)) {
      setBanner({ kind: "info", text: "Это действие уже недоступно для заказа" });
      return;
    }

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
    <div className="mx-auto flex min-h-full w-full max-w-xl flex-col px-3 pb-8 sm:max-w-2xl sm:px-6 sm:pb-10">
      <header className="flex flex-wrap items-start justify-between gap-3 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-8">
        <div className="min-w-0">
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
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            className="min-h-11 rounded-xl px-3 text-sm font-semibold text-accent"
            onClick={() => void loadList()}
          >
            Обновить
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-11 rounded-xl border border-line px-3 text-sm font-semibold text-muted"
          >
            Выйти
          </button>
        </div>
      </header>

      {headerExtra}

      {newOrderAlert ? (
        <div
          className="mt-4 rounded-2xl border-2 border-rose-400/70 bg-rose-500/20 px-4 py-3 shadow-[0_0_0_1px_rgba(251,113,133,0.25)]"
          role="alert"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] font-extrabold tracking-[0.04em] text-rose-100 uppercase">
                Новый заказ
              </p>
              <p className="mt-1 text-lg font-bold text-foreground">
                #{newOrderAlert.code}
              </p>
              <p className="mt-1 text-sm text-rose-50/90">
                Проверьте заказ и примите его в работу.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="panel-btn panel-btn-primary inline-flex min-h-11 items-center justify-center px-4 text-sm"
                onClick={() => {
                  unlockStaffOrderAlertSound();
                  setFilter("new");
                  setExpandedId(newOrderAlert.id);
                  setHighlightId(newOrderAlert.id);
                  setNewOrderAlert(null);
                }}
              >
                Открыть
              </button>
              <button
                type="button"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-rose-200/40 px-3 text-sm font-semibold text-rose-50"
                onClick={() => {
                  unlockStaffOrderAlertSound();
                  setNewOrderAlert(null);
                }}
              >
                Скрыть
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div
        className="sticky top-0 z-20 -mx-3 mt-4 border-b border-line/80 bg-background/95 px-3 py-2 backdrop-blur-md sm:-mx-6 sm:px-6"
        style={{ top: "env(safe-area-inset-top, 0px)" }}
      >
        <div
          className="flex gap-1 overflow-x-auto rounded-2xl border border-line bg-card p-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="tablist"
          aria-label="Фильтр заказов"
        >
          {FILTERS.map((tab) => {
            const selected = filter === tab.id;
            const count = counts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={`${tab.label}, ${count}`}
                onClick={() => {
                  setFilter(tab.id);
                  setBanner(null);
                }}
                className={`flex min-h-11 min-w-[3.75rem] flex-1 flex-col items-center justify-center rounded-xl px-1.5 py-1.5 transition sm:min-w-[4.5rem] sm:px-2 ${
                  selected
                    ? "bg-accent text-[#062117] shadow-sm"
                    : "text-muted hover:text-foreground"
                }`}
              >
                <span className="text-[11px] font-bold leading-none sm:text-[12px]">
                  <span className="sm:hidden">{tab.short}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                </span>
                <span
                  className={`mt-1 text-[11px] font-extrabold leading-none tabular-nums ${
                    selected ? "text-[#062117]/90" : "text-muted"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {banner ? <BannerView banner={banner} /> : null}

      {loading && allOrders.length === 0 ? (
        <div className="mt-4 grid gap-3">
          <div className="h-40 animate-pulse rounded-2xl bg-card" />
          <div className="h-40 animate-pulse rounded-2xl bg-card" />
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
  const showAllItems = expanded || order.status === "new";
  const previewItems = showAllItems ? items : items.slice(0, 3);
  const hiddenCount = showAllItems ? 0 : Math.max(0, items.length - previewItems.length);
  const isNew = order.status === "new";

  useEffect(() => {
    if (!highlighted) return;
    const node = document.getElementById(`kassa-order-${order.id}`);
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlighted, order.id]);

  return (
    <article
      className={`rounded-2xl border bg-card px-3.5 py-3.5 sm:px-4 sm:py-4 ${statusBorderClass(
        order.status,
      )} ${isNew ? "bg-rose-500/[0.06] shadow-[0_0_0_1px_color-mix(in_srgb,var(--accent)_12%,transparent)]" : ""} ${
        highlighted ? "ring-2 ring-accent ring-offset-2 ring-offset-background" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[16px] font-bold leading-5 text-foreground">#{order.code}</p>
            <StatusBadge status={order.status} />
          </div>
          <p className="mt-1.5 text-sm text-muted">
            {formatTime(order.createdAt)}
            {order.customerName ? ` · ${order.customerName}` : ""}
          </p>
        </div>
        <p className="shrink-0 text-[16px] font-extrabold tabular-nums text-foreground">
          {formatRub(order.total)}
        </p>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <span className="inline-flex min-h-8 items-center rounded-full border border-line bg-background/70 px-2.5 text-[12px] font-semibold text-foreground">
          {orderTypeLabel(order.pickup, order.pickupTime)}
        </span>
        {order.paymentMethod ? (
          <span className="inline-flex min-h-8 items-center rounded-full border border-line bg-background/70 px-2.5 text-[12px] font-semibold text-muted">
            {paymentMethodLabel(order.paymentMethod)}
            {order.paymentStatus === "awaiting" ? " · ждёт оплату" : ""}
            {order.paymentStatus === "paid" ? " · оплачен" : ""}
          </span>
        ) : null}
      </div>

      {order.comment ? (
        <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm leading-5 text-foreground">
          <span className="font-semibold">Комментарий: </span>
          {order.comment}
        </p>
      ) : null}

      <ul className="mt-3 grid gap-1.5">
        {previewItems.map((item, index) => (
          <li
            key={`${item.productName}-${index}`}
            className="flex justify-between gap-3 text-sm leading-5 text-muted"
          >
            <span className="min-w-0 text-foreground">
              {item.productName}
              <span className="text-muted"> × {item.quantity}</span>
            </span>
            <span className="shrink-0 tabular-nums">{formatRub(item.lineTotal)}</span>
          </li>
        ))}
        {hiddenCount > 0 ? (
          <li className="text-sm text-muted">… ещё {hiddenCount} поз.</li>
        ) : null}
      </ul>

      {expanded && order.customerPhone ? (
        <p className="mt-3 text-sm text-muted">
          Телефон:{" "}
          <a href={phoneHref || undefined} className="font-medium text-accent">
            {order.customerPhone}
          </a>
        </p>
      ) : null}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {order.availableActions.includes("accept") ? (
          <ActionButton
            label="Принять заказ"
            pending={pending}
            emphasis="primary"
            onClick={() => onAction("accept")}
          />
        ) : null}
        {order.availableActions.includes("mark_ready") ? (
          <ActionButton
            label="Отметить готовым"
            pending={pending}
            emphasis="primary"
            onClick={() => onAction("mark_ready")}
          />
        ) : null}
        {order.availableActions.includes("mark_issued") ? (
          <ActionButton
            label="Выдать заказ"
            pending={pending}
            emphasis="primary"
            onClick={() => onAction("mark_issued")}
          />
        ) : null}

        <div className="flex gap-2">
          {phoneHref ? (
            <a
              href={phoneHref}
              className="inline-flex min-h-12 flex-1 items-center justify-center rounded-xl border border-line px-3 text-sm font-semibold text-foreground sm:flex-none sm:px-4"
            >
              Позвонить
            </a>
          ) : null}
          <button
            type="button"
            onClick={onToggleExpand}
            className="inline-flex min-h-12 flex-1 items-center justify-center rounded-xl px-3 text-sm font-semibold text-accent sm:flex-none"
          >
            {expanded ? "Свернуть" : "Подробнее"}
          </button>
        </div>
      </div>
    </article>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex min-h-7 items-center gap-1 rounded-full px-2.5 text-[12px] font-bold ${statusBadgeClass(
        status,
      )}`}
    >
      <span aria-hidden>{statusMarker(status)}</span>
      {statusLabel(status)}
    </span>
  );
}

function ActionButton({
  label,
  pending,
  emphasis,
  onClick,
}: {
  label: string;
  pending: boolean;
  emphasis: "primary" | "ghost";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={pending}
      onClick={onClick}
      className={
        emphasis === "primary"
          ? "panel-btn panel-btn-primary inline-flex min-h-12 w-full flex-1 items-center justify-center px-4 text-[15px] sm:min-w-[12rem] sm:flex-none"
          : "inline-flex min-h-12 flex-1 items-center justify-center rounded-xl border border-line px-3 text-sm font-semibold"
      }
    >
      {pending ? "Обновляем…" : label}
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

function mergeOrders(active: FeedOrder[], archive: FeedOrder[]): FeedOrder[] {
  const map = new Map<string, FeedOrder>();
  for (const order of [...active, ...archive]) {
    if (!order?.id) continue;
    map.set(order.id, order);
  }
  return [...map.values()].sort((a, b) => {
    const ta = Date.parse(a.createdAt) || 0;
    const tb = Date.parse(b.createdAt) || 0;
    return tb - ta;
  });
}

function upsertOrder(list: FeedOrder[], order: FeedOrder): FeedOrder[] {
  const without = list.filter((row) => row.id !== order.id);
  return mergeOrders([...without, order], []);
}

function countOrders(orders: FeedOrder[]): StatusCounts {
  const counts: StatusCounts = { all: 0, new: 0, accepted: 0, done: 0, issued: 0 };
  for (const order of orders) {
    counts.all += 1;
    if (order.status === "new") counts.new += 1;
    else if (order.status === "accepted") counts.accepted += 1;
    else if (order.status === "done") counts.done += 1;
    else if (order.status === "issued") counts.issued += 1;
  }
  return counts;
}

function matchesFilter(order: FeedOrder, filter: FilterMode) {
  if (filter === "all") return true;
  if (filter === "issued") return order.status === "issued";
  return order.status === filter;
}

function emptyLabel(filter: FilterMode) {
  if (filter === "all") return "Заказов пока нет.";
  if (filter === "new") return "Новых заказов пока нет.";
  if (filter === "accepted") return "Принятых заказов пока нет.";
  if (filter === "done") return "Готовых к выдаче нет.";
  return "Выданных заказов пока нет.";
}

function filterForStatus(status: string): FilterMode {
  if (status === "accepted") return "accepted";
  if (status === "done") return "done";
  if (status === "issued") return "issued";
  if (status === "cancelled") return "all";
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
  if (status === "new") return "border-rose-400/55";
  if (status === "accepted") return "border-amber-400/45";
  if (status === "done") return "border-emerald-400/45";
  if (status === "issued") return "border-line";
  if (status === "cancelled") return "border-line opacity-85";
  return "border-line";
}

function statusBadgeClass(status: string) {
  if (status === "new") return "bg-rose-500/20 text-rose-100";
  if (status === "accepted") return "bg-amber-500/20 text-amber-100";
  if (status === "done") return "bg-emerald-500/20 text-emerald-100";
  if (status === "issued") return "bg-card text-muted border border-line";
  if (status === "cancelled") return "bg-card text-muted border border-line";
  return "bg-card text-muted border border-line";
}

function statusLabel(status: string) {
  if (status === "new") return "Новый";
  if (status === "accepted") return "Принят";
  if (status === "done") return "Готов";
  if (status === "issued") return "Выдан";
  if (status === "cancelled") return "Отменён";
  return status;
}

/** Guest checkout today stores timing (now/soon/time), not delivery/table — show clearly. */
function orderTypeLabel(pickup: string, pickupTime: string | null) {
  if (pickup === "now") return "Самовывоз · сразу";
  if (pickup === "soon") return "Самовывоз · 15–20 мин";
  if (pickup === "time") {
    return pickupTime?.trim()
      ? `Самовывоз · к ${pickupTime.trim()}`
      : "Самовывоз · ко времени";
  }
  if (pickup === "delivery") return "Доставка";
  if (pickup === "table" || pickup === "dine_in") return "За стол";
  return pickup ? `Получение · ${pickup}` : "Самовывоз";
}

function paymentMethodLabel(method: string) {
  if (method === "on_pickup") return "При получении";
  if (method === "manual_transfer") return "Перевод";
  return method;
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

function shortCode(orderId: string) {
  return orderId.replace(/-/g, "").slice(0, 8).toUpperCase();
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
