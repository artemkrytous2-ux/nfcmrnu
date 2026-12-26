/**
 * Static checks for A4: Telegram marketing via venue bot /start + /stop.
 * No network, no DB apply, no real sends.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  VENUE_TELEGRAM_MARKETING_START_TEXT,
  VENUE_TELEGRAM_MARKETING_STOP_TEXT,
  venueTelegramStartDisclosesMarketing,
} from "../src/lib/guest-venue-telegram-marketing";

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

assert(
  venueTelegramStartDisclosesMarketing(VENUE_TELEGRAM_MARKETING_START_TEXT),
  "start text must disclose promo notices",
);
assert(
  !venueTelegramStartDisclosesMarketing(
    "Меню заведения открывается кнопкой «Меню» слева от поля сообщения.",
  ),
  "legacy start text must NOT count as marketing disclosure",
);
assert(VENUE_TELEGRAM_MARKETING_STOP_TEXT.includes("/start"), "stop text must mention re-subscribe");
assert(VENUE_TELEGRAM_MARKETING_START_TEXT.includes("/stop"), "start text must mention /stop");

const mig = read("supabase/safe-migrations/87-venue-telegram-marketing.sql");
const preflight = read(
  "supabase/safe-migrations/87-preflight-venue-telegram-marketing-readonly.sql",
);
const marketingLib = read("src/lib/guest-venue-telegram-marketing.ts");
const bot = read("src/lib/venue-telegram-bot.ts");
const orderCart = read("src/components/order-cart.tsx");
const ownerUi = read("src/components/owner-marketing.tsx");
const ownerLib = read("src/lib/owner-venue-push.ts");
const workerRoute = read("src/app/api/internal/venue-marketing-push/route.ts");
const tgWorker = read("src/lib/venue-marketing-telegram-server.ts");
const ready = read("src/lib/venue-telegram-order-ready.ts");

assert(preflight.includes("READ-ONLY") || /не меняет/i.test(preflight), "preflight must be read-only");
assert(mig.includes("guest_venue_telegram_marketing"), "87 must create subscription table");
assert(mig.includes("subscribed_at"), "87 must store subscribed_at");
assert(mig.includes("unsubscribed_at"), "87 must store unsubscribed_at");
assert(mig.includes("business_push_campaign_telegram_deliveries"), "87 must create telegram deliveries");
assert(mig.includes("telegram_sent_count"), "87 must track telegram_sent_count on campaigns");
assert(mig.includes("v_limit integer := 3"), "87 must keep limit 3");
assert(mig.includes("interval '7 days'"), "87 must keep 7-day window");
assert(mig.includes("subscribe_guest_venue_telegram_marketing"), "87 must expose subscribe RPC");
assert(mig.includes("unsubscribe_guest_venue_telegram_marketing"), "87 must expose unsubscribe RPC");
assert(mig.includes("block_guest_venue_telegram_marketing"), "87 must expose block on bot block");
assert(mig.includes("create_business_push_campaign"), "87 must extend existing create campaign");
assert(!mig.includes("create table if not exists public.business_push_campaigns"), "87 must not recreate campaigns");
assert(!/alter table\s+public\.venue_telegram_order_guests/i.test(mig), "87 must not alter order-guest binding");
assert(!/add column[^;]*ready_notified_at/i.test(mig), "87 must not touch ready_notified_at");
assert(
  !/insert\s+into\s+public\.guest_venue_telegram_marketing[\s\S]{0,400}from\s+public\.venue_telegram_order/i.test(
    mig,
  ),
  "87 must not backfill from order guests",
);

assert(marketingLib.includes("subscribe_guest_venue_telegram_marketing"), "lib subscribe uses RPC");
assert(marketingLib.includes("unsubscribe_guest_venue_telegram_marketing"), "lib unsubscribe uses RPC");
assert(!existsSync(join(root, "src/app/api/tg/m/[slug]/marketing-consent/route.ts")), "no Mini App consent API");
assert(!existsSync(join(root, "src/lib/guest-venue-telegram-marketing-client.ts")), "no Mini App consent client");
assert(!orderCart.includes("subscribeGuestVenueTelegramMarketing"), "order-cart must not Mini App opt-in");
assert(!orderCart.includes("marketing-consent"), "order-cart must not call marketing-consent");
assert(!orderCart.includes("Получать уведомления о готовности заказа и акциях"), "no Mini App consent sheet");

assert(bot.includes('command: "stop"'), "bot registers /stop command");
assert(bot.includes("readPrivateBotCommand"), "bot parses /start and /stop");
assert(bot.includes("subscribeGuestVenueTelegramMarketing"), "bot /start subscribes");
assert(bot.includes("unsubscribeGuestVenueTelegramMarketing"), "bot /stop unsubscribes");
assert(bot.includes("venueTelegramStartDisclosesMarketing"), "bot guards subscription on disclosure");
assert(bot.includes("VENUE_TELEGRAM_MARKETING_START_TEXT"), "bot sends marketing start text");

assert(ownerUi.includes("Рассылки"), "owner tab renamed to Рассылки");
assert(!ownerUi.includes("PUSH-рассылки"), "owner must not keep PUSH-рассылки label");
assert(ownerUi.includes("Web Push") && ownerUi.includes("Telegram"), "owner shows dual channels");
assert(ownerLib.includes("telegramRecipients"), "owner quota/create expose telegram recipients");

assert(workerRoute.includes("processVenueMarketingTelegramDeliveries"), "worker runs telegram channel");
assert(workerRoute.includes("telegramSent"), "worker reports telegram delivery stats");
assert(tgWorker.includes("sendVenueGuestTelegramMarketing"), "telegram worker sends via venue bot");
assert(tgWorker.includes("bot_blocked"), "telegram worker handles bot block");
assert(ready.includes("ВАШ ЗАКАЗ ГОТОВ"), "ready notify copy must stay intact");
assert(!tgWorker.includes("ВАШ ЗАКАЗ ГОТОВ"), "marketing worker must not send ready-order copy");

console.log("venue-telegram-marketing.check: ok");
