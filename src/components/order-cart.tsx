"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { formatPrice, type Dish, type Venue } from "@/lib/menu";
import {
  TurnstileWidget,
  resetTurnstile,
  type TurnstileWidgetStatus,
} from "@/components/turnstile-widget";
import {
  availableChannels,
  buildOrderMessage,
  cashierContactHref,
  cartCount,
  cartTotal,
  channelLabel,
  formatPhone,
  lineTotal,
  newGuestOrderIdempotencyKey,
  phoneDigits,
  resolveOwnerCashierContactChannel,
  venueContacts,
  type CartLine,
  type OrderChannel,
  type Pickup,
} from "@/lib/order";
import {
  enabledGuestPaymentMethods,
  guestPaymentMethodLabel,
  type GuestPaymentMethod,
  type GuestPaymentOptions,
  type PublicTransferDetails,
} from "@/lib/guest-payment-options";
import {
  clearGuestOrderSession,
  guestOrderStatusLabel,
  loadLatestGuestOrderSession,
  normalizeGuestOrderStatus,
  saveGuestOrderSession,
  type GuestOrderStatus,
} from "@/lib/guest-order-session";

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || "";
const STATUS_POLL_MS = 4000;

const pickupOptions: { id: Pickup; label: string }[] = [
  { id: "now", label: "Сейчас" },
  { id: "soon", label: "Через 30 мин" },
  { id: "time", label: "Ко времени" },
];

type PlacedOrderInfo = {
  orderId: string;
  idempotencyKey: string;
  orderCode: string;
  message: string;
  /** Метка orders.channel; для UI связи с кассиром смотри contactChannel. */
  channel: OrderChannel | "none" | "";
  orderPhone: string;
  status: GuestOrderStatus;
  paymentMethod: GuestPaymentMethod | "";
  paymentStatus: string | null;
  transfer: PublicTransferDetails | null;
  contactChannel: OrderChannel | null;
};

export function OrderCart({
  slug,
  dishes,
  venue,
  quantities,
  onQuantity,
  onClear,
  callHref = "",
}: {
  slug: string;
  dishes: Dish[];
  venue: Venue;
  quantities: Record<string, number>;
  onQuantity: (id: string, quantity: number) => void;
  onClear: () => void;
  callHref?: string;
}) {
  const [pickup, setPickup] = useState<Pickup>("now");
  const [pickupTime, setPickupTime] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [comment, setComment] = useState("");
  const [paymentMethodChoice, setPaymentMethodChoice] = useState<GuestPaymentMethod | "">("");
  const venuePaymentSeed = useMemo<GuestPaymentOptions>(
    () => ({
      onPickupEnabled: venue.paymentOnPickupEnabled !== false,
      manualTransferEnabled: venue.paymentManualTransferEnabled === true,
    }),
    [venue.paymentOnPickupEnabled, venue.paymentManualTransferEnabled],
  );
  const [paymentOptions, setPaymentOptions] = useState<GuestPaymentOptions>(venuePaymentSeed);
  const [paymentOptionsSeed, setPaymentOptionsSeed] = useState(venuePaymentSeed);
  const [publicTransfer, setPublicTransfer] = useState<PublicTransferDetails | null>(null);
  const [transferLoadState, setTransferLoadState] = useState<"idle" | "loading" | "ready" | "error">(
    "idle",
  );
  /** Bumps to re-fetch transfer details after an error (no stale cache). */
  const [transferFetchKey, setTransferFetchKey] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [placed, setPlaced] = useState<PlacedOrderInfo | null>(() =>
    placedFromSession(slug, venue),
  );
  const [barHidden, setBarHidden] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  /** Mount Turnstile only after the guest moves toward checkout — not on menu open. */
  const [turnstileArmed, setTurnstileArmed] = useState(false);
  const [turnstileStatus, setTurnstileStatus] = useState<TurnstileWidgetStatus | "idle">("idle");
  const [turnstileRetry, setTurnstileRetry] = useState(0);
  const [copyNotice, setCopyNotice] = useState("");
  const idempotencyKeyRef = useRef<string | null>(null);
  const statusInFlightRef = useRef(false);
  const placedRef = useRef<PlacedOrderInfo | null>(null);
  const turnstileTokenRef = useRef("");
  const turnstileArmedRef = useRef(false);
  const turnstileStatusRef = useRef<TurnstileWidgetStatus | "idle">("idle");
  const turnstileWaitersRef = useRef<Array<(token: string) => void>>([]);

  const publishTurnstileToken = useCallback((token: string) => {
    turnstileTokenRef.current = token;
    setTurnstileToken(token);
    if (!token) return;
    const waiters = turnstileWaitersRef.current;
    turnstileWaitersRef.current = [];
    for (const resolve of waiters) resolve(token);
  }, []);

  const setTurnstileWidgetStatus = useCallback((status: TurnstileWidgetStatus | "idle") => {
    turnstileStatusRef.current = status;
    setTurnstileStatus(status);
  }, []);

  const armTurnstile = useCallback(() => {
    if (!TURNSTILE_SITE_KEY || turnstileArmedRef.current) return;
    turnstileArmedRef.current = true;
    setTurnstileArmed(true);
    if (turnstileStatusRef.current === "idle") {
      turnstileStatusRef.current = "loading";
      setTurnstileStatus("loading");
    }
  }, []);

  const waitForTurnstileToken = useCallback((timeoutMs: number) => {
    if (turnstileTokenRef.current.trim()) {
      return Promise.resolve(turnstileTokenRef.current.trim());
    }
    return new Promise<string>((resolve) => {
      let settled = false;
      const finish = (token: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        turnstileWaitersRef.current = turnstileWaitersRef.current.filter((item) => item !== onToken);
        resolve(token);
      };
      const onToken = (token: string) => finish(token.trim());
      turnstileWaitersRef.current.push(onToken);
      const timer = window.setTimeout(() => finish(""), timeoutMs);
    });
  }, []);

  if (paymentOptionsSeed !== venuePaymentSeed) {
    setPaymentOptionsSeed(venuePaymentSeed);
    setPaymentOptions(venuePaymentSeed);
  }

  const venueMessengerChannels = availableChannels(venue.channels, venue.orderEnabled !== false);
  const ownerContactChannel = useMemo(
    () => resolveOwnerCashierContactChannel(venue.channels, venue.orderEnabled !== false),
    [venue.channels, venue.orderEnabled],
  );
  const paymentMethods = useMemo(
    () => enabledGuestPaymentMethods(paymentOptions),
    [paymentOptions],
  );
  const paymentMethod: GuestPaymentMethod | "" =
    paymentMethods.length === 1
      ? paymentMethods[0]
      : paymentMethodChoice && paymentMethods.includes(paymentMethodChoice)
        ? paymentMethodChoice
        : "";
  const lines = useMemo<CartLine[]>(() => {
    return dishes.flatMap((dish) => {
      const quantity = quantities[dish.id] ?? 0;
      if (!dish.visible || quantity <= 0) return [];
      return [{ id: dish.id, name: dish.name, price: dish.price, quantity }];
    });
  }, [quantities, dishes]);

  const count = cartCount(lines);
  const total = cartTotal(lines);

  useEffect(() => {
    placedRef.current = placed;
  }, [placed]);

  const placedTransfer =
    placed?.paymentMethod === "manual_transfer"
      ? placed.transfer ?? publicTransfer
      : null;

  const statusTerminal = placed?.status === "done" || placed?.status === "cancelled";

  useEffect(() => {
    if (!placed || statusTerminal) return;

    let cancelled = false;
    let timerId: number | null = null;

    const poll = async () => {
      const current = placedRef.current;
      if (!current || cancelled) return;
      if (current.status === "done" || current.status === "cancelled") return;
      if (statusInFlightRef.current) return;

      statusInFlightRef.current = true;
      try {
        const response = await fetch(
          `/api/m/${encodeURIComponent(slug)}/orders/${encodeURIComponent(current.orderId)}/status`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idempotencyKey: current.idempotencyKey }),
            cache: "no-store",
          },
        );
        const payload = (await response.json().catch(() => null)) as
          | {
              ok?: boolean;
              status?: string;
              paymentMethod?: string | null;
              paymentStatus?: string | null;
              transfer?: PublicTransferDetails | null;
            }
          | null;
        if (cancelled) return;
        if (!response.ok || !payload || payload.ok !== true || typeof payload.status !== "string") {
          return;
        }
        const next = normalizeGuestOrderStatus(payload.status);
        if (!next) return;
        const nextPaymentMethod =
          payload.paymentMethod === "on_pickup" || payload.paymentMethod === "manual_transfer"
            ? payload.paymentMethod
            : undefined;
        const nextPaymentStatus =
          typeof payload.paymentStatus === "string" ? payload.paymentStatus : undefined;
        const nextTransfer =
          payload.transfer && typeof payload.transfer === "object" ? payload.transfer : undefined;
        setPlaced((prev) =>
          prev
            ? {
                ...prev,
                status: next,
                ...(nextPaymentMethod !== undefined ? { paymentMethod: nextPaymentMethod } : {}),
                ...(nextPaymentStatus !== undefined ? { paymentStatus: nextPaymentStatus } : {}),
                ...(nextTransfer !== undefined ? { transfer: nextTransfer } : {}),
              }
            : prev,
        );
      } catch {
        // Keep last known status; next tick retries.
      } finally {
        statusInFlightRef.current = false;
      }
    };

    void poll();
    timerId = window.setInterval(() => {
      void poll();
    }, STATUS_POLL_MS);

    return () => {
      cancelled = true;
      statusInFlightRef.current = false;
      if (timerId != null) window.clearInterval(timerId);
    };
    // placed status is read via placedRef; restart only on order identity / terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- placed object changes every status tick
  }, [slug, placed?.orderId, placed?.idempotencyKey, statusTerminal]);

  /**
   * Flags come from SSR (`venue.payment*`). Fetch `/payment-options` only when transfer
   * details are actually needed — not on menu open.
   */
  const shouldFetchTransferDetails =
    placed?.paymentMethod === "manual_transfer" ||
    paymentMethodChoice === "manual_transfer" ||
    (paymentMethod === "manual_transfer" && turnstileArmed);

  useEffect(() => {
    if (!shouldFetchTransferDetails) return;

    let active = true;
    const load = async () => {
      setPublicTransfer(null);
      setTransferLoadState("loading");
      try {
        const response = await fetch(`/api/m/${encodeURIComponent(slug)}/payment-options`, {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        const payload = (await response.json().catch(() => null)) as {
          ok?: boolean;
          onPickupEnabled?: boolean;
          manualTransferEnabled?: boolean;
          transfer?: PublicTransferDetails | null;
        } | null;
        if (!active) return;
        if (!response.ok || !payload?.ok) {
          setTransferLoadState("error");
          return;
        }
        setPaymentOptions({
          onPickupEnabled: payload.onPickupEnabled !== false,
          manualTransferEnabled: payload.manualTransferEnabled === true,
        });
        const nextTransfer =
          payload.manualTransferEnabled === true &&
          payload.transfer &&
          typeof payload.transfer === "object"
            ? payload.transfer
            : null;
        setPublicTransfer(nextTransfer);
        setTransferLoadState("ready");
      } catch {
        if (!active) return;
        setTransferLoadState("error");
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [slug, shouldFetchTransferDetails, transferFetchKey]);

  const transferUiState = shouldFetchTransferDetails ? transferLoadState : "idle";

  const orderFingerprint = useMemo(
    () =>
      JSON.stringify({
        pickup,
        pickupTime,
        name: name.trim(),
        phone: phone.trim(),
        comment: comment.trim(),
        paymentMethod,
        quantities,
      }),
    [pickup, pickupTime, name, phone, comment, paymentMethod, quantities],
  );
  const orderFingerprintRef = useRef(orderFingerprint);

  // Смена состава/контактов → новый ключ. Тот же состав при сетевом повторе ключ сохраняет.
  useEffect(() => {
    if (orderFingerprintRef.current === orderFingerprint) return;
    orderFingerprintRef.current = orderFingerprint;
    idempotencyKeyRef.current = null;
  }, [orderFingerprint]);

  useEffect(() => {
    const target = document.getElementById("order");
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => setBarHidden(entry.isIntersecting),
      { threshold: 0.01 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  // Arm Turnstile when the guest actually reaches the checkout block with items in the cart.
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || turnstileArmed || count <= 0) return;
    const target = document.getElementById("order");
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) armTurnstile();
      },
      { threshold: 0.2 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [turnstileArmed, count, armTurnstile]);

  const showOrder = () => {
    armTurnstile();
    document.getElementById("order")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const submit = async () => {
    if (pending) return;
    if (lines.length === 0) {
      setError("Добавьте хотя бы одно блюдо");
      return;
    }
    if (!name.trim()) {
      setError("Напишите, как к вам обращаться");
      return;
    }
    if (phoneDigits(phone).length < 11) {
      setError("Введите телефон полностью");
      return;
    }
    if (pickup === "time" && !pickupTime) {
      setError("Укажите время, к которому собрать заказ");
      return;
    }
    if (paymentMethods.length > 0 && !paymentMethod) {
      setError("Выберите способ оплаты");
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = newGuestOrderIdempotencyKey();
    }

    setError("");
    setPending(true);

    try {
      let tokenForRequest = turnstileTokenRef.current.trim();
      if (TURNSTILE_SITE_KEY) {
        armTurnstile();
        if (!tokenForRequest) {
          setError("Защита загружается — отправка начнётся сразу после проверки…");
          tokenForRequest = await waitForTurnstileToken(25_000);
          if (!tokenForRequest) {
            setError(
              turnstileStatusRef.current === "error"
                ? "Не удалось загрузить защиту. Нажмите «Повторить проверку» и отправьте заказ снова."
                : "Подтвердите, что вы не робот",
            );
            return;
          }
          setError("");
        }
      }

      const response = await fetch(`/api/m/${encodeURIComponent(slug)}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: idempotencyKeyRef.current,
          pickup,
          pickupTime,
          customerName: name,
          customerPhone: phone,
          comment,
          paymentMethod: paymentMethods.length > 0 ? paymentMethod : null,
          items: lines.map((line) => ({ productId: line.id, quantity: line.quantity })),
          // Для replay сервер сам пропустит CAPTCHA; токен нужен только новому create.
          turnstileToken: tokenForRequest,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            message?: string;
            orderId?: string;
            orderCode?: string;
            total?: number;
            venueName?: string;
            orderPhone?: string;
            channel?: OrderChannel;
            items?: { name: string; unitPrice: number; quantity: number }[];
          }
        | null;

      if (response.status === 409) {
        idempotencyKeyRef.current = null;
        publishTurnstileToken("");
        resetTurnstile();
        setError(payload?.message?.trim() || "Измените заказ и отправьте снова.");
        return;
      }

      if (response.status === 429) {
        publishTurnstileToken("");
        resetTurnstile();
        setError(payload?.message?.trim() || "Слишком много запросов. Подождите минуту.");
        return;
      }

      if (response.status === 403) {
        publishTurnstileToken("");
        resetTurnstile();
        setError(payload?.message?.trim() || "Подтвердите, что вы не робот");
        return;
      }

      const usedIdempotencyKey = idempotencyKeyRef.current?.trim().toLowerCase() ?? "";
      if (
        !response.ok ||
        !payload?.ok ||
        !payload.orderCode ||
        typeof payload.orderId !== "string" ||
        !payload.orderId.trim() ||
        !usedIdempotencyKey ||
        typeof payload.total !== "number"
      ) {
        // Сетевой повтор с тем же ключом безопасен; CAPTCHA на replay не нужна.
        publishTurnstileToken("");
        resetTurnstile();
        setError(payload?.message?.trim() || "Не удалось сохранить заказ. Попробуйте ещё раз.");
        return;
      }

      const serverChannel: OrderChannel | "none" | "" =
        payload.channel === "max" || payload.channel === "telegram"
          ? payload.channel
          : payload.channel === "none"
            ? "none"
            : ownerContactChannel ?? "";
      const serverLines: CartLine[] = Array.isArray(payload.items)
        ? payload.items.map((item, index) => ({
            id: `server-${index}`,
            name: item.name,
            price: item.unitPrice,
            quantity: item.quantity,
          }))
        : lines;

      const text = buildOrderMessage({
        venueName: payload.venueName?.trim() || venue.name,
        lines: serverLines,
        total: payload.total,
        pickup,
        pickupTime,
        name,
        phone,
        comment,
        channel: serverChannel,
        destinationPhone: payload.orderPhone?.trim() || venue.orderPhone,
        orderCode: payload.orderCode,
        paymentMethodLabel:
          paymentMethod && paymentMethods.includes(paymentMethod)
            ? guestPaymentMethodLabel[paymentMethod]
            : undefined,
      });

      const orderId = payload.orderId.trim().toLowerCase();
      const placedPaymentMethod: GuestPaymentMethod | "" =
        paymentMethod && paymentMethods.includes(paymentMethod) ? paymentMethod : "";
      const contactChannel = ownerContactChannel;
      saveGuestOrderSession({
        slug,
        orderId,
        idempotencyKey: usedIdempotencyKey,
        orderCode: payload.orderCode,
        paymentMethod: placedPaymentMethod,
        contactChannel: contactChannel ?? "",
      });

      // Мессенджер не открываем автоматически — клиент остаётся на странице меню.
      // Связь с кассиром — отдельной кнопкой по каналу владельца.
      setPlaced({
        orderId,
        idempotencyKey: usedIdempotencyKey,
        orderCode: payload.orderCode,
        message: text,
        channel: serverChannel,
        orderPhone: payload.orderPhone?.trim() || venue.orderPhone,
        status: "new",
        paymentMethod: placedPaymentMethod,
        paymentStatus: placedPaymentMethod ? "pending" : null,
        transfer:
          placedPaymentMethod === "manual_transfer"
            ? publicTransfer
            : null,
        contactChannel,
      });
      setCopyNotice("");
      publishTurnstileToken("");
      onClear();
    } catch {
      setError("Нет связи с сервером. Проверьте интернет и нажмите ещё раз — заказ не продублируется.");
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <section
        id="order"
        className="mt-8 scroll-mt-4 rounded-[22px] bg-card p-4"
        onFocusCapture={armTurnstile}
      >
        <h2 className="text-[17px] font-medium">Ваш заказ</h2>

        {lines.length === 0 ? (
          <div className="menu-cart-line mt-4 rounded-2xl border border-dashed px-4 py-5 text-sm leading-6 text-muted">
            Пока ничего не выбрано — нажмите «+» у блюда в меню выше, и оно появится здесь.{" "}
            <button type="button" onClick={() => document.getElementById("menu")?.scrollIntoView({ behavior: "smooth" })} className="font-medium text-accent">
              К меню ↑
            </button>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {lines.map((line) => (
              <li key={line.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{line.name}</p>
                  <p className="mt-1 text-xs text-muted">
                    {formatPrice(line.price)} · {formatPrice(lineTotal(line))}
                  </p>
                </div>
                <Quantity
                  value={line.quantity}
                  onChange={(quantity) => onQuantity(line.id, quantity)}
                />
              </li>
            ))}
          </ul>
        )}

        <div className="menu-on-accent mt-4 flex items-center justify-between rounded-2xl bg-accent px-4 py-3.5">
          <span className="text-sm font-medium">Итого</span>
          <span className="text-sm font-semibold">{formatPrice(total)}</span>
        </div>

        <div className="mt-6">
          <p className="text-sm">Когда заберёте</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {pickupOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setPickup(option.id)}
                className={pill(pickup === option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
          {pickup === "time" ? (
            <input
              type="time"
              value={pickupTime}
              onChange={(event) => setPickupTime(event.target.value)}
              className={`${inputClass} mt-3`}
            />
          ) : null}
        </div>

        <label className="mt-5 grid gap-2 text-sm">
          Имя
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Как к вам обращаться"
            className={inputClass}
          />
        </label>
        <label className="mt-4 grid gap-2 text-sm">
          Телефон
          <input
            inputMode="tel"
            value={phone}
            onChange={(event) => setPhone(formatPhone(event.target.value))}
            placeholder="+7 900 000-00-00"
            className={inputClass}
          />
        </label>
        <label className="mt-4 grid gap-2 text-sm">
          Комментарий
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Необязательно"
            className="min-h-24 w-full resize-y rounded-2xl border border-transparent bg-background px-4 py-3 text-[15px] outline-none placeholder:text-muted/80 focus:border-accent/60"
          />
        </label>

        {paymentMethods.length > 0 ? (
          <div className="mt-5">
            <p className="text-sm">Способ оплаты</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {paymentMethods.map((method) => (
                <button
                  key={method}
                  type="button"
                  onClick={() => setPaymentMethodChoice(method)}
                  className={pill(paymentMethod === method)}
                >
                  {guestPaymentMethodLabel[method]}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {TURNSTILE_SITE_KEY ? (
          turnstileArmed ? (
            <div>
              <TurnstileWidget
                key={turnstileRetry}
                siteKey={TURNSTILE_SITE_KEY}
                onToken={publishTurnstileToken}
                onStatus={setTurnstileWidgetStatus}
              />
              {turnstileStatus === "loading" || (turnstileStatus === "ready" && !turnstileToken) ? (
                <p className="mt-2 text-sm leading-6 text-muted">Загружаем защиту от роботов…</p>
              ) : null}
              {turnstileStatus === "error" ? (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <p className="text-sm leading-6 text-muted">
                    Не удалось загрузить защиту. Проверьте интернет и попробуйте снова.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      publishTurnstileToken("");
                      setTurnstileWidgetStatus("loading");
                      setTurnstileRetry((current) => current + 1);
                    }}
                    className="h-10 rounded-full border border-line px-4 text-sm"
                  >
                    Повторить проверку
                  </button>
                </div>
              ) : null}
            </div>
          ) : null
        ) : (
          <p className="mt-4 text-sm leading-6 text-muted">
            Защита оформления заказа ещё не настроена. Заказ временно может быть недоступен.
          </p>
        )}

        {error ? <p className="menu-danger mt-4 text-sm">{error}</p> : null}
        <button
          type="button"
          onClick={() => void submit()}
          disabled={pending || Boolean(placed)}
          className="menu-on-accent mt-5 flex h-14 w-full items-center justify-center rounded-full bg-accent text-[17px] font-semibold disabled:opacity-60"
        >
          {pending ? "Сохраняем заказ…" : placed ? `Заказ № ${placed.orderCode} принят` : "Отправить заказ"}
        </button>
        {callHref ? (
          <a
            href={callHref}
            className="mt-3 flex h-14 w-full items-center justify-center rounded-full border border-line bg-card text-[17px] font-semibold text-foreground"
          >
            Позвонить
          </a>
        ) : null}

        {placed ? (
          <div className="mt-5 rounded-2xl border border-line bg-background p-4">
            <p className="text-sm text-accent">Заказ № {placed.orderCode}</p>
            <GuestOrderStatusVisual status={placed.status} />
            <GuestPaymentStatusBlock
              paymentMethod={placed.paymentMethod}
              paymentStatus={placed.paymentStatus}
              transfer={placedTransfer}
              transferLoadState={
                placed.paymentMethod === "manual_transfer" ? transferUiState : "idle"
              }
              onRetryTransfer={() => setTransferFetchKey((current) => current + 1)}
              onCopyAccount={(account) => {
                void navigator.clipboard.writeText(account).then(
                  () => setCopyNotice("Номер скопирован"),
                  () => setCopyNotice("Не удалось скопировать"),
                );
              }}
              copyNotice={copyNotice}
            />
            <CashierContactBlock
              contactChannel={placed.contactChannel ?? ownerContactChannel}
              orderPhone={placed.orderPhone || venue.orderPhone}
              orderCode={placed.orderCode}
              onOpen={(href) => {
                const opened = window.open(href, "_blank", "noopener,noreferrer");
                if (!opened) {
                  try {
                    window.location.assign(href);
                  } catch {
                    // ignore
                  }
                }
              }}
            />
            <p className="mt-4 text-sm leading-6 text-muted">
              {placed.message
                ? "Заказ уже в системе заведения. При желании скопируйте текст ниже."
                : "Заказ уже в системе заведения."}
            </p>
            {placed.message ? (
              <pre className="mt-4 whitespace-pre-wrap font-sans text-sm leading-6">{placed.message}</pre>
            ) : null}
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {placed.message ? (
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(placed.message)}
                  className="h-11 rounded-full border border-line px-4 text-sm"
                >
                  Скопировать текст заказа
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  clearGuestOrderSession(slug, placed.orderId);
                  idempotencyKeyRef.current = null;
                  setPlaced(null);
                  setComment("");
                  setError("");
                  setCopyNotice("");
                  publishTurnstileToken("");
                  resetTurnstile();
                }}
                className="h-11 rounded-full border border-line px-4 text-sm"
              >
                Новый заказ
              </button>
            </div>
          </div>
        ) : null}

        <p className="mt-5 text-xs leading-5 text-muted">
          Адрес: {venueContacts(venue)}
          {venueMessengerChannels.includes("telegram") ? " · Telegram" : ""}
          {venueMessengerChannels.includes("max") ? " · MAX" : ""}
        </p>
      </section>

      {count > 0 && !barHidden ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-background/95 px-4 py-3 backdrop-blur-md pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={showOrder}
            className="menu-on-accent mx-auto flex h-14 w-full max-w-[440px] items-center justify-between rounded-2xl bg-accent px-5"
          >
            <span className="text-sm font-medium">
              {count} {countLabel(count)} · Оформить заказ
            </span>
            <span className="text-sm font-semibold">{formatPrice(total)}</span>
          </button>
        </div>
      ) : null}
    </>
  );
}

export function AddDishButton({
  quantity,
  onAdd,
  onChange,
  appearance = "stepper",
}: {
  quantity: number;
  onAdd: () => void;
  onChange: (quantity: number) => void;
  appearance?: "plus" | "stepper";
}) {
  if (appearance === "plus" || quantity <= 0) {
    return (
      <button
        type="button"
        onClick={onAdd}
        aria-label={quantity > 0 ? `В заказе ${quantity}. Добавить ещё` : "Добавить в заказ"}
        className="menu-on-accent grid size-9 shrink-0 place-items-center rounded-full bg-accent text-[15px] font-bold"
      >
        {appearance === "plus" && quantity > 0 ? quantity : <Plus className="size-4" />}
      </button>
    );
  }

  return <Quantity value={quantity} onChange={onChange} />;
}

function placedFromSession(
  slug: string,
  venue: Venue,
): PlacedOrderInfo | null {
  const stored = loadLatestGuestOrderSession(slug);
  if (!stored) return null;
  const paymentMethod =
    stored.paymentMethod === "on_pickup" || stored.paymentMethod === "manual_transfer"
      ? stored.paymentMethod
      : "";
  const contactChannel =
    stored.contactChannel === "telegram" || stored.contactChannel === "max"
      ? stored.contactChannel
      : resolveOwnerCashierContactChannel(venue.channels, venue.orderEnabled !== false);
  return {
    orderId: stored.orderId,
    idempotencyKey: stored.idempotencyKey,
    orderCode: stored.orderCode,
    message: "",
    channel: contactChannel === "max" ? "max" : "telegram",
    orderPhone: venue.orderPhone,
    status: "new",
    paymentMethod,
    paymentStatus: paymentMethod ? "pending" : null,
    transfer: null,
    contactChannel,
  };
}

function GuestPaymentStatusBlock({
  paymentMethod,
  paymentStatus,
  transfer,
  transferLoadState = "idle",
  onRetryTransfer,
  onCopyAccount,
  copyNotice,
}: {
  paymentMethod: GuestPaymentMethod | "";
  paymentStatus: string | null;
  transfer: PublicTransferDetails | null;
  transferLoadState?: "idle" | "loading" | "ready" | "error";
  onRetryTransfer?: () => void;
  onCopyAccount: (account: string) => void;
  copyNotice: string;
}) {
  if (!paymentMethod) return null;

  const paid = (paymentStatus ?? "").trim().toLowerCase() === "paid";
  const methodLabel = guestPaymentMethodLabel[paymentMethod];
  const hasTransferBody = Boolean(
    transfer && (transfer.account || transfer.bank || transfer.recipientName || transfer.instructions),
  );

  return (
    <div className="mt-4 rounded-2xl border border-line bg-card/70 p-3 sm:p-4">
      <p className="text-sm font-medium">Оплата</p>
      <p className="mt-1 text-sm text-muted">{methodLabel}</p>
      {paymentMethod === "manual_transfer" ? (
        <>
          <p
            className={`mt-3 inline-flex rounded-full border px-3 py-1.5 text-sm font-semibold ${
              paid
                ? "border-[#16a34a]/50 bg-[#16a34a]/15 text-[#86efac]"
                : "border-[#ef4444]/45 bg-[#ef4444]/12 text-[#fca5a5]"
            }`}
            role="status"
          >
            {paid ? "Оплачено" : "Не оплачено"}
          </p>
          {!paid ? (
            <p className="mt-3 text-sm leading-6 text-muted">
              Переведите сумму по реквизитам ниже и дождитесь подтверждения кассира. Копирование номера
              не означает оплату — её подтверждает только заведение.
            </p>
          ) : (
            <p className="mt-3 text-sm leading-6 text-muted">Кассир подтвердил перевод.</p>
          )}
          {hasTransferBody ? (
            <div className="mt-3 grid gap-2 rounded-2xl border border-line bg-background/60 p-3">
              {transfer?.account ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-xs text-muted">Номер для перевода</p>
                    <p className="mt-0.5 break-all text-sm font-medium">{transfer.account}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCopyAccount(transfer.account)}
                    className="h-10 shrink-0 rounded-full border border-line px-4 text-sm"
                  >
                    Скопировать номер
                  </button>
                </div>
              ) : null}
              {transfer?.bank ? (
                <p className="text-sm">
                  <span className="text-muted">Банк: </span>
                  {transfer.bank}
                </p>
              ) : null}
              {transfer?.recipientName ? (
                <p className="text-sm">
                  <span className="text-muted">Получатель: </span>
                  {transfer.recipientName}
                </p>
              ) : null}
              {transfer?.instructions ? (
                <p className="text-sm leading-6 text-muted whitespace-pre-wrap">{transfer.instructions}</p>
              ) : null}
              {copyNotice ? (
                <p className="text-xs text-accent" role="status">
                  {copyNotice}
                </p>
              ) : null}
            </div>
          ) : !paid && transferLoadState === "loading" ? (
            <p className="mt-3 text-sm leading-6 text-muted">Загружаем реквизиты перевода…</p>
          ) : !paid && transferLoadState === "error" ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <p className="text-sm leading-6 text-muted">
                Не удалось загрузить реквизиты. Проверьте интернет и попробуйте снова.
              </p>
              {onRetryTransfer ? (
                <button
                  type="button"
                  onClick={onRetryTransfer}
                  className="h-10 rounded-full border border-line px-4 text-sm"
                >
                  Повторить
                </button>
              ) : null}
            </div>
          ) : !paid ? (
            <p className="mt-3 text-sm leading-6 text-muted">
              Реквизиты перевода скоро появятся или уточните их у кассира.
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-3 text-sm leading-6 text-muted">
          Оплата при получении. Статус оплаты не меняется автоматически — заказ готовится независимо.
        </p>
      )}
    </div>
  );
}

function CashierContactBlock({
  contactChannel,
  orderPhone,
  orderCode,
  onOpen,
}: {
  contactChannel: OrderChannel | null;
  orderPhone: string;
  orderCode: string;
  onOpen: (href: string) => void;
}) {
  if (!contactChannel) {
    return (
      <p className="mt-4 text-sm leading-6 text-muted">
        Заведение пока не указало канал связи с кассиром в Telegram или MAX.
      </p>
    );
  }

  const message = `Здравствуйте! Заказ № ${orderCode}`;
  const href = cashierContactHref(contactChannel, orderPhone, message);
  if (!href) {
    return (
      <p className="mt-4 text-sm leading-6 text-muted">
        {contactChannel === "telegram"
          ? "Не удалось открыть Telegram: у заведения не указан корректный номер для связи."
          : "Не удалось открыть MAX: контакт кассира недоступен."}
      </p>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpen(href)}
      className="menu-on-accent mt-4 flex h-12 w-full items-center justify-center rounded-full bg-accent text-[15px] font-semibold"
    >
      Связаться с кассиром в {channelLabel[contactChannel]}
    </button>
  );
}

const STATUS_STEPS = [
  { id: "new" as const, label: "Заказ отправлен" },
  { id: "accepted" as const, label: "Готовится" },
  { id: "done" as const, label: "Готов" },
];

function guestOrderStatusStepIndex(status: GuestOrderStatus) {
  if (status === "accepted") return 1;
  if (status === "done") return 2;
  if (status === "new") return 0;
  return -1;
}

function guestOrderStatusBadgeClass(status: GuestOrderStatus) {
  if (status === "accepted") {
    return "border-[#f0a35e]/45 bg-[#f0a35e]/15 text-[#ffc48a]";
  }
  if (status === "done") {
    return "border-[#16a34a] bg-[#16a34a] text-white";
  }
  if (status === "cancelled") {
    return "border-[#e2b2a2]/45 bg-[#e2b2a2]/12 text-[#f0c4b6]";
  }
  return "border-[#7eb6ff]/40 bg-[#7eb6ff]/12 text-[#b7d6ff]";
}

function guestOrderStatusStepCircleClass(status: GuestOrderStatus, state: "done" | "active" | "todo") {
  if (state === "done") {
    return "border-[#22c55e] bg-[#22c55e] text-white";
  }
  if (state === "todo") {
    return "border-line bg-background text-muted";
  }
  // Активный текущий шаг: зелёная обводка, читаемый номер (не заливка).
  if (status === "accepted") {
    return "border-2 border-[#22c55e] bg-background text-foreground";
  }
  if (status === "done") {
    return "border-[#16a34a] bg-[#16a34a] text-white shadow-[0_0_0_3px_rgba(34,197,94,0.35)]";
  }
  return "border-[#7eb6ff]/50 bg-[#7eb6ff]/18 text-[#b7d6ff]";
}

function GuestOrderStatusVisual({ status }: { status: GuestOrderStatus }) {
  const activeIndex = guestOrderStatusStepIndex(status);
  const label = guestOrderStatusLabel(status);
  const allComplete = status === "done";

  return (
    <div className="mt-3 min-w-0 overflow-hidden rounded-2xl border border-line bg-card/70 p-3 sm:p-4">
      <span
        className={`inline-flex max-w-full rounded-full border px-3.5 py-2 text-[15px] leading-none font-semibold tracking-[-0.01em] sm:text-base ${guestOrderStatusBadgeClass(status)}`}
        role="status"
      >
        <span className="truncate">{label}</span>
      </span>

      {status === "cancelled" ? (
        <div
          className="mt-3 rounded-2xl border border-[#e2b2a2]/35 bg-[#e2b2a2]/10 px-3 py-3 text-sm leading-6 text-[#f0c4b6]"
          role="status"
        >
          Заказ отменён заведением. Если это ошибка — свяжитесь с заведением по телефону из меню.
        </div>
      ) : (
        <ol className="mt-4 grid min-w-0 grid-cols-3 gap-1.5 sm:gap-3" aria-label="Этапы заказа">
          {STATUS_STEPS.map((step, index) => {
            const completed = allComplete || activeIndex > index;
            const active = !allComplete && activeIndex === index;
            const state = allComplete
              ? index === STATUS_STEPS.length - 1
                ? "active"
                : "done"
              : completed
                ? "done"
                : active
                  ? "active"
                  : "todo";
            const labelClass = completed || active || allComplete ? "text-foreground" : "text-muted";
            // Линия до текущего шага зелёная; до активного «Готовится» — только до кружка №2.
            const connectorClass = allComplete || index < activeIndex ? "bg-[#22c55e]" : "bg-line";

            return (
              <li key={step.id} className="relative min-w-0 text-center">
                {index < STATUS_STEPS.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className={
                      // От правого края кружка до левого края следующего (с учётом grid gap).
                      // size-8 → r=1rem; size-9 → r=1.125rem; gap-1.5 / sm:gap-3.
                      `pointer-events-none absolute top-4 z-0 h-0.5 left-[calc(50%+1rem)] w-[calc(100%-2rem+0.375rem)] sm:top-[1.125rem] sm:left-[calc(50%+1.125rem)] sm:w-[calc(100%-2.25rem+0.75rem)] ${connectorClass}`
                    }
                  />
                ) : null}
                <span
                  className={`relative z-[1] mx-auto flex size-8 items-center justify-center rounded-full border text-xs font-semibold sm:size-9 ${guestOrderStatusStepCircleClass(status, state)}`}
                  aria-current={active || (allComplete && index === STATUS_STEPS.length - 1) ? "step" : undefined}
                >
                  {completed ? (
                    <Check className="size-3.5 text-white" strokeWidth={2.75} aria-hidden="true" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span
                  className={`mt-2 block break-words text-[11px] leading-4 font-medium hyphens-auto sm:text-xs sm:leading-5 ${labelClass}`}
                >
                  {step.label}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      <p className="mt-3 text-xs leading-5 text-muted">Статус обновляется автоматически</p>
    </div>
  );
}

function Quantity({ value, onChange }: { value: number; onChange: (quantity: number) => void }) {
  return (
    <div className="flex h-10 items-center rounded-full border border-line bg-background">
      <button type="button" aria-label="Уменьшить" onClick={() => onChange(value - 1)} className="grid size-10 place-items-center">
        <Minus className="size-3.5" />
      </button>
      <span className="w-6 text-center text-sm">{value}</span>
      <button type="button" aria-label="Увеличить" onClick={() => onChange(value + 1)} className="grid size-10 place-items-center">
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}

function pill(active: boolean) {
  return `h-11 rounded-full px-4 text-sm ${
    active ? "menu-on-accent bg-accent font-semibold" : "bg-background text-foreground"
  }`;
}

const inputClass =
  "h-[52px] w-full rounded-2xl border border-transparent bg-background px-4 text-[15px] outline-none placeholder:text-muted/80 focus:border-accent/60";

function countLabel(count: number) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "товар";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "товара";
  return "товаров";
}
