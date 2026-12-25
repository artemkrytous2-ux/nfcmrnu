import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canSendVenueTelegramReadyNotice,
  venueTelegramOrderReadyText,
} from "../src/lib/venue-telegram-order-ready";

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const text = venueTelegramOrderReadyText("A1B2C3D4");
assert(
  text === "ВАШ ЗАКАЗ ГОТОВ\n\nМожете забирать!\n\nЗаказ №A1B2C3D4",
  "ready text must match the required copy",
);

const guest = {
  businessId: "biz-a",
  telegramUserId: "123456",
  readyNotifiedAt: null,
};

assert(
  canSendVenueTelegramReadyNotice({
    orderStatus: "done",
    orderBusinessId: "biz-a",
    guest,
  }),
  "telegram guest of the same venue can be notified",
);
assert(
  !canSendVenueTelegramReadyNotice({
    orderStatus: "done",
    orderBusinessId: "biz-a",
    guest: null,
  }),
  "web order without telegram binding must be skipped",
);
assert(
  !canSendVenueTelegramReadyNotice({
    orderStatus: "accepted",
    orderBusinessId: "biz-a",
    guest,
  }),
  "non-done status must be skipped",
);
assert(
  !canSendVenueTelegramReadyNotice({
    orderStatus: "done",
    orderBusinessId: "biz-a",
    guest: { ...guest, readyNotifiedAt: "2026-12-25T00:00:00.000Z" },
  }),
  "already notified guest must be skipped",
);
assert(
  !canSendVenueTelegramReadyNotice({
    orderStatus: "done",
    orderBusinessId: "biz-b",
    guest,
  }),
  "guest of another venue must be skipped",
);

const root = process.cwd();
const kassa = readFileSync(join(root, "src/app/api/kassa/orders/[orderId]/actions/route.ts"), "utf8");
const webhook = readFileSync(join(root, "src/lib/telegram-webhook.ts"), "utf8");
const migration = readFileSync(join(root, "supabase/safe-migrations/86-venue-telegram-order-ready-notify.sql"), "utf8");
const ready = readFileSync(join(root, "src/lib/venue-telegram-order-ready.ts"), "utf8");

assert(kassa.includes("after(() => {"), "kassa ready notify is scheduled with after() for Timeweb");
assert(webhook.includes("after(() => {"), "staff webhook ready notify is scheduled with after() for Timeweb");
assert(ready.includes('.is("ready_notified_at", null)'), "ready notify claims the row before send");
assert(migration.includes("add column if not exists ready_notified_at"), "migration 86 is additive and re-runnable");
assert(migration.includes("venue_telegram_order_guests"), "migration 86 only extends the guest binding table");

console.log("venue-telegram-order-ready.check: ok");
