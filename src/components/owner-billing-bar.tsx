"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  HomePurchaseButton,
  HomePurchaseLeadsProvider,
} from "@/components/home-purchase-leads";
import { ACTIVATION_PLANS, MONTH_PLAN_BENEFITS } from "@/lib/activation-plans";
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

type OwnerSubscriptionState = {
  trialActive: boolean;
  planCode: string | null;
  daysRemaining: number | null;
  endsAt: string | null;
  statusLabel: string | null;
  loadError: string;
};

const MONTH_OFFER = HOME_PURCHASE_OFFERS.month_990;
const MONTHS6_OFFER = HOME_PURCHASE_OFFERS.months6_4490;
export const OWNER_SUBSCRIPTION_SECTION_ID = "owner-nfcmenu-subscription";
const OPEN_SUBSCRIPTION_EVENT = "nfcmenu:open-owner-subscription";

const emptyState: OwnerSubscriptionState = {
  trialActive: false,
  planCode: null,
  daysRemaining: null,
  endsAt: null,
  statusLabel: null,
  loadError: "",
};

/**
 * Top trial banner (unchanged look) + bottom «ПОДПИСКА НА NFCMENU» section.
 * «Продлить тариф» scrolls to the section; leads reuse homepage offers (no fake pay).
 */
export function OwnerBillingBar() {
  return <OwnerTrialBanner />;
}

export function OwnerSubscriptionSection() {
  return <OwnerSubscriptionSectionInner />;
}

function useOwnerSubscription() {
  const [state, setState] = useState<OwnerSubscriptionState>(emptyState);

  const refresh = useCallback(async () => {
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setState(emptyState);
        return;
      }
      const response = await fetch("/api/owner/subscription", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as OwnerSubscriptionPayload | null;
      if (!response.ok || !json || json.ok !== true) {
        setState((current) => ({
          ...current,
          loadError: "Не удалось обновить данные подписки",
        }));
        return;
      }
      const days =
        typeof json.subscription?.daysRemaining === "number" ? json.subscription.daysRemaining : null;
      const planCode =
        typeof json.subscription?.planCode === "string" ? json.subscription.planCode : null;
      const endsAt = typeof json.subscription?.endsAt === "string" ? json.subscription.endsAt : null;
      const statusLabel =
        typeof json.subscription?.statusLabel === "string" ? json.subscription.statusLabel : null;
      const trialActive =
        json.trialActive === true &&
        typeof planCode === "string" &&
        isTrialPlanCode(planCode) &&
        typeof days === "number" &&
        days > 0;
      setState({
        trialActive,
        planCode,
        daysRemaining: days,
        endsAt,
        statusLabel,
        loadError: "",
      });
    } catch {
      setState((current) => ({
        ...current,
        loadError: "Не удалось обновить данные подписки",
      }));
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

  return { ...state, refresh };
}

function OwnerTrialBanner() {
  const { trialActive, daysRemaining } = useOwnerSubscription();

  // Top chrome only for active trial_14. Paid / expired / unknown → render nothing.
  if (!trialActive || typeof daysRemaining !== "number") {
    return null;
  }

  return (
    <div className="mt-5 grid gap-3">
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
          <ExtendTariffButton
            onClick={scrollToOwnerSubscription}
            className="w-full shrink-0 sm:w-auto"
          />
        </div>
      </section>
    </div>
  );
}

function OwnerSubscriptionSectionInner() {
  const { planCode, daysRemaining, endsAt, statusLabel, loadError, refresh } = useOwnerSubscription();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      window.setTimeout(() => {
        document
          .getElementById(OWNER_SUBSCRIPTION_SECTION_ID)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
    };
    window.addEventListener(OPEN_SUBSCRIPTION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SUBSCRIPTION_EVENT, onOpen);
  }, []);

  const monthPrice = formatRub(MONTH_OFFER.amountRub);
  const months6Price = formatRub(MONTHS6_OFFER.amountRub);
  const months6Savings = MONTH_OFFER.amountRub * 6 - MONTHS6_OFFER.amountRub;

  return (
    <HomePurchaseLeadsProvider onLeadSent={() => void refresh()}>
      <section
        id={OWNER_SUBSCRIPTION_SECTION_ID}
        className="panel-card panel-card-flush mt-6 scroll-mt-[max(1.5rem,calc(env(safe-area-inset-top,0px)+0.75rem))] border-[#14d66a]/45 bg-[#14d66a]/[0.07]"
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="panel-collapse-trigger"
        >
          <span className="font-medium tracking-[0.04em] text-[#14d66a] uppercase">
            Подписка на NFCMENU
          </span>
          <ChevronDown
            className={`size-5 shrink-0 text-[#14d66a] transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
        {open ? (
          <div className="grid gap-5 border-t border-[#14d66a]/25 px-4 py-5">
            <div className="grid gap-3 rounded-2xl border border-line bg-background/80 px-4 py-4">
              <p className="text-xs font-semibold tracking-[0.08em] text-muted uppercase">Текущий тариф</p>
              <p className="text-[17px] font-semibold text-foreground">{planDisplayTitle(planCode)}</p>
              <p className="text-[15px] leading-6 text-muted">
                Статус:{" "}
                <span className="font-medium text-foreground">{statusLabel?.trim() || "Нет данных"}</span>
              </p>
              {typeof daysRemaining === "number" ? (
                <p className="text-[15px] leading-6 text-foreground">
                  Срок действия тарифа —{" "}
                  <span className="font-semibold tabular-nums text-[#14d66a]">{daysRemaining}</span>{" "}
                  {daysWord(daysRemaining)}
                </p>
              ) : (
                <p className="text-[15px] leading-6 text-muted">Срок действия тарифа — не указан</p>
              )}
              <p className="text-[15px] leading-6 text-muted">
                Дата окончания:{" "}
                <span className="font-medium text-foreground">{formatEndsAt(endsAt)}</span>
              </p>
              {loadError ? (
                <p className="text-sm text-accent" role="status">
                  {loadError}
                </p>
              ) : null}
            </div>

            <div>
              <p className="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
                Актуальные предложения
              </p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Оставьте заявку — подписку подключим после подтверждения оплаты. Онлайн-оплата здесь тариф не
                активирует.
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <article className="flex flex-col rounded-2xl border border-line bg-background p-4">
                  <h3 className="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
                    {MONTH_OFFER.title}
                  </h3>
                  <p className="mt-3 text-3xl font-extrabold tracking-tight text-foreground">{monthPrice}</p>
                  <p className="mt-1 text-sm text-muted">в месяц</p>
                  <ul className="mt-4 space-y-2 border-t border-line pt-4 text-[14px] leading-5 text-foreground">
                    {MONTH_PLAN_BENEFITS.map((benefit) => (
                      <li key={benefit} className="flex gap-2">
                        <span
                          className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#14d66a]"
                          aria-hidden="true"
                        />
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
                        <span
                          className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#14d66a]"
                          aria-hidden="true"
                        />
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

            <button
              type="button"
              onClick={() => void refresh()}
              className="justify-self-start text-sm font-medium text-[#14d66a] underline-offset-2 hover:underline"
            >
              Обновить статус подписки
            </button>
          </div>
        ) : null}
      </section>
    </HomePurchaseLeadsProvider>
  );
}

function scrollToOwnerSubscription() {
  window.dispatchEvent(new Event(OPEN_SUBSCRIPTION_EVENT));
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

function planDisplayTitle(planCode: string | null) {
  if (!planCode) return "Не назначен";
  if (isTrialPlanCode(planCode)) return "Пробный период";
  if (planCode === MONTH_OFFER.code) return MONTH_OFFER.title;
  if (planCode === MONTHS6_OFFER.code) return MONTHS6_OFFER.title;
  if (planCode === "months6_5490") return ACTIVATION_PLANS.months6_5490.title;
  if (planCode in ACTIVATION_PLANS) {
    return ACTIVATION_PLANS[planCode as keyof typeof ACTIVATION_PLANS].title;
  }
  return planCode;
}

function formatEndsAt(endsAt: string | null) {
  if (!endsAt) return "не указана";
  const date = new Date(endsAt);
  if (Number.isNaN(date.getTime())) return "не указана";
  return date.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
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
