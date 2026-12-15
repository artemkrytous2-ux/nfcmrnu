"use client";

import { useCallback, useEffect, useState } from "react";
import {
  HomePurchaseButton,
  HomePurchaseLeadsProvider,
} from "@/components/home-purchase-leads";
import { MONTH_PLAN_BENEFITS } from "@/lib/activation-plans";
import { HOME_PURCHASE_OFFERS } from "@/lib/home-purchase-offers";
import { getSupabase } from "@/lib/supabase";
import { isTrialPlanCode } from "@/lib/subscription-lifecycle";

type OwnerSubscriptionPayload = {
  ok?: unknown;
  trialActive?: unknown;
  subscription?: {
    planCode?: unknown;
    daysRemaining?: unknown;
    endsAt?: unknown;
    statusLabel?: unknown;
  } | null;
};

const MONTH_OFFER = HOME_PURCHASE_OFFERS.month_990;
const MONTHS6_OFFER = HOME_PURCHASE_OFFERS.months6_4490;

/**
 * Owner cabinet: trial info (server days) + «Продлить тариф» using homepage offers.
 * Does not activate paid plans client-side — only lead / Telegram (same as site).
 */
export function OwnerBillingBar() {
  return <OwnerBillingBarInner />;
}

function OwnerBillingBarInner() {
  const [trialActive, setTrialActive] = useState(false);
  const [daysRemaining, setDaysRemaining] = useState<number | null>(null);
  const [plansOpen, setPlansOpen] = useState(false);
  const [loadError, setLoadError] = useState("");

  const refresh = useCallback(async () => {
    setLoadError("");
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setTrialActive(false);
        setDaysRemaining(null);
        return;
      }
      const response = await fetch("/api/owner/subscription", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as OwnerSubscriptionPayload | null;
      if (!response.ok || !json || json.ok !== true) {
        setLoadError("Не удалось обновить данные подписки");
        return;
      }
      const days =
        typeof json.subscription?.daysRemaining === "number" ? json.subscription.daysRemaining : null;
      const planCode = json.subscription?.planCode;
      const active =
        json.trialActive === true &&
        typeof planCode === "string" &&
        isTrialPlanCode(planCode) &&
        typeof days === "number" &&
        days > 0;
      setTrialActive(active);
      setDaysRemaining(active ? days : null);
    } catch {
      setLoadError("Не удалось обновить данные подписки");
    }
  }, []);

  useEffect(() => {
    const boot = window.setTimeout(() => {
      void refresh();
    }, 0);

    const onResume = () => {
      if (document.visibilityState === "hidden") return;
      void refresh();
    };
    const onPageShow = () => {
      void refresh();
    };

    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.clearTimeout(boot);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [refresh]);

  const closePlans = useCallback(() => {
    setPlansOpen(false);
    void refresh();
  }, [refresh]);

  return (
    <HomePurchaseLeadsProvider onLeadSent={() => void refresh()}>
      <div className="mt-5 grid gap-3">
        {trialActive && typeof daysRemaining === "number" ? (
          <section className="rounded-2xl border border-[#ef4444]/45 bg-[#ef4444]/10 px-4 py-4 sm:px-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold tracking-[0.06em] text-[#ef4444] uppercase">
                  Пробный период
                </p>
                <p className="mt-2 text-[15px] leading-6 text-foreground">
                  Пробный период — осталось{" "}
                  <span className="font-semibold tabular-nums text-[#ef4444]">{daysRemaining}</span>{" "}
                  {daysWord(daysRemaining)}. Пользуйтесь всеми возможностями NFCMENU бесплатно.
                </p>
              </div>
              <ExtendTariffButton onClick={() => setPlansOpen(true)} className="w-full shrink-0 sm:w-auto" />
            </div>
          </section>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <ExtendTariffButton onClick={() => setPlansOpen(true)} />
          </div>
        )}

        {loadError ? (
          <p className="text-sm text-accent" role="status">
            {loadError}
          </p>
        ) : null}

        {plansOpen ? <OwnerPlansModal onClose={closePlans} /> : null}
      </div>
    </HomePurchaseLeadsProvider>
  );
}

function ExtendTariffButton({
  onClick,
  className = "",
}: {
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex h-11 items-center justify-center rounded-full bg-[#14d66a] px-5 text-sm font-semibold text-[#062117] transition-opacity hover:opacity-90 ${className}`}
    >
      Продлить тариф
    </button>
  );
}

function OwnerPlansModal({ onClose }: { onClose: () => void }) {
  const monthPrice = formatRub(MONTH_OFFER.amountRub);
  const months6Price = formatRub(MONTHS6_OFFER.amountRub);
  const months6Savings = MONTH_OFFER.amountRub * 6 - MONTHS6_OFFER.amountRub;

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-6">
      <button type="button" className="absolute inset-0 cursor-default" aria-label="Закрыть" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Продление тарифа"
        className="relative z-10 flex max-h-[min(100vh,820px)] w-full max-w-2xl flex-col overflow-y-auto rounded-t-3xl border border-line bg-card p-5 shadow-2xl sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-extrabold tracking-tight text-foreground">Продлить тариф</h2>
            <p className="mt-2 text-[15px] leading-6 text-muted">
              Актуальные предложения NFCMENU. Онлайн-оплата здесь не активирует тариф автоматически —
              оставьте заявку, и мы подключим подписку после подтверждения оплаты.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full border border-line px-3 py-1 text-sm text-muted"
            aria-label="Закрыть"
          >
            ✕
          </button>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <article className="flex flex-col rounded-2xl border border-line bg-background p-4">
            <h3 className="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
              {MONTH_OFFER.title}
            </h3>
            <p className="mt-3 text-3xl font-extrabold tracking-tight text-foreground">{monthPrice}</p>
            <p className="mt-1 text-sm text-muted">в месяц</p>
            <ul className="mt-4 space-y-2 border-t border-line pt-4 text-[14px] leading-5 text-foreground">
              {MONTH_PLAN_BENEFITS.map((benefit) => (
                <li key={benefit} className="flex gap-2">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#14d66a]" aria-hidden="true" />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
            <HomePurchaseButton
              offerCode={MONTH_OFFER.code}
              className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-full bg-[#14d66a] px-5 text-sm font-semibold text-[#062117]"
            >
              Выбрать
            </HomePurchaseButton>
          </article>

          <article className="flex flex-col rounded-2xl border border-[#14d66a]/40 bg-[#14d66a]/10 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
                {MONTHS6_OFFER.title}
              </h3>
              <span className="rounded-full bg-[#14d66a]/20 px-2 py-0.5 text-[11px] font-semibold text-[#14d66a] uppercase">
                Выгодно
              </span>
            </div>
            <p className="mt-3 text-3xl font-extrabold tracking-tight text-foreground">{months6Price}</p>
            <p className="mt-1 text-sm text-muted">за 6 месяцев</p>
            {months6Savings > 0 ? (
              <p className="mt-3 rounded-xl border border-[#14d66a]/35 bg-background/70 px-3 py-2 text-[13px] font-semibold text-[#14d66a]">
                Экономия {formatRub(months6Savings)} — полтора месяца бесплатно
              </p>
            ) : null}
            <ul className="mt-4 space-y-2 border-t border-line/80 pt-4 text-[14px] leading-5 text-foreground">
              {MONTH_PLAN_BENEFITS.map((benefit) => (
                <li key={benefit} className="flex gap-2">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#14d66a]" aria-hidden="true" />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[13px] leading-5 text-muted">В подарок: собственный домен</p>
            <HomePurchaseButton
              offerCode={MONTHS6_OFFER.code}
              className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-full bg-[#14d66a] px-5 text-sm font-semibold text-[#062117]"
            >
              Выбрать
            </HomePurchaseButton>
          </article>
        </div>
      </div>
    </div>
  );
}

function formatRub(amount: number) {
  return `${amount.toLocaleString("ru-RU")} ₽`;
}

function daysWord(days: number) {
  const n = Math.abs(days) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return "дней";
  if (n1 === 1) return "день";
  if (n1 >= 2 && n1 <= 4) return "дня";
  return "дней";
}
