import {
  assertGuestOrderFormTiming,
  assertGuestOrderHoneypot,
} from "@/lib/guest-order-form-guard";
import {
  guestOrderIpSlugRateBucketKey,
  guestOrderRateBucketKey,
  guestOrderRequestHash,
  guestOrderVenueRateBucketKey,
} from "@/lib/guest-order-request-hash";
import {
  enabledGuestPaymentMethods,
  loadGuestPaymentOptionsForBusiness,
  normalizeGuestPaymentMethod,
  type GuestPaymentMethod,
} from "@/lib/guest-payment-options";
import {
  primaryOrderChannelForDb,
  resolveOwnerClientContactChannels,
  type OrderChannel,
  type OrderDbChannel,
} from "@/lib/order";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { computeCancelAvailableUntil } from "@/lib/guest-cancel-window";
import { shouldBlockPaidAccess, syncBusinessCoverageState } from "@/lib/business-coverage";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PHONE_RATE_MAX = 8;
const VENUE_RATE_MAX = 40;
const IP_SLUG_RATE_MAX = 20;
const RATE_WINDOW_SEC = 60;

const RATE_LIMIT_MESSAGE = "Слишком много запросов. Подождите минуту и попробуйте снова.";

export type PlaceGuestOrderInput = {
  slug: string;
  idempotencyKey: string;
  pickup: string;
  pickupTime: string;
  customerName: string;
  customerPhone: string;
  comment: string;
  /** Игнорируется: orders.channel берётся из клиентских флагов venue (в т.ч. none). */
  channel?: string | null;
  /** on_pickup | manual_transfer | пусто, если оба способа выключены. */
  paymentMethod?: string | null;
  items: { productId: string; quantity: number }[];
  /** Honeypot — must be empty. */
  website?: string | null;
  /** Server-minted open timestamp (ms) + HMAC; see guest-order-form-guard. */
  formOpenedAt?: number | null;
  formOpenedSig?: string | null;
  /**
   * Trusted client IP from resolveGuestClientIp only.
   * When null/empty, IP rate limit is skipped (no fake "unknown" bucket).
   */
  clientIp?: string | null;
};

export type GuestOrderResult = {
  orderId: string;
  orderCode: string;
  total: number;
  venueName: string;
  orderPhone: string;
  /** Значение orders.channel (telegram|max|none после миграции 66). */
  channel: OrderDbChannel;
  /**
   * Каналы уведомлений владельцу: active Telegram recipients бота.
   * НЕ telegram_enabled/max_enabled. MAX-уведомления пока не реализованы.
   */
  notificationChannels: Array<"telegram" | "max">;
  items: { name: string; unitPrice: number; quantity: number }[];
  replay: boolean;
  /** ISO orders.created_at — для UI таймера отмены (источник истины на status/cancel). */
  createdAt: string | null;
  /** ISO created_at + 30s. */
  cancelAvailableUntil: string | null;
};

export type PlaceGuestOrderResult =
  | { ok: true; order: GuestOrderResult }
  | { ok: false; status: number; message: string };

type BusinessRow = {
  id: string;
  name: string;
  order_phone: string | null;
  is_published: boolean;
  status: string;
  is_blocked: boolean;
  order_enabled: boolean | null;
  telegram_enabled: boolean;
  max_enabled: boolean;
};

export async function placeGuestOrder(input: PlaceGuestOrderInput): Promise<PlaceGuestOrderResult> {
  const slug = input.slug.trim().toLowerCase();
  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }

  const idempotencyKey = input.idempotencyKey.trim().toLowerCase();
  if (!IDEMPOTENCY_RE.test(idempotencyKey)) {
    return { ok: false, status: 400, message: "Некорректный ключ запроса" };
  }

  const parsed = parsePayload(input);
  if (!parsed.ok) return parsed;

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
  }

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select(
      "id, name, order_phone, is_published, status, is_blocked, order_enabled, telegram_enabled, max_enabled",
    )
    .eq("slug", slug)
    .maybeSingle();

  if (businessError) {
    return { ok: false, status: 503, message: "Не удалось проверить заведение" };
  }

  const venue = business as BusinessRow | null;
  if (!venue?.id) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }
  if (!venue.is_published || venue.is_blocked) {
    return { ok: false, status: 404, message: "Заведение не найдено" };
  }
  if (venue.status !== "active") {
    return {
      ok: false,
      status: 400,
      message:
        venue.status === "demo"
          ? "Онлайн-заказ в базу для демо-заведения пока недоступен. Дождитесь активации."
          : "Заведение сейчас не принимает онлайн-заказы",
    };
  }

  // Soft: expire + archive sync. Legacy без подписок не архивируются.
  // Enforced (grant/история подписок) без покрытия → archive → заказы недоступны.
  const coverage = await syncBusinessCoverageState(admin, venue.id);
  if (shouldBlockPaidAccess(coverage) || coverage.isArchived) {
    return {
      ok: false,
      status: 400,
      message: "Заведение сейчас не принимает онлайн-заказы",
    };
  }

  if (venue.order_enabled === false) {
    return { ok: false, status: 400, message: "Заведение временно не принимает заказы" };
  }

  // Клиентская связь (кнопки гостя) → только метка orders.channel (в т.ч. none).
  // Приём заказа уже проверен через order_enabled выше.
  // Уведомления владельцу — active bot recipients, независимо от клиентских флагов.
  const clientContact = resolveOwnerClientContactChannels(
    {
      telegram: venue.telegram_enabled === true,
      max: venue.max_enabled === true,
    },
    true,
  );
  const ownerChannel = primaryOrderChannelForDb(clientContact);

  const notificationChannels = await loadBotNotificationChannels(admin, venue.id);

  const methodNorm = normalizeGuestPaymentMethod(input.paymentMethod);
  if (methodNorm === "invalid") {
    return { ok: false, status: 400, message: "Некорректный способ оплаты" };
  }

  const paymentOptions = await loadGuestPaymentOptionsForBusiness(admin, venue.id);
  const enabledMethods = enabledGuestPaymentMethods(paymentOptions);
  if (methodNorm === null) {
    if (enabledMethods.length > 0) {
      return { ok: false, status: 400, message: "Выберите способ оплаты" };
    }
  } else if (!enabledMethods.includes(methodNorm)) {
    return { ok: false, status: 400, message: "Способ оплаты недоступен" };
  }

  const hashInput = {
    ...parsed.value,
    // orders.channel для place_order; набор бот-уведомлений в хэш не входит
    // (получатели могут меняться без изменения состава заказа гостя).
    channel: ownerChannel,
    paymentMethod: methodNorm ?? "",
  };
  const requestHash = guestOrderRequestHash(hashInput);

  // Replay: тот же ключ+hash → без honeypot/timing/IP и без нового rate consume в RPC.
  const existing = await lookupIdempotentOrder(admin, venue.id, idempotencyKey);
  if (existing === "missing-table") {
    return {
      ok: false,
      status: 503,
      message: "Заказы временно недоступны: не применена миграция идемпотентности",
    };
  }
  if (existing && existing.requestHash !== requestHash) {
    return { ok: false, status: 409, message: "Ключ запроса уже использован для другого заказа" };
  }

  const isReplay = Boolean(existing && existing.requestHash === requestHash);
  if (!isReplay) {
    const honeypot = assertGuestOrderHoneypot(input.website);
    if (!honeypot.ok) return honeypot;

    const timing = assertGuestOrderFormTiming({
      slug,
      formOpenedAt: input.formOpenedAt,
      formOpenedSig: input.formOpenedSig,
    });
    if (!timing.ok) return timing;

    const clientIp = typeof input.clientIp === "string" ? input.clientIp.trim() : "";
    if (clientIp) {
      const ipAllowed = await consumeSharedRateLimit(
        admin,
        guestOrderIpSlugRateBucketKey(clientIp, slug),
        IP_SLUG_RATE_MAX,
        RATE_WINDOW_SEC,
      );
      if (ipAllowed === "error") {
        return { ok: false, status: 503, message: "Сервер заказов временно недоступен" };
      }
      if (ipAllowed === false) {
        return { ok: false, status: 429, message: RATE_LIMIT_MESSAGE };
      }
    }
  }

  const rpcPaymentMethod: GuestPaymentMethod | null = methodNorm;

  const { data: placedRaw, error: placeError } = await admin.rpc("place_guest_order_idempotent", {
    p_business_id: venue.id,
    p_pickup: parsed.value.pickup,
    p_pickup_time: parsed.value.pickup === "time" ? parsed.value.pickupTime : "",
    p_customer_name: parsed.value.customerName,
    p_customer_phone: parsed.value.customerPhone,
    p_comment: parsed.value.comment,
    p_channel: ownerChannel,
    p_items: parsed.value.items.map((item) => ({
      product_id: item.productId,
      quantity: item.quantity,
    })),
    p_idempotency_key: idempotencyKey,
    p_request_hash: requestHash,
    p_rate_bucket_key: guestOrderRateBucketKey(parsed.value.customerPhone, slug),
    p_rate_max_requests: PHONE_RATE_MAX,
    p_rate_window_seconds: RATE_WINDOW_SEC,
    p_venue_rate_bucket_key: guestOrderVenueRateBucketKey(venue.id),
    p_venue_rate_max_requests: VENUE_RATE_MAX,
    p_venue_rate_window_seconds: RATE_WINDOW_SEC,
    p_payment_method: rpcPaymentMethod,
  });

  if (placeError) {
    if (isMissingRpc(placeError.message)) {
      return {
        ok: false,
        status: 503,
        message: "Заказы временно недоступны: не применена миграция идемпотентности",
      };
    }
    const message = mapPlaceOrderError(placeError.message);
    const status = /слишком много запросов/i.test(message)
      ? 429
      : /уже использован для другого заказа/i.test(message)
        ? 409
        : message === "Заведение не найдено"
          ? 404
          : 400;
    return { ok: false, status, message };
  }

  const placed = parsePlacedPayload(placedRaw);
  if (!placed) {
    return { ok: false, status: 500, message: "Не удалось создать заказ" };
  }

  const details = await loadOrderDetails(admin, placed.orderId);
  const createdAt = details?.createdAt ?? null;
  const cancelAvailableUntil = computeCancelAvailableUntil(createdAt);
  if (!details) {
    return {
      ok: true,
      order: {
        orderId: placed.orderId,
        orderCode: shortOrderCode(placed.orderId),
        total: 0,
        venueName: venue.name.trim() || slug,
        orderPhone: typeof venue.order_phone === "string" ? venue.order_phone : "",
        channel: ownerChannel,
        notificationChannels,
        items: [],
        replay: placed.replay,
        createdAt,
        cancelAvailableUntil,
      },
    };
  }

  return {
    ok: true,
    order: {
      orderId: placed.orderId,
      orderCode: shortOrderCode(placed.orderId),
      total: details.total,
      venueName: venue.name.trim() || slug,
      orderPhone: typeof venue.order_phone === "string" ? venue.order_phone : "",
      channel: ownerChannel,
      notificationChannels,
      items: details.items,
      replay: placed.replay,
      createdAt,
      cancelAvailableUntil,
    },
  };
}

async function consumeSharedRateLimit(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  bucketKey: string,
  maxRequests: number,
  windowSeconds: number,
): Promise<boolean | "error"> {
  const { data, error } = await admin.rpc("consume_guest_order_rate_limit", {
    p_bucket_key: bucketKey,
    p_max_requests: maxRequests,
    p_window_seconds: windowSeconds,
  });
  if (error) return "error";
  return data === true;
}

async function lookupIdempotentOrder(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  businessId: string,
  idempotencyKey: string,
): Promise<{ orderId: string; requestHash: string } | null | "missing-table"> {
  const { data, error } = await admin
    .from("guest_order_requests")
    .select("order_id, request_hash")
    .eq("business_id", businessId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (error) {
    if (/does not exist|schema cache|Could not find the table/i.test(error.message)) {
      return "missing-table";
    }
    return null;
  }
  if (!data || typeof data.order_id !== "string" || typeof data.request_hash !== "string") {
    return null;
  }
  return { orderId: data.order_id, requestHash: data.request_hash };
}

async function loadOrderDetails(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  orderId: string,
) {
  const { data: orderRow, error: orderError } = await admin
    .from("orders")
    .select("id, total, created_at")
    .eq("id", orderId)
    .maybeSingle();
  if (orderError || !orderRow || typeof orderRow.total !== "number") return null;

  const { data: itemRows, error: itemsError } = await admin
    .from("order_items")
    .select("product_name, unit_price, quantity")
    .eq("order_id", orderId)
    .order("product_name", { ascending: true });
  if (itemsError || !Array.isArray(itemRows) || itemRows.length === 0) return null;

  const createdAt =
    typeof orderRow.created_at === "string" && orderRow.created_at.trim()
      ? new Date(orderRow.created_at).toISOString()
      : null;

  return {
    total: orderRow.total,
    createdAt,
    items: itemRows.map((row) => ({
      name: String(row.product_name ?? "").trim() || "Позиция",
      unitPrice: Number(row.unit_price) || 0,
      quantity: Number(row.quantity) || 0,
    })),
  };
}

function parsePlacedPayload(raw: unknown): { orderId: string; replay: boolean } | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const orderId = typeof row.order_id === "string" ? row.order_id : "";
  if (!UUID_RE.test(orderId)) return null;
  return { orderId, replay: row.replay === true };
}

type ParsedPayload = {
  pickup: "now" | "soon" | "time";
  pickupTime: string;
  customerName: string;
  customerPhone: string;
  comment: string;
  items: { productId: string; quantity: number }[];
};

function parsePayload(
  input: PlaceGuestOrderInput,
): { ok: true; value: ParsedPayload } | { ok: false; status: number; message: string } {
  if (input.pickup !== "now" && input.pickup !== "soon" && input.pickup !== "time") {
    return { ok: false, status: 400, message: "Неверное время получения" };
  }

  const pickupTime = input.pickupTime.trim();
  if (input.pickup === "time" && !pickupTime) {
    return { ok: false, status: 400, message: "Укажите время" };
  }
  if (pickupTime.length > 40) {
    return { ok: false, status: 400, message: "Укажите время" };
  }

  const customerName = input.customerName.trim();
  if (customerName.length < 2 || customerName.length > 80) {
    return { ok: false, status: 400, message: "Укажите имя" };
  }

  const customerPhone = input.customerPhone.trim();
  const digits = customerPhone.replace(/\D/g, "");
  if (customerPhone.length < 11 || customerPhone.length > 20 || digits.length < 11) {
    return { ok: false, status: 400, message: "Укажите телефон" };
  }

  const comment = input.comment.trim();
  if (comment.length > 500) {
    return { ok: false, status: 400, message: "Слишком длинный комментарий" };
  }

  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 30) {
    return { ok: false, status: 400, message: "В заказе должно быть от 1 до 30 позиций" };
  }

  const merged = new Map<string, number>();
  for (const item of input.items) {
    const productId = typeof item.productId === "string" ? item.productId.trim().toLowerCase() : "";
    if (!UUID_RE.test(productId)) {
      return { ok: false, status: 400, message: "Товар недоступен" };
    }
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return { ok: false, status: 400, message: "Неверное количество" };
    }
    const next = (merged.get(productId) ?? 0) + quantity;
    if (next > 99) {
      return { ok: false, status: 400, message: "Неверное количество" };
    }
    merged.set(productId, next);
  }

  return {
    ok: true,
    value: {
      pickup: input.pickup,
      pickupTime,
      customerName,
      customerPhone,
      comment,
      items: [...merged.entries()].map(([productId, quantity]) => ({ productId, quantity })),
    },
  };
}

/**
 * Каналы уведомлений владельцу: активные привязки Telegram-бота.
 * Не использует telegram_enabled / max_enabled. MAX-уведомления пока не реализованы.
 */
async function loadBotNotificationChannels(
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  businessId: string,
): Promise<OrderChannel[]> {
  const { data, error } = await admin
    .from("business_notification_recipients")
    .select("channel")
    .eq("business_id", businessId)
    .eq("channel", "telegram")
    .eq("active", true);

  if (error || !Array.isArray(data) || data.length === 0) return [];
  return ["telegram"];
}

function shortOrderCode(orderId: string) {
  return orderId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function mapPlaceOrderError(message: string) {
  const text = message.trim();
  if (!text) return "Не удалось создать заказ";
  if (/слишком много запросов/i.test(text)) {
    return "Слишком много запросов. Подождите минуту и попробуйте снова.";
  }
  if (/ключ запроса уже использован/i.test(text)) return "Ключ запроса уже использован для другого заказа";
  if (/некорректный ключ/i.test(text)) return "Некорректный ключ запроса";
  if (/заведение не найдено/i.test(text)) return "Заведение не найдено";
  if (/неизвестный способ связи/i.test(text)) {
    return "Заказы временно недоступны: не применено обновление базы (миграция 66).";
  }
  if (/telegram для этого заведения выключен/i.test(text)) {
    return "Заказы временно недоступны: не применено обновление базы (миграция 66).";
  }
  if (/max для этого заведения выключен/i.test(text)) {
    return "Заказы временно недоступны: не применено обновление базы (миграция 66).";
  }
  if (/товар недоступен/i.test(text)) return "Товар недоступен";
  if (/неверное количество/i.test(text)) return "Неверное количество";
  if (/некорректный способ оплаты/i.test(text)) return "Некорректный способ оплаты";
  if (/оплата при получении недоступна/i.test(text)) return "Оплата при получении недоступна";
  if (/оплата переводом недоступна/i.test(text)) return "Оплата переводом недоступна";
  if (/онлайн-оплата/i.test(text)) return "Онлайн-оплата через этот путь недоступна";
  if (/укажите/i.test(text) || /неверное время/i.test(text) || /слишком/i.test(text)) return text;
  if (/в заказе должно быть/i.test(text)) return text;
  return "Не удалось создать заказ";
}

function isMissingRpc(message: string) {
  return /could not find the function|schema cache|does not exist|PGRST202/i.test(message);
}
