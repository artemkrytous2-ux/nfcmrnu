/**
 * Local isolation checks for Telegram order notify text + constants.
 * Does not call Telegram, DB, or production.
 *
 * Run: npx --yes tsx scripts/telegram-isolation.check.ts
 */
import {
  cashierOrderBrandLine,
  cashierOrderIssueIndicator,
  cashierOrderStatusHeadline,
  cashierOrderStatusMarker,
  formatOrderMessage,
} from "../src/lib/telegram-order-notifications";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const baseOrder = {
  id: "11111111-2222-4333-8444-555555555555",
  business_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  status: "new",
  pickup: "now",
  pickup_time: null as string | null,
  customer_name: "Гость",
  customer_phone: "+70000000000",
  comment: "",
  channel: "none",
  total: 500,
};

const textA = formatOrderMessage(baseOrder, [], "", null, "Кафе Альфа");
const textB = formatOrderMessage(baseOrder, [], "", null, "Бistro Beta");

assert(textA.includes("🏪 Заведение: Кафе Альфа"), "venue A missing");
assert(textA.includes("Новый заказ #"), "order header missing");
assert(textA.startsWith("🔴 (NFCMENU) 🔴\n🏪 Заведение:"), "red brand then venue first");
assert(!textA.includes(baseOrder.business_id), "must not leak business uuid");
assert(/Новый заказ #[0-9A-F]{8}/.test(textA), "short order code expected");
assert(!textA.includes(baseOrder.id), "must not leak full order uuid");
assert(textB.includes("Бistro Beta"), "venue B missing");
assert(textA !== textB, "different venues must differ in text");

assert(cashierOrderStatusMarker("new") === "🔴", "new → red");
assert(cashierOrderStatusMarker("accepted") === "🟡", "accepted → yellow");
assert(cashierOrderStatusMarker("done") === "🟢", "done → green");
assert(cashierOrderStatusMarker("issued") === "✅", "issued → check");
assert(cashierOrderStatusMarker("cancelled") === "🔴", "cancelled → red");
assert(cashierOrderIssueIndicator("issued") === "✅", "alias matches marker");

assert(cashierOrderBrandLine("new") === "🔴 (NFCMENU) 🔴", "new brand");
assert(cashierOrderBrandLine("accepted") === "🟡 (NFCMENU) 🟡", "accepted brand");
assert(cashierOrderBrandLine("done") === "🟢 (NFCMENU) 🟢", "done brand");
assert(cashierOrderBrandLine("issued") === "✅ (NFCMENU) ✅", "issued brand");

assert(cashierOrderStatusHeadline("new", "ABCDEF12") === "Новый заказ #ABCDEF12", "new headline");
assert(cashierOrderStatusHeadline("accepted", "ABCDEF12") === "Готовится #ABCDEF12", "accepted headline");
assert(cashierOrderStatusHeadline("done", "ABCDEF12") === "Готов #ABCDEF12", "done headline");
assert(cashierOrderStatusHeadline("issued", "ABCDEF12") === "Выдан #ABCDEF12", "issued headline");

const acceptedText = formatOrderMessage(
  { ...baseOrder, status: "accepted" },
  [],
  "",
  null,
  "Кафе Альфа",
);
assert(acceptedText.startsWith("🟡 (NFCMENU) 🟡\n"), "accepted message starts yellow");
assert(acceptedText.includes("Готовится #"), "accepted headline");

const doneText = formatOrderMessage({ ...baseOrder, status: "done" }, [], "", null, "Кафе Альфа");
assert(doneText.startsWith("🟢 (NFCMENU) 🟢\n"), "done message starts green");
assert(doneText.includes("Готов #"), "done headline");

const issuedText = formatOrderMessage(
  { ...baseOrder, status: "issued" },
  [],
  "",
  null,
  "Кафе Альфа",
);
assert(issuedText.startsWith("✅ (NFCMENU) ✅\n"), "issued message starts check");
assert(issuedText.includes("Выдан #"), "issued headline");
assert(!issuedText.startsWith("🔴"), "issued is not red");
assert(!issuedText.includes("💾"), "no floppy emoji");

const chatInUse =
  "Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку";
assert(chatInUse.includes("другому заведению"), "chat-in-use copy");
assert(!chatInUse.toLowerCase().includes("uuid"), "no ids in user copy");

console.log("telegram-isolation.check: OK");
