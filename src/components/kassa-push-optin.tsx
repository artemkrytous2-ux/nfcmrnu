"use client";

import { useCallback, useEffect, useState } from "react";
import {
  dismissKassaPushPrompt,
  getKassaPushStatus,
  isKassaPushPromptDismissed,
  kassaPushFailMessage,
  kassaPushSupported,
  listenKassaPushSubscriptionChange,
  subscribeKassaPush,
  syncKassaPushSubscription,
  unsubscribeKassaPush,
  type KassaPushFailReason,
} from "@/lib/kassa-push-client";
import { getKassaAccessToken } from "@/lib/kassa-session";
import { StaffSoundEnableButton } from "@/components/staff-sound-enable-button";

type Props = {
  enabled: boolean;
};

type UiStatus = "checking" | "prompt" | "active" | "broken" | "hidden";

/**
 * Soft opt-in after KassaGate ready. Permission only after user taps «Включить».
 * Shows «включены» only when local SW subscription + server row are both active.
 */
export function KassaPushOptIn({ enabled }: Props) {
  const [ui, setUi] = useState<UiStatus>("checking");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    if (!enabled) {
      setUi("hidden");
      return;
    }
    if (!kassaPushSupported()) {
      setUi("hidden");
      return;
    }

    const token = await getKassaAccessToken();
    if (!token) {
      setUi("hidden");
      return;
    }

    const status = await getKassaPushStatus(token);
    if (status.permission === "denied" || status.permission === "unsupported") {
      setUi("hidden");
      setMessage(
        status.permission === "denied"
          ? kassaPushFailMessage("denied")
          : kassaPushFailMessage("unsupported"),
      );
      return;
    }

    if (status.active) {
      setUi("active");
      setMessage("");
      return;
    }

    // Permission granted but subscription missing/broken — do not claim «включены».
    if (status.permission === "granted" && (!status.local || !status.serverActive)) {
      setUi("broken");
      setMessage(
        !status.local
          ? "Разрешение есть, но подписка кассы не создана. Нажмите «Исправить»."
          : kassaPushFailMessage("inactive"),
      );
      return;
    }

    if (isKassaPushPromptDismissed()) {
      setUi("hidden");
      return;
    }

    setUi("prompt");
    setMessage("");
  }, [enabled]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    return listenKassaPushSubscriptionChange(async () => getKassaAccessToken());
  }, []);

  useEffect(() => {
    const onWake = () => {
      void (async () => {
        const token = await getKassaAccessToken();
        if (!token) return;
        const status = await getKassaPushStatus(token);
        if (status.permission === "granted" && !status.active) {
          await syncKassaPushSubscription(token);
        }
        await refresh();
      })();
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("online", onWake);
    return () => {
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("online", onWake);
    };
  }, [refresh]);

  const enable = useCallback(async () => {
    setPending(true);
    setMessage("");
    try {
      const token = await getKassaAccessToken();
      if (!token) {
        setMessage(kassaPushFailMessage("auth"));
        setPending(false);
        return;
      }
      const result = await subscribeKassaPush(token);
      if (result.ok) {
        setUi("active");
        setMessage("");
        setPending(false);
        return;
      }
      if (result.reason === "denied") {
        dismissKassaPushPrompt();
        setUi("hidden");
        setMessage(result.message);
        setPending(false);
        return;
      }
      setUi("broken");
      setMessage(result.message || kassaPushFailMessage(result.reason as KassaPushFailReason));
    } catch {
      setUi("broken");
      setMessage("Не удалось включить уведомления");
    }
    setPending(false);
  }, []);

  const disable = useCallback(async () => {
    setPending(true);
    const token = await getKassaAccessToken();
    await unsubscribeKassaPush(token);
    setUi("prompt");
    setMessage("Уведомления отключены на этом устройстве");
    setPending(false);
  }, []);

  const dismiss = () => {
    dismissKassaPushPrompt();
    setUi("hidden");
  };

  if (!enabled || ui === "hidden" || ui === "checking") {
    return (
      <div className="mt-4">
        <StaffSoundEnableButton />
      </div>
    );
  }

  return (
    <div className="mt-4 grid gap-3">
      <StaffSoundEnableButton />
      <div className="rounded-2xl border border-accent/30 bg-card px-4 py-3">
        <p className="text-sm font-semibold text-foreground">Новые заказы на телефон</p>
        <p className="mt-1 text-sm leading-5 text-muted">
          Push кассы работает через Service Worker `/kassa/` — даже когда приложение свёрнуто
          (если Android/Chrome разрешают доставку).
        </p>

        {ui === "active" ? (
          <p className="mt-2 text-sm font-semibold text-accent" role="status">
            Уведомления включены и подтверждены на сервере
          </p>
        ) : null}

        {message ? (
          <p className="panel-danger-text mt-2 text-sm" role="alert">
            {message}
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap gap-2">
          {ui === "prompt" || ui === "broken" ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => void enable()}
              className="panel-btn panel-btn-primary min-h-11 px-4"
            >
              {pending ? "Подключаем…" : ui === "broken" ? "Исправить" : "Включить"}
            </button>
          ) : null}
          {ui === "active" ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => void disable()}
              className="min-h-11 rounded-xl border border-line px-3 text-sm font-semibold text-muted"
            >
              Отключить
            </button>
          ) : null}
          {ui === "prompt" ? (
            <button
              type="button"
              disabled={pending}
              onClick={dismiss}
              className="min-h-11 rounded-xl px-3 text-sm font-semibold text-muted"
            >
              Не сейчас
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
