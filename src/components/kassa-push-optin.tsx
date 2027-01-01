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
  type KassaPushFailReason,
} from "@/lib/kassa-push-client";
import { getKassaAccessToken } from "@/lib/kassa-session";

type Props = {
  enabled: boolean;
};

type UiStatus = "checking" | "prompt" | "broken" | "hidden";

/**
 * Soft opt-in after KassaGate ready.
 * UI clone of the guest ready-push sheet in `order-cart.tsx` (`showPushSheet`):
 * fixed top dialog, same chrome/classes/buttons/mobile stack — kassa copy only.
 * Permission only after «Включить уведомления». No sheet when subscription is active.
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
      setMessage("");
      return;
    }

    if (status.active) {
      setUi("hidden");
      setMessage("");
      return;
    }

    // Permission granted but subscription missing/broken — offer restore (ignore dismiss).
    if (status.permission === "granted" && (!status.local || !status.serverActive)) {
      setUi("broken");
      setMessage(
        !status.local
          ? "Подписка кассы потерялась. Включите уведомления снова."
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
        setUi("broken");
        setPending(false);
        return;
      }
      const result = await subscribeKassaPush(token);
      if (result.ok) {
        setUi("hidden");
        setMessage("");
        setPending(false);
        return;
      }
      if (result.reason === "denied") {
        dismissKassaPushPrompt();
        setUi("hidden");
        setMessage("");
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

  const dismiss = () => {
    dismissKassaPushPrompt();
    setUi("hidden");
    setMessage("");
  };

  if (!enabled || ui === "hidden" || ui === "checking") {
    return null;
  }

  const description =
    ui === "broken"
      ? "Подписка потерялась — восстановите, чтобы снова получать новые заказы на телефон."
      : "Включите уведомления, чтобы получать новые заказы на телефон.";

  // Markup/classes mirrored from guest `showPushSheet` in order-cart.tsx (no separate icon / CSS keyframes there).
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[45] flex justify-center px-3 pt-[max(0.5rem,env(safe-area-inset-top))]">
      <div
        role="dialog"
        aria-modal="false"
        aria-labelledby="kassa-push-optin-title"
        className="pointer-events-auto w-full max-w-[440px] rounded-2xl border border-line bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur-md"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3
              id="kassa-push-optin-title"
              className="text-sm font-semibold leading-5 text-foreground break-words"
            >
              Уведомления о новых заказах
            </h3>
            <p className="mt-1 text-xs leading-4 text-muted break-words">{description}</p>
          </div>
          <button
            type="button"
            aria-label="Закрыть предложение уведомлений"
            disabled={pending}
            onClick={dismiss}
            className="grid size-9 shrink-0 place-items-center rounded-full border border-line text-lg leading-none text-muted disabled:opacity-60"
          >
            ×
          </button>
        </div>
        {message ? (
          <p className="menu-danger mt-2 text-xs leading-4 break-words" role="status">
            {message}
          </p>
        ) : null}
        <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            disabled={pending}
            onClick={() => void enable()}
            className="menu-on-accent flex min-h-11 w-full shrink-0 flex-1 items-center justify-center rounded-full bg-accent px-4 py-2.5 text-sm font-semibold disabled:opacity-60 sm:min-w-0"
          >
            {pending ? "Подключаем…" : "Включить уведомления"}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={dismiss}
            className="flex min-h-11 w-full shrink-0 flex-1 items-center justify-center rounded-full border border-line px-4 py-2.5 text-sm font-medium text-foreground disabled:opacity-60 sm:min-w-0"
          >
            Не сейчас
          </button>
        </div>
      </div>
    </div>
  );
}
