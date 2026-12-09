"use client";

import { useCallback, useEffect, useState } from "react";
import { getKassaSupabase } from "@/lib/kassa-supabase";
import {
  dismissKassaPushPrompt,
  getKassaNotificationPermission,
  isKassaPushPromptDismissed,
  kassaPushSupported,
  subscribeKassaPush,
} from "@/lib/kassa-push-client";

type Props = {
  enabled: boolean;
};

/**
 * Soft opt-in after KassaGate ready. Permission only after user taps «Включить».
 * Refusal never blocks the orders feed.
 */
export function KassaPushOptIn({ enabled }: Props) {
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!enabled) {
        setVisible(false);
        return;
      }
      if (!kassaPushSupported()) {
        setVisible(false);
        return;
      }
      if (isKassaPushPromptDismissed()) {
        setVisible(false);
        return;
      }
      const permission = getKassaNotificationPermission();
      if (permission === "denied" || permission === "unsupported") {
        setVisible(false);
        return;
      }
      if (permission === "granted") {
        setVisible(false);
        // Already granted — quietly refresh server subscription once.
        void (async () => {
          const { data } = await getKassaSupabase().auth.getSession();
          const token = data.session?.access_token;
          if (!token) return;
          await subscribeKassaPush(token);
        })();
        return;
      }
      setVisible(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [enabled]);

  const enable = useCallback(async () => {
    setPending(true);
    setMessage("");
    try {
      const { data } = await getKassaSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setMessage("Сессия истекла — войдите снова");
        setPending(false);
        return;
      }
      const result = await subscribeKassaPush(token);
      if (result.ok) {
        setVisible(false);
        setPending(false);
        return;
      }
      if (result.reason === "denied") {
        dismissKassaPushPrompt();
        setVisible(false);
        setPending(false);
        return;
      }
      setMessage(
        result.reason === "vapid"
          ? "Уведомления на сервере ещё не настроены"
          : "Не удалось включить уведомления",
      );
    } catch {
      setMessage("Не удалось включить уведомления");
    }
    setPending(false);
  }, []);

  const dismiss = () => {
    dismissKassaPushPrompt();
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <div className="mt-4 rounded-2xl border border-accent/30 bg-card px-4 py-3">
      <p className="text-sm font-semibold text-foreground">Новые заказы на телефон</p>
      <p className="mt-1 text-sm leading-5 text-muted">
        Можно получать уведомление, даже когда касса свёрнута. Без имени и телефона гостя.
      </p>
      {message ? (
        <p className="panel-danger-text mt-2 text-sm" role="alert">
          {message}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => void enable()}
          className="panel-btn panel-btn-primary min-h-11 px-4"
        >
          {pending ? "Подключаем…" : "Включить"}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={dismiss}
          className="min-h-11 rounded-xl px-3 text-sm font-semibold text-muted"
        >
          Не сейчас
        </button>
      </div>
    </div>
  );
}
