"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabase } from "@/lib/supabase";
import {
  armStaffOrderAlertSoundUnlock,
  playStaffOrderAlertSound,
  unlockStaffOrderAlertSound,
} from "@/lib/staff-order-alert-sound";
import { StaffSoundEnableButton } from "@/components/staff-sound-enable-button";
import {
  getOwnerPushStatus,
  listenOwnerPushSubscriptionChange,
  ownerPushFailMessage,
  ownerPushSupported,
  subscribeOwnerPush,
  unsubscribeOwnerPush,
} from "@/lib/owner-push-client";

const POLL_MS = 5000;

type NewOrder = {
  id: string;
  code: string;
  createdAt: string;
  total: number;
  status: "new";
};

type PushUi = "checking" | "off" | "active" | "broken";

/**
 * Owner cabinet: in-tab alert + optional Web Push (no cashier registration).
 */
export function OwnerNewOrderAlert() {
  const [alertOrder, setAlertOrder] = useState<NewOrder | null>(null);
  const [newCount, setNewCount] = useState(0);
  const [pushUi, setPushUi] = useState<PushUi>("checking");
  const [pushMessage, setPushMessage] = useState("");
  const [pushPending, setPushPending] = useState(false);
  const knownIdsRef = useRef<Set<string> | null>(null);
  const dismissedIdsRef = useRef<Set<string>>(new Set());
  const loadRef = useRef<() => Promise<void>>(async () => undefined);

  const getToken = useCallback(async () => {
    const supabase = getSupabase();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    return session?.access_token ?? null;
  }, []);

  const refreshPush = useCallback(async () => {
    if (!ownerPushSupported()) {
      setPushUi("off");
      setPushMessage(ownerPushFailMessage("unsupported"));
      return;
    }
    const token = await getToken();
    if (!token) {
      setPushUi("off");
      return;
    }
    const status = await getOwnerPushStatus(token);
    if (status.permission === "denied") {
      setPushUi("off");
      setPushMessage(ownerPushFailMessage("denied"));
      return;
    }
    if (status.active) {
      setPushUi("active");
      setPushMessage("");
      return;
    }
    if (status.permission === "granted" && (!status.local || !status.serverActive)) {
      setPushUi("broken");
      setPushMessage(
        !status.local
          ? "Разрешение есть, но подписка кабинета не создана."
          : ownerPushFailMessage("inactive"),
      );
      return;
    }
    setPushUi("off");
    setPushMessage("");
  }, [getToken]);

  const load = useCallback(async () => {
    const result = await ownerAuthorized("/api/owner/orders/new?limit=20");
    if (!result.ok) return;

    const rows = Array.isArray(result.payload.orders) ? result.payload.orders : [];
    const orders = rows.filter(isNewOrder);
    setNewCount(orders.length);

    const currentIds = new Set(orders.map((order) => order.id));
    for (const id of [...dismissedIdsRef.current]) {
      if (!currentIds.has(id)) dismissedIdsRef.current.delete(id);
    }

    const known = knownIdsRef.current;
    const visible = orders.filter((order) => !dismissedIdsRef.current.has(order.id));

    if (known === null) {
      knownIdsRef.current = currentIds;
      setAlertOrder(visible[0] ?? null);
      return;
    }

    const fresh = orders.filter((order) => !known.has(order.id));
    knownIdsRef.current = currentIds;

    if (fresh.length > 0) {
      const newest = [...fresh].sort(
        (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
      )[0];
      if (newest) {
        dismissedIdsRef.current.delete(newest.id);
        setAlertOrder(newest);
        playStaffOrderAlertSound();
      }
      return;
    }

    setAlertOrder((current) => {
      if (current && currentIds.has(current.id) && !dismissedIdsRef.current.has(current.id)) {
        return current;
      }
      return visible[0] ?? null;
    });
  }, []);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    armStaffOrderAlertSoundUnlock();
    const timer = window.setTimeout(() => {
      void load();
      void refreshPush();
    }, 0);
    const interval = window.setInterval(() => {
      void load();
    }, POLL_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [load, refreshPush]);

  useEffect(() => {
    return listenOwnerPushSubscriptionChange(getToken);
  }, [getToken]);

  useEffect(() => {
    let last = 0;
    const refresh = () => {
      const now = Date.now();
      if (now - last < 800) return;
      last = now;
      void loadRef.current();
      void refreshPush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refreshPush]);

  const enablePush = async () => {
    setPushPending(true);
    setPushMessage("");
    const token = await getToken();
    if (!token) {
      setPushMessage(ownerPushFailMessage("auth"));
      setPushPending(false);
      return;
    }
    const result = await subscribeOwnerPush(token);
    if (result.ok) {
      setPushUi("active");
      setPushMessage("");
    } else {
      setPushUi(result.reason === "denied" ? "off" : "broken");
      setPushMessage(result.message);
    }
    setPushPending(false);
  };

  const disablePush = async () => {
    setPushPending(true);
    const token = await getToken();
    await unsubscribeOwnerPush(token);
    setPushUi("off");
    setPushMessage("Фоновые уведомления отключены на этом устройстве");
    setPushPending(false);
  };

  const order = alertOrder;
  const kassaHref = order ? `/kassa/?order=${encodeURIComponent(order.id)}` : "/kassa/";

  return (
    <div className="mt-6 grid gap-3">
      <StaffSoundEnableButton />

      <div className="rounded-2xl border border-accent/30 bg-card px-4 py-3">
        <p className="text-sm font-semibold text-foreground">Фоновые уведомления владельца</p>
        <p className="mt-1 text-sm leading-5 text-muted">
          Web Push кабинета (`/admin/`) — без регистрации кассиром. Доставка при свёрнутом браузере
          и заблокированном экране, если Android/Chrome разрешают.
        </p>
        {pushUi === "active" ? (
          <p className="mt-2 text-sm font-semibold text-accent" role="status">
            Уведомления включены и подтверждены на сервере
          </p>
        ) : null}
        {pushMessage ? (
          <p className="panel-danger-text mt-2 text-sm" role="alert">
            {pushMessage}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {pushUi !== "active" ? (
            <button
              type="button"
              disabled={pushPending || pushUi === "checking"}
              onClick={() => void enablePush()}
              className="panel-btn panel-btn-primary min-h-11 px-4 text-sm"
            >
              {pushPending ? "Подключаем…" : pushUi === "broken" ? "Исправить" : "Включить"}
            </button>
          ) : (
            <button
              type="button"
              disabled={pushPending}
              onClick={() => void disablePush()}
              className="min-h-11 rounded-xl border border-line px-3 text-sm font-semibold text-muted"
            >
              Отключить
            </button>
          )}
        </div>
      </div>

      {alertOrder || newCount > 0 ? (
        <div
          className="rounded-2xl border-2 border-rose-400/60 bg-rose-500/15 px-4 py-4 shadow-[0_0_0_1px_rgba(251,113,133,0.2)]"
          role="alert"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] font-extrabold tracking-[0.04em] text-rose-100 uppercase">
                {newCount > 1 ? `Новые заказы · ${newCount}` : "Новый заказ"}
              </p>
              {order ? (
                <>
                  <p className="mt-1 text-xl font-bold text-foreground">#{order.code}</p>
                  <p className="mt-1 text-sm text-muted">
                    {formatRub(order.total)}
                    {order.createdAt ? ` · ${formatTime(order.createdAt)}` : ""}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-sm text-muted">
                  Есть необработанные заказы со статусом «новый».
                </p>
              )}
              <p className="mt-2 text-sm leading-5 text-foreground/90">
                Откройте «Кассу», чтобы принять заказ.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href={kassaHref}
                target="_blank"
                rel="noopener noreferrer"
                className="panel-btn panel-btn-primary inline-flex min-h-11 items-center justify-center px-4 text-sm"
                onClick={() => unlockStaffOrderAlertSound()}
              >
                Открыть в Кассе
              </a>
              {order ? (
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-line px-3 text-sm font-semibold text-muted"
                  onClick={() => {
                    unlockStaffOrderAlertSound();
                    dismissedIdsRef.current.add(order.id);
                    setAlertOrder(null);
                  }}
                >
                  Скрыть
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function isNewOrder(value: unknown): value is NewOrder {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.code === "string" &&
    typeof row.createdAt === "string" &&
    typeof row.total === "number" &&
    row.status === "new"
  );
}

function formatRub(value: number) {
  return `${Math.max(0, Math.round(value)).toLocaleString("ru-RU")} ₽`;
}

function formatTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function ownerAuthorized(path: string, init?: RequestInit) {
  const supabase = getSupabase();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    return { ok: false as const, message: "Войдите снова" };
  }

  try {
    const response = await fetch(path, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        Authorization: `Bearer ${session.access_token}`,
      },
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok || payload.ok !== true) {
      return {
        ok: false as const,
        message:
          typeof payload.message === "string"
            ? payload.message
            : "Не удалось проверить новые заказы",
      };
    }
    return { ok: true as const, payload };
  } catch {
    return { ok: false as const, message: "Нет связи" };
  }
}
