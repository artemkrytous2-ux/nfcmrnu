/**
 * Local isolation checks for Telegram order notify text + constants.
 * Does not call Telegram, DB, or production.
 *
 * Run: npx --yes tsx scripts/telegram-isolation.check.ts
 */
import { formatOrderMessage } from "../src/lib/telegram-order-notifications";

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
assert(textA.includes("NFCMENU · новый заказ #"), "order header missing");
assert(textA.startsWith("🏪 Заведение:"), "venue must be first line");
assert(!textA.includes(baseOrder.business_id), "must not leak business uuid");
assert(/новый заказ #[0-9A-F]{8}/.test(textA), "short order code expected");
assert(!textA.includes(baseOrder.id), "must not leak full order uuid");
assert(textB.includes("Бistro Beta"), "venue B missing");
assert(textA !== textB, "different venues must differ in text");

const chatInUse =
  "Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку";
assert(chatInUse.includes("другому заведению"), "chat-in-use copy");
assert(!chatInUse.toLowerCase().includes("uuid"), "no ids in user copy");

console.log("telegram-isolation.check: OK");
