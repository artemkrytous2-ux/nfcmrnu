"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  HOME_PURCHASE_TELEGRAM_BUTTON_LABEL,
  SITE_SETUP_OFFER_DETAILS,
  homePurchaseTelegramHref,
  isSiteSetupOfferCode,
  resolveHomePurchaseOffer,
  type HomePurchaseOfferCode,
} from "@/lib/home-purchase-offers";
import { formatPhone, phoneDigits } from "@/lib/order";

type LeadContextValue = {
  openLead: (offerCode: HomePurchaseOfferCode) => void;
};

const LeadContext = createContext<LeadContextValue | null>(null);

export function HomePurchaseLeadsProvider({
  children,
  onLeadSent,
}: {
  children: ReactNode;
  /** Fired after a lead is accepted by the server (does not activate a subscription). */
  onLeadSent?: () => void;
}) {
  const [offerCode, setOfferCode] = useState<HomePurchaseOfferCode | null>(null);
  const openLead = useCallback((code: HomePurchaseOfferCode) => {
    setOfferCode(code);
  }, []);
  const close = useCallback(() => setOfferCode(null), []);
  const value = useMemo(() => ({ openLead }), [openLead]);

  return (
    <LeadContext.Provider value={value}>
      {children}
      {offerCode ? (
        <HomePurchaseLeadModal offerCode={offerCode} onClose={close} onLeadSent={onLeadSent} />
      ) : null}
    </LeadContext.Provider>
  );
}

export function HomePurchaseButton({
  offerCode,
  className,
  children,
}: {
  offerCode: HomePurchaseOfferCode;
  className?: string;
  children: ReactNode;
}) {
  const ctx = useContext(LeadContext);
  if (!ctx) {
    throw new Error("HomePurchaseButton must be used inside HomePurchaseLeadsProvider");
  }
  return (
    <button type="button" className={className} onClick={() => ctx.openLead(offerCode)}>
      {children}
    </button>
  );
}

function HomePurchaseLeadModal({
  offerCode,
  onClose,
  onLeadSent,
}: {
  offerCode: HomePurchaseOfferCode;
  onClose: () => void;
  onLeadSent?: () => void;
}) {
  const offer = resolveHomePurchaseOffer(offerCode);
  const titleId = useId();
  const inputId = useId();
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pending]);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, []);

  const submit = async () => {
    if (pending) return;
    setError("");
    if (phoneDigits(phone).length < 11) {
      setError("Введите номер телефона полностью");
      return;
    }
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `lead-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }

    setPending(true);
    try {
      const response = await fetch("/api/connection-leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          offerCode,
          contactPhone: phone,
          idempotencyKey: idempotencyKeyRef.current,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!response.ok || !payload?.ok) {
        setError(payload?.message?.trim() || "Не удалось отправить заявку. Попробуйте ещё раз.");
        return;
      }
      setSent(true);
      onLeadSent?.();
    } catch {
      setError("Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.");
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-black/65 p-0 sm:items-center sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[min(100vh,720px)] w-full max-w-md flex-col overflow-y-auto rounded-t-3xl border border-line bg-card p-5 shadow-2xl sm:rounded-3xl sm:p-6"
      >
        {sent ? (
          <>
            <h2 id={titleId} className="text-xl font-extrabold tracking-tight text-foreground">
              Заявка отправлена!
            </h2>
            <p className="mt-3 text-[15px] leading-6 text-muted">
              Мы свяжемся с вами в ближайшее время.
            </p>
            <p className="mt-4 text-sm text-muted">
              {offer.title} · {offer.amountRub.toLocaleString("ru-RU")} ₽
            </p>
            <button type="button" onClick={onClose} className="home-cta home-btn mt-8 w-full">
              Закрыть
            </button>
          </>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <h2 id={titleId} className="text-xl font-extrabold tracking-tight text-foreground">
                Хотите подключить NFCMENU?
              </h2>
              <button
                type="button"
                onClick={onClose}
                disabled={pending}
                className="shrink-0 rounded-full border border-line px-3 py-1 text-sm text-muted disabled:opacity-60"
                aria-label="Закрыть"
              >
                ✕
              </button>
            </div>
            <p className="mt-3 text-[15px] leading-6 text-muted">
              Оставьте номер телефона — мы свяжемся с вами и поможем подключить систему.
            </p>
            <p className="mt-4 rounded-2xl border border-line bg-background px-4 py-3 text-sm text-foreground">
              <span className="font-semibold">{offer.title}</span>
              <span className="text-muted"> · {offer.amountRub.toLocaleString("ru-RU")} ₽</span>
              {isSiteSetupOfferCode(offerCode) ? (
                <ul className="mt-3 grid gap-1.5 text-[13px] leading-5 text-muted">
                  {SITE_SETUP_OFFER_DETAILS.map((line) => (
                    <li key={line} className="flex gap-2">
                      <span className="mt-[0.45em] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {offerCode === "nfc_sticker_690" ? (
                <span className="mt-2 block text-[13px] leading-5 text-muted">
                  Доставка бесплатная.
                </span>
              ) : null}
            </p>

            <label htmlFor={inputId} className="mt-5 block text-sm font-medium text-foreground">
              Номер телефона
              <input
                id={inputId}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                required
                value={phone}
                onChange={(event) => {
                  setPhone(formatPhone(event.target.value));
                  if (error) setError("");
                }}
                placeholder="+7 999 123-45-67"
                className="mt-2 h-12 w-full rounded-2xl border border-line bg-background px-4 text-[15px] text-foreground outline-none placeholder:text-muted/80 focus:border-accent/60"
              />
            </label>
            {error ? (
              <p className="mt-3 text-sm text-accent" role="alert">
                {error}
              </p>
            ) : null}

            <button
              type="button"
              disabled={pending}
              onClick={() => void submit()}
              className="home-cta home-btn mt-5 w-full disabled:opacity-60"
            >
              {pending ? "Отправляем…" : "Оставить заявку"}
            </button>

            <div className="mt-6 border-t border-line pt-5">
              <p className="text-sm text-muted">Или напишите напрямую в Telegram</p>
              <a
                href={homePurchaseTelegramHref(offer)}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 flex h-12 w-full items-center justify-center gap-2.5 rounded-full border border-line bg-background px-4 text-center text-[15px] font-semibold leading-5 text-foreground transition-colors hover:border-accent/40 hover:bg-accent/10"
              >
                <TelegramGlyph className="size-5 shrink-0 text-[#2AABEE]" aria-hidden="true" />
                <span>{HOME_PURCHASE_TELEGRAM_BUTTON_LABEL}</span>
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function TelegramGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}
