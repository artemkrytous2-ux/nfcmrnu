"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { DishPhoto } from "@/components/dish-photo";
import { formatPrice, type Dish, type Venue } from "@/lib/menu";
import { menuPhotoUrl } from "@/lib/photos";
import {
  availableChannels,
  buildOrderMessage,
  cashierContactButtonLabel,
  cashierContactHref,
  cartCount,
  cartTotal,
  formatPhone,
  lineTotal,
  newGuestOrderIdempotencyKey,
  phoneDigits,
  resolveOwnerCashierContactChannels,
  venueContacts,
  venuePhoneHref,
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
  loadGuestOrderContacts,
  saveGuestOrderContacts,
} from "@/lib/guest-order-contacts";
import {
  clearGuestOrderSession,
  guestOrderStatusLabel,
  isGuestOrderActiveForWarning,
  listGuestOrderSessions,
  loadGuestOrderSession,
  normalizeGuestOrderStatus,
  saveGuestOrderSession,
  updateGuestOrderSessionStatus,
  type GuestOrderStatus,
} from "@/lib/guest-order-session";
import {
  dismissGuestPushPromptForOrder,
  fetchVapidPublicKey,
  getNotificationPermission,
  guestPushSupported,
  isGuestPushPromptDismissedForOrder,
  isLikelyIosDevice,
  isStandaloneDisplayMode,
  subscribeGuestOrderPush,
} from "@/lib/guest-order-push-client";
import {
  isGuestVenueMarketingOptedIn,
  subscribeGuestVenueMarketingPush,
} from "@/lib/guest-venue-push-client";
import {
  readTelegramMiniAppFirstName,
  readTelegramMiniAppInitData,
} from "@/components/telegram-mini-app-boot";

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
  /** Метка orders.channel; для UI связи с кассиром смотри contactChannels. */
  channel: OrderChannel | "none" | "";
  orderPhone: string;
  status: GuestOrderStatus;
  paymentMethod: GuestPaymentMethod | "";
  paymentStatus: string | null;
  transfer: PublicTransferDetails | null;
  /** @deprecated один канал; используйте contactChannels. */
  contactChannel: OrderChannel | null;
  contactChannels: OrderChannel[];
  /** ISO from server; hint after reload until status poll. */
  createdAt: string | null;
};

export function OrderCart({
  slug,
  dishes,
  venue,
  quantities,
  onQuantity,
  onClear,
  callHref = "",
  surface = "site",
}: {
  slug: string;
  dishes: Dish[];
  venue: Venue;
  quantities: Record<string, number>;
  onQuantity: (id: string, quantity: number) => void;
  onClear: () => void;
  callHref?: string;
  surface?: "site" | "telegram";
}) {
  const telegramCheckout = surface === "telegram";
  const [pickup, setPickup] = useState<Pickup>("now");
  const [pickupTime, setPickupTime] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  /** Tracks which slug already received device-local contact prefill (client only). */
  const [contactsPrefillSlug, setContactsPrefillSlug] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  /** Honeypot — must stay empty for real guests. */
  const [website, setWebsite] = useState("");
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
  /** Guest review step — no order API until explicit confirm. */
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** Second-order warning when another local order is still active (not issued/cancelled). */
  const [activeOrderWarningOpen, setActiveOrderWarningOpen] = useState(false);
  const [activeOrderCheckPending, setActiveOrderCheckPending] = useState(false);
  const [placedOrders, setPlacedOrders] = useState<PlacedOrderInfo[]>(() =>
    placedOrdersFromSession(slug, venue),
  );
  /** Independent collapse state per tracker (orderId → expanded). */
  const [trackerExpanded, setTrackerExpanded] = useState<Record<string, boolean>>(() => {
    const initial = placedOrdersFromSession(slug, venue);
    const deepLink = readOrderIdFromLocation();
    const map: Record<string, boolean> = {};
    for (let index = 0; index < initial.length; index += 1) {
      const orderId = initial[index].orderId;
      map[orderId] = deepLink ? orderId === deepLink : index === 0;
    }
    return map;
  });
  const [barHidden, setBarHidden] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  /** Ready-push opt-in — never request permission until guest taps «Подключить». */
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [pushPending, setPushPending] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  /** Marketing/discount consent — never inferred from browser permission or order-ready bind. */
  const [marketingSubscribed, setMarketingSubscribed] = useState(false);
  const [marketingConsentSlug, setMarketingConsentSlug] = useState<string | null>(null);
  const [pushError, setPushError] = useState("");
  /** Soft notice if marketing audience register failed after order-ready OK. */
  const [marketingPushNotice, setMarketingPushNotice] = useState("");
  /** Order id the marketing notice belongs to (reset on order change). */
  const [marketingNoticeOrderId, setMarketingNoticeOrderId] = useState<string | null>(null);
  /** Order id for which guest closed the push sheet (X / «Не сейчас»). */
  const [pushDismissedOrderId, setPushDismissedOrderId] = useState<string | null>(null);
  /** Order id for which silent bind finished (success or fail) — gates late-subscribe banner. */
  const [pushSilentAttemptedOrderId, setPushSilentAttemptedOrderId] = useState<string | null>(
    null,
  );
  /** True once guest engages checkout (form ticket / focus) — defers transfer fetch. */
  const [checkoutActive, setCheckoutActive] = useState(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const statusInFlightRef = useRef<Set<string>>(new Set());
  const placedOrdersRef = useRef<PlacedOrderInfo[]>([]);
  const formOpenedAtRef = useRef<number | null>(null);
  const formOpenedSigRef = useRef("");
  const formTicketInFlightRef = useRef(false);
  const pushPrefetchOrderIdRef = useRef<string | null>(null);
  const pushSilentBindOrderIdRef = useRef<string | null>(null);
  /** Prevents duplicate marketing upsert for the same push-target order. */
  const marketingRegisterOrderIdRef = useRef<string | null>(null);
  /** Last order id whose marketing upsert failed — blocks retry loops. */
  const marketingFailedOrderIdRef = useRef<string | null>(null);

  if (typeof window !== "undefined" && marketingConsentSlug !== slug) {
    setMarketingConsentSlug(slug);
    setMarketingSubscribed(isGuestVenueMarketingOptedIn(slug));
  }

  if (paymentOptionsSeed !== venuePaymentSeed) {
    setPaymentOptionsSeed(venuePaymentSeed);
    setPaymentOptions(venuePaymentSeed);
  }

  // Prefill name/phone from this device + slug (after a prior successful order).
  // Render-time adjust (same pattern as paymentOptionsSeed); skip SSR / avoid clobbering typed input.
  if (typeof window !== "undefined" && contactsPrefillSlug !== slug) {
    setContactsPrefillSlug(slug);
    const stored = loadGuestOrderContacts(slug);
    if (stored) {
      if (!name.trim()) setName(stored.name);
      if (phoneDigits(phone).length < 11) setPhone(stored.phone);
    }
    if (telegramCheckout && !name.trim() && !(stored?.name ?? "").trim()) {
      const telegramName = readTelegramMiniAppFirstName();
      if (telegramName.length >= 2) setName(telegramName);
    }
  }

  const venueMessengerChannels = availableChannels(venue.channels, venue.orderEnabled !== false);
  const ownerContactChannels = useMemo(
    () => resolveOwnerCashierContactChannels(venue.channels, venue.orderEnabled !== false),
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
      return [
        {
          id: dish.id,
          name: dish.name,
          price: dish.price,
          quantity,
          description: dish.description,
          image: dish.image,
        },
      ];
    });
  }, [quantities, dishes]);

  const count = cartCount(lines);
  const total = cartTotal(lines);

  useEffect(() => {
    placedOrdersRef.current = placedOrders;
  }, [placedOrders]);

  /** Newest active order drives existing push UX (no push architecture change). */
  const pushTarget = useMemo(() => {
    return (
      placedOrders.find(
        (order) =>
          order.status !== "done" &&
          order.status !== "issued" &&
          order.status !== "cancelled",
      ) ?? null
    );
  }, [placedOrders]);
  const placedOrderId = pushTarget?.orderId;
  const placedStatus = pushTarget?.status;

  /** Drop one local tracker; keep cart / other trackers / DB rows / contacts. */
  const dismissPlacedOrderTracker = useCallback(
    (orderId: string) => {
      clearGuestOrderSession(slug, orderId);
      setPlacedOrders((current) => current.filter((row) => row.orderId !== orderId));
      setTrackerExpanded((current) => {
        if (!(orderId in current)) return current;
        const next = { ...current };
        delete next[orderId];
        return next;
      });
      if (pushPrefetchOrderIdRef.current === orderId) {
        pushPrefetchOrderIdRef.current = null;
      }
      if (pushSilentBindOrderIdRef.current === orderId) {
        pushSilentBindOrderIdRef.current = null;
      }
      if (marketingRegisterOrderIdRef.current === orderId) {
        marketingRegisterOrderIdRef.current = null;
      }
      if (marketingFailedOrderIdRef.current === orderId) {
        marketingFailedOrderIdRef.current = null;
      }
      if (pushDismissedOrderId === orderId) setPushDismissedOrderId(null);
      if (pushSilentAttemptedOrderId === orderId) setPushSilentAttemptedOrderId(null);
      setCopyNotice("");
    },
    [slug, pushDismissedOrderId, pushSilentAttemptedOrderId],
  );

  const scrollToOrderTracker = useCallback((orderId: string) => {
    const run = () => {
      document
        .getElementById(`guest-order-tracker-${orderId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    // Wait for DOM paint after state commit.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(run);
    });
  }, []);

  // New push-target order → reset marketing notice (same render-time pattern as contacts).
  const marketingOrderKey = placedOrderId ?? null;
  if (marketingOrderKey !== marketingNoticeOrderId) {
    setMarketingNoticeOrderId(marketingOrderKey);
    setMarketingPushNotice("");
    if (marketingRegisterOrderIdRef.current !== marketingOrderKey) {
      marketingRegisterOrderIdRef.current = null;
    }
    if (marketingFailedOrderIdRef.current !== marketingOrderKey) {
      marketingFailedOrderIdRef.current = null;
    }
  }

  // Prefetch VAPID only after an order is placed — never on first page open.
  useEffect(() => {
    if (
      !placedOrderId ||
      placedStatus === "done" ||
      placedStatus === "issued" ||
      placedStatus === "cancelled"
    ) {
      pushPrefetchOrderIdRef.current = null;
      return;
    }
    if (telegramCheckout || !guestPushSupported()) return;

    let cancelled = false;
    pushPrefetchOrderIdRef.current = placedOrderId;

    void fetchVapidPublicKey().then((key) => {
      if (cancelled || pushPrefetchOrderIdRef.current !== placedOrderId) return;
      setVapidPublicKey(key);
    });

    return () => {
      cancelled = true;
    };
  }, [placedOrderId, placedStatus, telegramCheckout]);

  const registerMarketingAudience = useCallback(
    async (orderId: string) => {
      if (marketingRegisterOrderIdRef.current === orderId) return;
      if (marketingFailedOrderIdRef.current === orderId) return;
      marketingRegisterOrderIdRef.current = orderId;
      const marketing = await subscribeGuestVenueMarketingPush({ slug });
      if (marketing.ok) {
        marketingFailedOrderIdRef.current = null;
        setMarketingSubscribed(true);
        setMarketingPushNotice("");
        return;
      }
      if (marketingRegisterOrderIdRef.current === orderId) {
        marketingRegisterOrderIdRef.current = null;
      }
      marketingFailedOrderIdRef.current = orderId;
      setMarketingPushNotice(
        marketing.message?.trim()
          ? `Готовность заказа подключена. Акции: ${marketing.message.trim()}`
          : "Готовность заказа подключена. Подключить акции не удалось — попробуйте позже.",
      );
    },
    [slug],
  );

  // Permission already granted: bind order-ready quietly. Never treat this as discount consent.
  // Do not depend on `pushTarget` object identity — status polling recreates it and
  // used to cancel the in-flight bind after order-ready was already saved.
  useEffect(() => {
    if (telegramCheckout || !placedOrderId || !vapidPublicKey) return;
    if (placedStatus === "done" || placedStatus === "issued" || placedStatus === "cancelled") return;
    if (!guestPushSupported()) return;
    if (pushSubscribed) return;

    const permission = getNotificationPermission();
    // Only silent-bind when browser already granted — never call requestPermission here.
    if (permission !== "granted") return;
    if (pushSilentBindOrderIdRef.current === placedOrderId) return;

    const target = placedOrdersRef.current.find((order) => order.orderId === placedOrderId);
    if (!target) return;

    // Lock only for this in-flight attempt; clear on failure so late subscribe can retry.
    pushSilentBindOrderIdRef.current = placedOrderId;

    void subscribeGuestOrderPush({
      slug,
      orderId: target.orderId,
      idempotencyKey: target.idempotencyKey,
      vapidPublicKey,
      silentIfGranted: true,
    }).then((result) => {
      setPushSilentAttemptedOrderId(placedOrderId);
      if (!result.ok) {
        // Allow another silent attempt / compact banner CTA after a failed bind.
        if (pushSilentBindOrderIdRef.current === placedOrderId) {
          pushSilentBindOrderIdRef.current = null;
        }
        return;
      }

      setPushSubscribed(true);
      setPushError("");
      // Refresh keys only if this device already confirmed discount consent earlier.
      if (isGuestVenueMarketingOptedIn(slug)) {
        void registerMarketingAudience(placedOrderId);
      }
    });
  }, [placedOrderId, placedStatus, vapidPublicKey, pushSubscribed, slug, registerMarketingAudience, telegramCheckout]);

  const pushPermission = getNotificationPermission();
  const pushPermissionDenied = pushPermission === "denied";
  const pushUnsupported = !guestPushSupported();
  const pushDismissedForActiveOrder = Boolean(
    placedOrderId &&
      (pushDismissedOrderId === placedOrderId ||
        isGuestPushPromptDismissedForOrder(placedOrderId)),
  );
  const pushSilentAttempted = Boolean(
    placedOrderId && pushSilentAttemptedOrderId === placedOrderId,
  );
  // First-time prompt, late retry after granted bind failed, or order-ready on without discount consent.
  const showPushSheet = Boolean(
    !telegramCheckout &&
      pushTarget &&
      pushTarget.status !== "done" &&
      pushTarget.status !== "issued" &&
      pushTarget.status !== "cancelled" &&
      guestPushSupported() &&
      vapidPublicKey &&
      !pushDismissedForActiveOrder &&
      ((!pushSubscribed &&
        (pushPermission === "default" ||
          (pushPermission === "granted" && pushSilentAttempted))) ||
        (pushSubscribed && !marketingSubscribed && pushPermission === "granted")),
  );
  const showPushSubscribed = Boolean(
    !telegramCheckout &&
      pushTarget &&
      pushTarget.status !== "done" &&
      pushTarget.status !== "issued" &&
      pushTarget.status !== "cancelled" &&
      pushSubscribed &&
      marketingSubscribed,
  );
  const showPushDeniedHelp = Boolean(
    !telegramCheckout &&
      pushTarget &&
      pushTarget.status !== "done" &&
      pushTarget.status !== "issued" &&
      pushTarget.status !== "cancelled" &&
      guestPushSupported() &&
      pushPermissionDenied &&
      !pushSubscribed,
  );
  const showPushIosInstallHint = Boolean(
    !telegramCheckout &&
      pushTarget &&
      pushTarget.status !== "done" &&
      pushTarget.status !== "issued" &&
      pushTarget.status !== "cancelled" &&
      pushUnsupported &&
      isLikelyIosDevice() &&
      !isStandaloneDisplayMode(),
  );

  const placedOrdersKey = placedOrders
    .map((order) => `${order.orderId}:${order.idempotencyKey}`)
    .join("|");
  const hasPollableOrders = placedOrders.some(
    (order) => order.status !== "cancelled" && order.status !== "issued",
  );

  useEffect(() => {
    if (!hasPollableOrders) return;

    let cancelled = false;
    let timerId: number | null = null;

    const pollOne = async (current: PlacedOrderInfo) => {
      if (cancelled) return;
      if (current.status === "cancelled" || current.status === "issued") return;
      if (statusInFlightRef.current.has(current.orderId)) return;

      statusInFlightRef.current.add(current.orderId);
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
              createdAt?: string | null;
            }
          | null;
        if (cancelled) return;
        if (response.status === 404) {
          dismissPlacedOrderTracker(current.orderId);
          return;
        }
        if (!response.ok || !payload || payload.ok !== true || typeof payload.status !== "string") {
          return;
        }
        const next = normalizeGuestOrderStatus(payload.status);
        if (!next) return;

        // Cashier handed order out → clear that tracker like «Новый заказ».
        if (next === "issued") {
          dismissPlacedOrderTracker(current.orderId);
          return;
        }

        const nextPaymentMethod =
          payload.paymentMethod === "on_pickup" || payload.paymentMethod === "manual_transfer"
            ? payload.paymentMethod
            : undefined;
        const nextPaymentStatus =
          typeof payload.paymentStatus === "string" ? payload.paymentStatus : undefined;
        const nextTransfer =
          payload.transfer && typeof payload.transfer === "object" ? payload.transfer : undefined;
        const nextCreatedAt =
          typeof payload.createdAt === "string" && Number.isFinite(Date.parse(payload.createdAt))
            ? new Date(payload.createdAt).toISOString()
            : undefined;
        updateGuestOrderSessionStatus(slug, current.orderId, {
          status: next,
          createdAt: nextCreatedAt ?? null,
        });
        setPlacedOrders((prev) =>
          prev.map((row) =>
            row.orderId === current.orderId
              ? {
                  ...row,
                  status: next,
                  ...(nextPaymentMethod !== undefined ? { paymentMethod: nextPaymentMethod } : {}),
                  ...(nextPaymentStatus !== undefined ? { paymentStatus: nextPaymentStatus } : {}),
                  ...(nextTransfer !== undefined ? { transfer: nextTransfer } : {}),
                  ...(nextCreatedAt !== undefined ? { createdAt: nextCreatedAt } : {}),
                }
              : row,
          ),
        );
      } catch {
        // Keep last known status; next tick retries.
      } finally {
        statusInFlightRef.current.delete(current.orderId);
      }
    };

    const pollAll = async () => {
      const snapshot = placedOrdersRef.current.filter(
        (order) => order.status !== "cancelled" && order.status !== "issued",
      );
      for (const order of snapshot) {
        await pollOne(order);
      }
    };

    void pollAll();
    timerId = window.setInterval(() => {
      void pollAll();
    }, STATUS_POLL_MS);

    const inFlight = statusInFlightRef.current;
    return () => {
      cancelled = true;
      inFlight.clear();
      if (timerId != null) window.clearInterval(timerId);
    };
  }, [slug, placedOrdersKey, hasPollableOrders, dismissPlacedOrderTracker]);

  /**
   * Flags come from SSR (`venue.payment*`). Fetch `/payment-options` only when transfer
   * details are actually needed — not on menu open.
   */
  const shouldFetchTransferDetails =
    placedOrders.some((order) => order.paymentMethod === "manual_transfer") ||
    paymentMethodChoice === "manual_transfer" ||
    (paymentMethod === "manual_transfer" && checkoutActive);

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

  // Server-minted formOpenedAt (+ HMAC) so clients cannot forge an old timestamp.
  useEffect(() => {
    if (count <= 0 || formOpenedAtRef.current !== null || formTicketInFlightRef.current) return;
    let cancelled = false;
    formTicketInFlightRef.current = true;
    void (async () => {
      try {
        const response = await fetch(`/api/m/${encodeURIComponent(slug)}/order-form`, {
          method: "GET",
          cache: "no-store",
        });
        const payload = (await response.json().catch(() => null)) as {
          ok?: boolean;
          formOpenedAt?: number;
          formOpenedSig?: string;
        } | null;
        if (cancelled || !response.ok || !payload?.ok || typeof payload.formOpenedAt !== "number") {
          return;
        }
        formOpenedAtRef.current = payload.formOpenedAt;
        formOpenedSigRef.current =
          typeof payload.formOpenedSig === "string" ? payload.formOpenedSig : "";
        setCheckoutActive(true);
      } catch {
        // Submit will fail closed on missing formOpenedAt.
      } finally {
        formTicketInFlightRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [count, slug]);

  // Mark checkout active when the guest scrolls to the order block (transfer details deferral).
  useEffect(() => {
    if (checkoutActive || count <= 0) return;
    const target = document.getElementById("order");
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setCheckoutActive(true);
      },
      { threshold: 0.2 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [checkoutActive, count]);

  const showOrder = () => {
    setCheckoutActive(true);
    document.getElementById("order")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const validateCheckout = () => {
    if (lines.length === 0) {
      setError("Добавьте хотя бы одно блюдо");
      return false;
    }
    if (!name.trim()) {
      setError("Напишите, как к вам обращаться");
      return false;
    }
    if (phoneDigits(phone).length < 11) {
      setError("Введите телефон полностью");
      return false;
    }
    if (pickup === "time" && !pickupTime) {
      setError("Укажите время, к которому собрать заказ");
      return false;
    }
    if (paymentMethods.length > 0 && !paymentMethod) {
      setError("Выберите способ оплаты");
      return false;
    }
    if (formOpenedAtRef.current === null) {
      setError("Подождите секунду и отправьте заказ снова");
      return false;
    }
    setError("");
    return true;
  };

  /** Refresh local trackers from status API; return whether any still block a quiet second order. */
  const refreshAndDetectActiveOrders = useCallback(async (): Promise<boolean> => {
    const candidates = listGuestOrderSessions(slug);
    if (candidates.length === 0 && placedOrdersRef.current.length === 0) return false;

    const byId = new Map<string, PlacedOrderInfo>();
    for (const row of placedOrdersRef.current) byId.set(row.orderId, row);
    for (const stored of candidates) {
      if (!byId.has(stored.orderId)) {
        byId.set(stored.orderId, sessionRecordToPlaced(stored, venue));
      }
    }

    let hasActive = false;
    const nextRows: PlacedOrderInfo[] = [];

    for (const row of byId.values()) {
      try {
        const response = await fetch(
          `/api/m/${encodeURIComponent(slug)}/orders/${encodeURIComponent(row.orderId)}/status`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idempotencyKey: row.idempotencyKey }),
            cache: "no-store",
          },
        );
        if (response.status === 404) {
          clearGuestOrderSession(slug, row.orderId);
          continue;
        }
        const payload = (await response.json().catch(() => null)) as
          | { ok?: boolean; status?: string; createdAt?: string | null }
          | null;
        if (!response.ok || !payload || payload.ok !== true || typeof payload.status !== "string") {
          // Fail closed for warning: treat unknown live status as still active if local says so.
          if (isGuestOrderActiveForWarning(row.status)) hasActive = true;
          nextRows.push(row);
          continue;
        }
        const next = normalizeGuestOrderStatus(payload.status);
        if (!next) {
          if (isGuestOrderActiveForWarning(row.status)) hasActive = true;
          nextRows.push(row);
          continue;
        }
        if (next === "issued") {
          clearGuestOrderSession(slug, row.orderId);
          continue;
        }
        const nextCreatedAt =
          typeof payload.createdAt === "string" && Number.isFinite(Date.parse(payload.createdAt))
            ? new Date(payload.createdAt).toISOString()
            : row.createdAt;
        updateGuestOrderSessionStatus(slug, row.orderId, {
          status: next,
          createdAt: nextCreatedAt,
        });
        if (isGuestOrderActiveForWarning(next)) hasActive = true;
        nextRows.push({
          ...row,
          status: next,
          createdAt: nextCreatedAt ?? null,
        });
      } catch {
        if (isGuestOrderActiveForWarning(row.status)) hasActive = true;
        nextRows.push(row);
      }
    }

    nextRows.sort((a, b) => {
      const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
      return bMs - aMs;
    });
    setPlacedOrders(nextRows);
    return hasActive;
  }, [slug, venue]);

  /** Opens confirmation only — does not create an order or notify Telegram. */
  const openConfirm = () => {
    if (pending || activeOrderCheckPending || confirmOpen || activeOrderWarningOpen) return;
    if (!validateCheckout()) return;
    // Drop any password-manager autofill that landed in the honeypot while the guest typed.
    setWebsite("");
    setActiveOrderCheckPending(true);
    void (async () => {
      try {
        const hasActive = await refreshAndDetectActiveOrders();
        if (hasActive) {
          setActiveOrderWarningOpen(true);
          return;
        }
        setConfirmOpen(true);
      } finally {
        setActiveOrderCheckPending(false);
      }
    })();
  };

  const closeConfirm = () => {
    if (pending) return;
    setConfirmOpen(false);
  };

  const closeActiveOrderWarning = () => {
    if (pending || activeOrderCheckPending) return;
    setActiveOrderWarningOpen(false);
  };

  const confirmActiveOrderWarning = () => {
    if (pending || activeOrderCheckPending) return;
    setActiveOrderWarningOpen(false);
    setConfirmOpen(true);
  };

  useEffect(() => {
    if (!confirmOpen && !activeOrderWarningOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || pending || activeOrderCheckPending) return;
      if (confirmOpen) setConfirmOpen(false);
      if (activeOrderWarningOpen) setActiveOrderWarningOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmOpen, activeOrderWarningOpen, pending, activeOrderCheckPending]);

  const submit = async () => {
    if (pending) return;
    if (!validateCheckout()) {
      setConfirmOpen(false);
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = newGuestOrderIdempotencyKey();
    }

    setError("");
    setPending(true);
    // Always POST an empty honeypot. Autofill must not fail a real guest after the confirm delay.
    // Server still rejects non-empty `website` from bots that craft their own JSON body.
    setWebsite("");

    try {
      const telegramInitData = telegramCheckout ? readTelegramMiniAppInitData() : "";
      if (telegramCheckout && !telegramInitData) {
        setError("Откройте меню из Telegram, чтобы оформить заказ.");
        return;
      }

      const response = await fetch(
        telegramCheckout
          ? `/api/tg/m/${encodeURIComponent(slug)}/orders`
          : `/api/m/${encodeURIComponent(slug)}/orders`,
        {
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
            website: "",
            formOpenedAt: formOpenedAtRef.current,
            formOpenedSig: formOpenedSigRef.current,
            ...(telegramCheckout ? { telegramInitData } : {}),
          }),
        },
      );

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
            createdAt?: string | null;
          }
        | null;

      if (response.status === 409) {
        idempotencyKeyRef.current = null;
        setError(payload?.message?.trim() || "Измените заказ и отправьте снова.");
        return;
      }

      if (response.status === 429) {
        setError(payload?.message?.trim() || "Слишком много запросов. Подождите минуту.");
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
        // Сетевой повтор с тем же ключом безопасен (server-side replay).
        setError(payload?.message?.trim() || "Не удалось сохранить заказ. Попробуйте ещё раз.");
        return;
      }

      const serverChannel: OrderChannel | "none" | "" =
        payload.channel === "max" || payload.channel === "telegram"
          ? payload.channel
          : payload.channel === "none"
            ? "none"
            : ownerContactChannels[0] ?? "";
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
      const contactChannels = ownerContactChannels;
      const createdAt =
        typeof payload.createdAt === "string" && Number.isFinite(Date.parse(payload.createdAt))
          ? new Date(payload.createdAt).toISOString()
          : null;
      saveGuestOrderSession(
        {
          slug,
          orderId,
          idempotencyKey: usedIdempotencyKey,
          orderCode: payload.orderCode,
          paymentMethod: placedPaymentMethod,
          contactChannel: contactChannels[0] ?? "",
          contactChannels,
          status: "new",
          ...(createdAt ? { createdAt } : {}),
        },
        { setAsLatest: true },
      );
      // Device-local contacts for this slug only — after successful place, not before.
      saveGuestOrderContacts(slug, { name, phone });

      const nextPlaced: PlacedOrderInfo = {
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
        contactChannel: contactChannels[0] ?? null,
        contactChannels,
        createdAt,
      };

      // Мессенджер не открываем автоматически — клиент остаётся на странице меню.
      // Keep prior trackers; prepend the new order and expand it.
      setPlacedOrders((current) => [
        nextPlaced,
        ...current.filter((row) => row.orderId !== orderId),
      ]);
      setTrackerExpanded((current) => ({ ...current, [orderId]: true }));
      setCopyNotice("");
      setPushPending(false);
      setPushSubscribed(false);
      setPushError("");
      setPushDismissedOrderId(null);
      pushSilentBindOrderIdRef.current = null;
      // Fresh idempotency + form ticket for a subsequent order on this page.
      idempotencyKeyRef.current = null;
      formOpenedAtRef.current = null;
      formOpenedSigRef.current = "";
      setConfirmOpen(false);
      setActiveOrderWarningOpen(false);
      onClear();
      scrollToOrderTracker(orderId);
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
        className="relative mt-8 scroll-mt-4 rounded-[22px] bg-card p-4"
        onFocusCapture={() => setCheckoutActive(true)}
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
              <li key={line.id} className="flex items-start gap-3 py-3">
                <DishPhoto
                  src={menuPhotoUrl(line.image ?? "")}
                  alt=""
                  className="size-14 shrink-0 rounded-2xl"
                  sizes="56px"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium break-words text-foreground">{line.name}</p>
                  {line.description?.trim() ? (
                    <p className="mt-1 text-sm leading-5 break-words text-muted">
                      {line.description.trim()}
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs text-muted">
                    {formatPrice(line.price)} · {formatPrice(lineTotal(line))}
                  </p>
                </div>
                <div className="shrink-0 self-center">
                  <Quantity
                    value={line.quantity}
                    onChange={(quantity) => onQuantity(line.id, quantity)}
                  />
                </div>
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

        {/*
          Honeypot for crude bots. Avoid name/labels like "website"/"url" — managers autofill them
          during the confirm-modal delay. API field stays `website`; legitimate POST always sends "".
        */}
        <div
          aria-hidden="true"
          className="absolute -left-[10000px] top-auto h-0 w-0 overflow-hidden"
        >
          <label htmlFor="nfcmenu-order-hp">
            Company profile
            <input
              id="nfcmenu-order-hp"
              type="text"
              name="nfcmenu_hp_company_profile"
              tabIndex={-1}
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              inputMode="text"
              data-lpignore="true"
              data-1p-ignore="true"
              data-bwignore="true"
              data-form-type="other"
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
            />
          </label>
        </div>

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

        {error && !confirmOpen && !activeOrderWarningOpen ? (
          <p className="menu-danger mt-4 text-sm">{error}</p>
        ) : null}
        <button
          type="button"
          onClick={openConfirm}
          disabled={pending || activeOrderCheckPending}
          className="menu-on-accent mt-5 flex h-14 w-full items-center justify-center rounded-full bg-accent text-[17px] font-semibold disabled:opacity-60"
        >
          {pending
            ? "Сохраняем заказ…"
            : activeOrderCheckPending
              ? "Проверяем заказы…"
              : "Отправить заказ"}
        </button>
        {callHref ? (
          <a
            href={callHref}
            className="mt-3 flex h-14 w-full items-center justify-center rounded-full border border-line bg-card text-[17px] font-semibold text-foreground"
          >
            Позвонить
          </a>
        ) : null}

        {placedOrders.length > 0 ? (
          <div className="mt-5 grid gap-3">
            {placedOrders.map((order) => {
              const expanded = trackerExpanded[order.orderId] !== false;
              const orderTransfer =
                order.paymentMethod === "manual_transfer"
                  ? order.transfer ?? publicTransfer
                  : null;
              return (
                <article
                  key={order.orderId}
                  id={`guest-order-tracker-${order.orderId}`}
                  className="scroll-mt-[max(1.25rem,env(safe-area-inset-top,0px))] rounded-2xl border border-line bg-background"
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() =>
                      setTrackerExpanded((current) => ({
                        ...current,
                        [order.orderId]: !expanded,
                      }))
                    }
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-accent">
                        Заказ № {order.orderCode}
                      </span>
                      <span
                        className={`mt-1.5 inline-flex max-w-full rounded-full border px-2.5 py-1 text-xs font-semibold leading-none ${guestOrderStatusBadgeClass(order.status)}`}
                      >
                        {guestOrderStatusLabel(order.status)}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">
                      {expanded ? "Свернуть" : "Открыть"}
                    </span>
                  </button>

                  {expanded ? (
                    <div className="border-t border-line px-4 pb-4 pt-1">
                      <GuestOrderStatusVisual status={order.status} />
                      {order.status === "cancelled" ? (
                        <p className="mt-3 text-sm font-medium text-foreground" role="status">
                          Заказ отменён
                        </p>
                      ) : null}
                      <GuestPaymentStatusBlock
                        paymentMethod={order.paymentMethod}
                        paymentStatus={order.paymentStatus}
                        transfer={orderTransfer}
                        transferLoadState={
                          order.paymentMethod === "manual_transfer" ? transferUiState : "idle"
                        }
                        onRetryTransfer={() => setTransferFetchKey((current) => current + 1)}
                        onCopyAccount={(account) => {
                          void navigator.clipboard.writeText(account).then(
                            () => setCopyNotice("Номер скопирован"),
                            () => setCopyNotice("Не удалось скопировать"),
                          );
                        }}
                        copyNotice={
                          pushTarget?.orderId === order.orderId ||
                          placedOrders[0]?.orderId === order.orderId
                            ? copyNotice
                            : ""
                        }
                      />
                      <CashierContactBlock
                        contactChannels={
                          order.contactChannels.length > 0
                            ? order.contactChannels
                            : ownerContactChannels
                        }
                        orderPhone={order.orderPhone || venue.orderPhone}
                        orderCode={order.orderCode}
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
                      <div className="mt-4">
                        <p className="text-[17px] font-semibold leading-6 text-foreground">
                          Заказ принят!
                        </p>
                        <p className="mt-1.5 text-sm leading-6 text-muted">
                          Заказ уже передан заведению. Следите за его статусом здесь.
                        </p>
                      </div>
                      {showPushSubscribed && pushTarget?.orderId === order.orderId ? (
                        <div className="mt-4 rounded-2xl border border-line bg-card/70 p-3 sm:p-4">
                          <p className="text-sm leading-6 text-foreground" role="status">
                            Уведомление о готовности включено.
                          </p>
                          {marketingPushNotice ? (
                            <p className="mt-1.5 text-sm leading-6 text-muted" role="status">
                              {marketingPushNotice}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {showPushDeniedHelp && pushTarget?.orderId === order.orderId ? (
                        <div className="mt-4 rounded-2xl border border-line bg-card/70 p-3 sm:p-4">
                          <p className="text-sm font-medium text-foreground">Уведомления выключены</p>
                          <p className="mt-1.5 text-sm leading-6 text-muted">
                            {isLikelyIosDevice()
                              ? "Разрешите уведомления для этого сайта в Настройки → Уведомления (или в настройках Safari для веб-приложения на экране «Домой»). Заказ и статус работают без push."
                              : "Разрешите уведомления для этого сайта в настройках браузера. Заказ и статус работают без push."}
                          </p>
                        </div>
                      ) : null}
                      {showPushIosInstallHint && pushTarget?.orderId === order.orderId ? (
                        <div className="mt-4 rounded-2xl border border-line bg-card/70 p-3 sm:p-4">
                          <p className="text-sm font-medium text-foreground">Push на iPhone</p>
                          <p className="mt-1.5 text-sm leading-6 text-muted">
                            Чтобы получать уведомления о готовности, добавьте меню на экран «Домой»
                            (Safari → Поделиться → На экран «Домой») и откройте его оттуда. Нужен iOS
                            16.4 или новее. Заказ можно отслеживать и без уведомлений.
                          </p>
                        </div>
                      ) : null}
                      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                        {order.message ? (
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard.writeText(order.message)}
                            className="h-11 rounded-full border border-line px-4 text-sm"
                          >
                            Скопировать заказ
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => dismissPlacedOrderTracker(order.orderId)}
                          className="h-11 rounded-full border border-line px-4 text-sm"
                        >
                          Скрыть трекер
                        </button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : null}

        <p className="mt-5 text-xs leading-5 text-muted">
          Адрес: {venueContacts(venue)}
          {venueMessengerChannels.includes("telegram") ? " · Telegram" : ""}
          {venueMessengerChannels.includes("max") ? " · MAX" : ""}
        </p>
      </section>

      {count > 0 && !barHidden && !confirmOpen && !activeOrderWarningOpen ? (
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

      {showPushSheet && pushTarget ? (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-[45] flex justify-center px-3 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <div
            role="dialog"
            aria-modal="false"
            aria-labelledby="guest-push-optin-title"
            className="pointer-events-auto w-full max-w-[440px] rounded-2xl border border-line bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur-md"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h3
                  id="guest-push-optin-title"
                  className="text-sm font-semibold leading-5 text-foreground break-words"
                >
                  Получать уведомления о готовности заказа и скидках
                </h3>
                {isLikelyIosDevice() ? (
                  <p className="mt-1 text-xs leading-4 text-muted break-words">
                    На iPhone — с экрана «Домой», iOS 16.4+.
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="Закрыть предложение уведомлений"
                disabled={pushPending}
                onClick={() => {
                  dismissGuestPushPromptForOrder(pushTarget.orderId);
                  setPushDismissedOrderId(pushTarget.orderId);
                  setPushError("");
                }}
                className="grid size-9 shrink-0 place-items-center rounded-full border border-line text-lg leading-none text-muted disabled:opacity-60"
              >
                ×
              </button>
            </div>
            {pushError ? (
              <p className="menu-danger mt-2 text-xs leading-4 break-words" role="status">
                {pushError}
              </p>
            ) : null}
            {marketingPushNotice ? (
              <p className="mt-2 text-xs leading-4 text-muted break-words" role="status">
                {marketingPushNotice}
              </p>
            ) : null}
            <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={pushPending || !vapidPublicKey}
                onClick={() => {
                  if (!vapidPublicKey || pushPending) return;
                  setPushError("");
                  setMarketingPushNotice("");
                  marketingFailedOrderIdRef.current = null;
                  setPushPending(true);
                  void subscribeGuestOrderPush({
                    slug,
                    orderId: pushTarget.orderId,
                    idempotencyKey: pushTarget.idempotencyKey,
                    vapidPublicKey,
                    silentIfGranted: pushPermission === "granted",
                  }).then(async (result) => {
                    if (!result.ok) {
                      setPushPending(false);
                      if (result.denied) {
                        setPushError("");
                        setPushDismissedOrderId(pushTarget.orderId);
                        return;
                      }
                      setPushError(result.message);
                      return;
                    }

                    // Order-ready succeeded — keep it even if marketing fails.
                    setPushSubscribed(true);
                    setPushError("");
                    await registerMarketingAudience(pushTarget.orderId);
                    if (isGuestVenueMarketingOptedIn(slug)) {
                      setPushDismissedOrderId(pushTarget.orderId);
                    }

                    setPushPending(false);
                  });
                }}
                className="menu-on-accent flex min-h-11 w-full shrink-0 flex-1 items-center justify-center rounded-full bg-accent px-4 py-2.5 text-sm font-semibold disabled:opacity-60 sm:min-w-0"
              >
                {pushPending ? "Подключаем…" : "Подключить"}
              </button>
              <button
                type="button"
                disabled={pushPending}
                onClick={() => {
                  dismissGuestPushPromptForOrder(pushTarget.orderId);
                  setPushDismissedOrderId(pushTarget.orderId);
                  setPushError("");
                }}
                className="flex min-h-11 w-full shrink-0 flex-1 items-center justify-center rounded-full border border-line px-4 py-2.5 text-sm font-medium text-foreground disabled:opacity-60 sm:min-w-0"
              >
                Не сейчас
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {activeOrderWarningOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
          <button
            type="button"
            aria-label="Закрыть предупреждение"
            className="absolute inset-0 bg-black/55"
            disabled={pending || activeOrderCheckPending}
            onClick={closeActiveOrderWarning}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="guest-active-order-warning-title"
            className="relative z-10 flex w-full max-w-[440px] flex-col overflow-hidden rounded-t-[22px] border border-line bg-card sm:mx-4 sm:rounded-[22px]"
          >
            <div className="px-4 py-4 sm:px-5">
              <h3
                id="guest-active-order-warning-title"
                className="text-[17px] font-semibold leading-6 text-foreground"
              >
                Предыдущий заказ ещё не выдан
              </h3>
              <p className="mt-2 text-sm leading-6 text-muted">
                Вы точно хотите сделать ещё один заказ?
              </p>
            </div>
            <div className="flex flex-col gap-3 border-t border-line px-4 py-4 sm:px-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                disabled={pending || activeOrderCheckPending}
                onClick={confirmActiveOrderWarning}
                className="menu-on-accent flex h-14 w-full items-center justify-center rounded-full bg-accent px-4 text-[17px] font-semibold disabled:opacity-60"
              >
                Подтвердить
              </button>
              <button
                type="button"
                disabled={pending || activeOrderCheckPending}
                onClick={closeActiveOrderWarning}
                className="flex h-14 w-full items-center justify-center rounded-full border border-line bg-background px-4 text-[17px] font-semibold text-foreground disabled:opacity-60"
              >
                Отменить
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
          <button
            type="button"
            aria-label="Закрыть подтверждение"
            className="absolute inset-0 bg-black/55"
            disabled={pending}
            onClick={closeConfirm}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="guest-order-confirm-title"
            className="relative z-10 flex max-h-[92dvh] w-full max-w-[440px] flex-col overflow-hidden rounded-t-[22px] border border-line bg-card sm:mx-4 sm:rounded-[22px]"
          >
            <div className="border-b border-line px-4 py-4 sm:px-5">
              <h3
                id="guest-order-confirm-title"
                className="text-[17px] font-semibold leading-6 text-foreground"
              >
                Подтверждение заказа
              </h3>
              <p className="mt-1.5 text-sm leading-6 text-muted">
                Проверьте состав и способ оплаты перед отправкой.
              </p>
            </div>

            <div className="overflow-y-auto px-4 py-4 sm:px-5">
              <p className="text-sm text-muted">Состав</p>
              <ul className="mt-3 divide-y divide-line">
                {lines.map((line) => (
                  <li key={line.id} className="flex items-start gap-3 py-3">
                    <DishPhoto
                      src={menuPhotoUrl(line.image ?? "")}
                      alt=""
                      className="size-14 shrink-0 rounded-2xl"
                      sizes="56px"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <p className="min-w-0 flex-1 text-sm font-medium break-words text-foreground">
                          {line.name}
                        </p>
                        <p className="shrink-0 text-sm font-semibold text-foreground">
                          {formatPrice(lineTotal(line))}
                        </p>
                      </div>
                      {line.description?.trim() ? (
                        <p className="mt-1 w-full text-sm leading-5 break-words text-muted">
                          {line.description.trim()}
                        </p>
                      ) : null}
                      <p className="mt-1 text-xs text-muted">
                        {formatPrice(line.price)} × {line.quantity}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="menu-on-accent mt-4 flex items-center justify-between rounded-2xl bg-accent px-4 py-3.5">
                <span className="text-sm font-medium">Итого</span>
                <span className="text-sm font-semibold">{formatPrice(total)}</span>
              </div>

              {paymentMethod ? (
                <p className="mt-4 text-sm leading-6 text-foreground">
                  <span className="text-muted">Оплата: </span>
                  <span className="font-medium">{guestPaymentMethodLabel[paymentMethod]}</span>
                </p>
              ) : null}

              <div className="mt-4 rounded-2xl border border-accent/40 bg-accent/10 px-4 py-3">
                <p className="text-sm leading-6 text-foreground">
                  После подтверждения заказ сразу отправится заведению. Изменить его самостоятельно
                  будет нельзя.
                </p>
              </div>

              {error ? <p className="menu-danger mt-4 text-sm">{error}</p> : null}
            </div>

            <div className="flex flex-col gap-3 border-t border-line px-4 py-4 sm:px-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                disabled={pending}
                onClick={() => void submit()}
                className="menu-on-accent flex h-14 w-full shrink-0 items-center justify-center rounded-full bg-accent px-4 text-center text-[17px] font-semibold leading-5 disabled:opacity-60"
              >
                {pending ? "Отправляем заказ…" : "Подтвердить и отправить заказ"}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={closeConfirm}
                className="flex h-14 w-full shrink-0 items-center justify-center rounded-full border border-line bg-background px-4 text-center text-[17px] font-semibold leading-5 text-foreground disabled:opacity-60"
              >
                Вернуться и изменить
              </button>
            </div>
          </div>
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

function readOrderIdFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = new URLSearchParams(window.location.search).get("order");
    if (!value) return null;
    const orderId = value.trim().toLowerCase();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)
      ? orderId
      : null;
  } catch {
    return null;
  }
}

function sessionRecordToPlaced(
  stored: NonNullable<ReturnType<typeof loadGuestOrderSession>>,
  venue: Venue,
): PlacedOrderInfo {
  const paymentMethod =
    stored.paymentMethod === "on_pickup" || stored.paymentMethod === "manual_transfer"
      ? stored.paymentMethod
      : "";
  const contactChannels =
    Array.isArray(stored.contactChannels) && stored.contactChannels.length > 0
      ? stored.contactChannels
      : stored.contactChannel === "telegram" || stored.contactChannel === "max"
        ? [stored.contactChannel]
        : resolveOwnerCashierContactChannels(venue.channels, venue.orderEnabled !== false);
  const createdAt = stored.createdAt ?? null;
  const status =
    stored.status && normalizeGuestOrderStatus(stored.status) ? stored.status : "new";
  return {
    orderId: stored.orderId,
    idempotencyKey: stored.idempotencyKey,
    orderCode: stored.orderCode,
    message: "",
    channel:
      contactChannels[0] === "max"
        ? "max"
        : contactChannels[0] === "telegram"
          ? "telegram"
          : "none",
    orderPhone: venue.orderPhone,
    status,
    paymentMethod,
    paymentStatus: paymentMethod ? "pending" : null,
    transfer: null,
    contactChannel: contactChannels[0] ?? null,
    contactChannels,
    createdAt,
  };
}

function placedOrdersFromSession(slug: string, venue: Venue): PlacedOrderInfo[] {
  const deepLinkOrderId = readOrderIdFromLocation();
  const listed = listGuestOrderSessions(slug).map((row) => sessionRecordToPlaced(row, venue));

  if (deepLinkOrderId) {
    // Strict deep-link: ensure the requested order is present when capability allows.
    const deep = loadGuestOrderSession(slug, deepLinkOrderId);
    if (deep && deep.orderId === deepLinkOrderId) {
      const mapped = sessionRecordToPlaced(deep, venue);
      return [mapped, ...listed.filter((row) => row.orderId !== mapped.orderId)];
    }
    // Unknown / foreign deep-link → show nothing (no leak of another guest's latest).
    return [];
  }

  return listed;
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
  const methodLabel =
    paymentMethod === "on_pickup" ? "При получении" : guestPaymentMethodLabel[paymentMethod];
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
          Вы оплатите заказ, когда будете его забирать или получать. Мы начнём готовить его сразу после
          оформления.
        </p>
      )}
    </div>
  );
}

function CashierContactBlock({
  contactChannels,
  orderPhone,
  orderCode,
  onOpen,
}: {
  contactChannels: OrderChannel[];
  orderPhone: string;
  orderCode: string;
  onOpen: (href: string) => void;
}) {
  if (contactChannels.length === 0) {
    return null;
  }

  const message = `Здравствуйте! Заказ № ${orderCode}`;
  type ContactButton =
    | { key: OrderChannel; kind: "button"; href: string; label: string }
    | { key: OrderChannel; kind: "error"; text: string };

  // MAX contact channel removed from guest UI; keep Telegram + clickable phone.
  const channels = contactChannels.filter((channel) => channel === "telegram");
  const callHref = venuePhoneHref(orderPhone);
  const buttons: ContactButton[] = [];
  for (const channel of channels) {
    const href = cashierContactHref(channel, orderPhone, message);
    if (!href) {
      buttons.push({
        key: channel,
        kind: "error",
        text: "Не удалось открыть Telegram: у заведения не указан корректный номер для связи.",
      });
      continue;
    }
    buttons.push({
      key: channel,
      kind: "button",
      href,
      label: cashierContactButtonLabel(channel),
    });
  }

  const actions = buttons.filter(
    (item): item is Extract<ContactButton, { kind: "button" }> => item.kind === "button",
  );
  const errors = buttons.filter(
    (item): item is Extract<ContactButton, { kind: "error" }> => item.kind === "error",
  );

  if (actions.length === 0 && !callHref) {
    return (
      <div className="mt-4 grid gap-2">
        {errors.map((item) => (
          <p key={item.key} className="text-sm leading-6 text-muted">
            {item.text}
          </p>
        ))}
      </div>
    );
  }

  return (
    <div className="mt-4 grid gap-2">
      {callHref ? (
        <a
          href={callHref}
          className="flex h-12 w-full items-center justify-center rounded-full border border-line bg-card px-4 text-center text-[15px] font-semibold leading-5 text-foreground"
        >
          {orderPhone.trim() || "Позвонить"}
        </a>
      ) : null}
      {actions.map((item) => (
        <button
          key={item.key}
          type="button"
          onClick={() => onOpen(item.href)}
          className="menu-on-accent flex h-12 w-full items-center justify-center rounded-full bg-accent px-4 text-center text-[15px] font-semibold leading-5"
        >
          {item.label}
        </button>
      ))}
      {errors.map((item) => (
        <p key={item.key} className="text-sm leading-6 text-muted">
          {item.text}
        </p>
      ))}
    </div>
  );
}

const STATUS_STEPS = [
  { id: "new" as const, label: "Отправлен" },
  { id: "accepted" as const, label: "Готовится" },
  { id: "done" as const, label: "Готов" },
];

function guestOrderStatusStepIndex(status: GuestOrderStatus) {
  if (status === "accepted") return 1;
  if (status === "done" || status === "issued") return 2;
  if (status === "new") return 0;
  return -1;
}

function guestOrderStatusBadgeClass(status: GuestOrderStatus) {
  if (status === "accepted") {
    return "border-[#f0a35e]/45 bg-[#f0a35e]/15 text-[#ffc48a]";
  }
  if (status === "done" || status === "issued") {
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
  if (status === "done" || status === "issued") {
    return "border-[#16a34a] bg-[#16a34a] text-white shadow-[0_0_0_3px_rgba(34,197,94,0.35)]";
  }
  return "border-[#7eb6ff]/50 bg-[#7eb6ff]/18 text-[#b7d6ff]";
}

function GuestOrderStatusVisual({ status }: { status: GuestOrderStatus }) {
  const activeIndex = guestOrderStatusStepIndex(status);
  const label = guestOrderStatusLabel(status);
  const allComplete = status === "done" || status === "issued";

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
