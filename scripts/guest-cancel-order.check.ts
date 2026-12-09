/**
 * Local checks for guest cancel window + Telegram cancel copy.
 * Does not call Telegram, DB, or production.
 *
 * Run: npx --yes tsx scripts/guest-cancel-order.check.ts
 */
import {
  GUEST_CANCEL_WINDOW_MS,
  computeCancelAvailableUntil,
  guestCancelRemainingMs,
} from "../src/lib/guest-cancel-window";
import {
  decideOrderCreatedPreSend,
  formatCancelOrderMessage,
  formatOrderMessage,
} from "../src/lib/telegram-order-notifications";
import { buildOrderInlineKeyboard } from "../src/lib/telegram-order-keyboards";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(GUEST_CANCEL_WINDOW_MS === 30_000, "window must be 30s");

const created = "2026-05-01T12:00:00.000Z";
const until = computeCancelAvailableUntil(created);
assert(until === "2026-05-01T12:00:30.000Z", "deadline = created + 30s");

const t0 = Date.parse(created);
assert(guestCancelRemainingMs(until, t0 + 5_000) === 25_000, "5s elapsed → 25s left");
assert(guestCancelRemainingMs(until, t0 + 30_000) === 0, "at 30s → closed");
assert(guestCancelRemainingMs(until, t0 + 31_000) === 0, "after 30s → closed");
assert(guestCancelRemainingMs(null, t0) === 0, "missing deadline → 0");

const order = {
  id: "11111111-2222-4333-8444-555555555555",
  business_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  status: "cancelled",
  pickup: "now",
  pickup_time: null as string | null,
  customer_name: "Гость",
  customer_phone: "+70000000000",
  comment: "",
  channel: "none",
  total: 750,
};

const items = [
  { product_name: "Шаурма", unit_price: 350, quantity: 1 },
  { product_name: "Чай", unit_price: 100, quantity: 4 },
];

const cancelText = formatCancelOrderMessage(order, items, "Кафе Альфа");
assert(cancelText.startsWith("🔴 (NFCMENU) 🔴\n"), "cancel starts with red brand");
assert(cancelText.includes("🏪 Заведение: Кафе Альфа"), "venue line");
assert(cancelText.includes("❌ Заказ №"), "cancel header");
assert(cancelText.includes("отменён клиентом"), "cancel phrase");
assert(cancelText.includes("Сумма:"), "sum label");
assert(cancelText.includes("Состав заказа:"), "items label");
assert(cancelText.includes("Шаурма"), "item name");
assert(!cancelText.includes(order.id), "no full uuid");
assert(!cancelText.includes(order.business_id), "no business uuid");

const createText = formatOrderMessage(
  { ...order, status: "new" },
  items,
  "",
  null,
  "Кафе Альфа",
);
assert(createText.startsWith("🔴 (NFCMENU) 🔴\n"), "create starts with red brand");
assert(createText.includes("Новый заказ #"), "create template distinct");
assert(cancelText !== createText, "cancel ≠ create");

const kbCancelled = buildOrderInlineKeyboard(order.id, {
  orderStatus: "cancelled",
  paymentMethod: "manual_transfer",
  paymentStatus: "awaiting_payment",
});
assert(kbCancelled === null, "cancelled create keyboard must be null");

const kbIssued = buildOrderInlineKeyboard(order.id, {
  orderStatus: "issued",
  paymentMethod: "on_pickup",
  paymentStatus: "pending",
});
assert(kbIssued === null, "issued keyboard must be null");

const kbDone = buildOrderInlineKeyboard(order.id, {
  orderStatus: "done",
  paymentMethod: "on_pickup",
  paymentStatus: "pending",
});
assert(kbDone !== null, "done must show issued button");
assert(
  JSON.stringify(kbDone).includes("Заказ выдан"),
  "done keyboard label",
);
assert(JSON.stringify(kbDone).includes("nfc:iss:"), "done keyboard callback iss");

const kbNew = buildOrderInlineKeyboard(order.id, {
  orderStatus: "new",
  paymentMethod: "on_pickup",
  paymentStatus: "pending",
});
assert(kbNew !== null, "new order still has accept button");

// Venue isolation of cancel copy
const textB = formatCancelOrderMessage(order, items, "Салон Beta");
assert(textB.includes("Салон Beta"), "venue B");
assert(cancelText !== textB, "different venues differ");

// Pre-send TOCTOU gate for order_created
assert(
  decideOrderCreatedPreSend({ orderStatus: "cancelled", claimOwned: true }) === "skip_cancelled",
  "cancelled before recheck → do not send create",
);
assert(
  decideOrderCreatedPreSend({ orderStatus: "new", claimOwned: false }) === "skip_stale_claim",
  "claim cleared/superseded → do not send",
);
assert(
  decideOrderCreatedPreSend({ orderStatus: "new", claimOwned: true }) === "send",
  "new + owned claim → send create",
);
assert(
  decideOrderCreatedPreSend({ orderStatus: "accepted", claimOwned: true }) === "send",
  "accepted still allows create text if job runs (keyboard null later)",
);
// Cancel notifications are a separate event_type — gate does not block their path.
assert(
  decideOrderCreatedPreSend({ orderStatus: "cancelled", claimOwned: true }) !== "send",
  "create gate never sends after cancel",
);

console.log("guest-cancel-order.check: OK");
