/**
 * Contract checks: owner cabinet has no new-order alerts/push; kassa/guest intact.
 * Run: npx --yes tsx scripts/owner-new-order-alert.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const route = read("src/app/api/owner/orders/new/route.ts");
assert(route.includes("requireUserRequest"), "owner JWT");
assert(route.includes("resolveOwnerBusinessId"), "ownership check");
assert(route.includes("listOwnerNewOrders"), "list helper");
assert(!route.includes("requireKassaCashierRequest"), "no cashier required");

const server = read("src/lib/owner-new-orders-server.ts");
assert(server.includes('.eq("status", "new")'), "only new");
assert(server.includes("createServiceRoleClient"), "service role list");
assert(!server.includes("customer_phone"), "no phone in owner summary");

const ui = read("src/components/owner-new-order-alert.tsx");
assert(/\bunsubscribeOwnerPush\s*\(/.test(ui), "cleans leftover owner push");
assert(!/\bsubscribeOwnerPush\s*\(/.test(ui), "no owner push enable call");
assert(!ui.includes("Новый заказ"), "no owner popup copy");
assert(!ui.includes("playStaffOrderAlertSound"), "no owner sound playback");
assert(!ui.includes("StaffSoundEnableButton"), "no owner sound button");
assert(ui.includes("return null"), "renders nothing");

const pushServer = read("src/lib/owner-push-server.ts");
assert(pushServer.includes("owner_order_push_subscriptions"), "owner subs table kept for DELETE");
assert(pushServer.includes("assertOwnerBusiness") || pushServer.includes("owner_id"), "ownership");

const subRoute = read("src/app/api/owner/push/subscribe/route.ts");
assert(subRoute.includes("requireUserRequest"), "owner auth");
assert(!subRoute.includes("requireKassaCashierRequest"), "not cashier");

const admin = read("src/components/admin-panel.tsx");
assert(admin.includes("OwnerNewOrderAlert"), "cleanup still mounted in cabinet");

const kassaUi = read("src/components/kassa-orders.tsx");
assert(kassaUi.includes("newOrderAlert"), "kassa visual alert intact");
assert(!kassaUi.includes("playStaffOrderAlertSound"), "kassa in-app sound removed");
const kassaOptin = read("src/components/kassa-push-optin.tsx");
assert(kassaOptin.includes("subscribeKassaPush"), "kassa push intact");
assert(!kassaOptin.includes("StaffSoundEnableButton"), "kassa sound button removed");

const worker = read("src/lib/kassa-push-server.ts");
assert(!worker.includes("loadOwnerSubscriptions(admin"), "worker does not fan-out to owner");
assert(worker.includes("loadActiveSubscriptions(admin"), "worker still sends cashier push");
assert(worker.includes('audience: "cashier"'), "payload audience cashier only");

const adminSw = read("public/admin/sw.js");
assert(!adminSw.includes("showNotification"), "admin SW shows no notifications");
assert(!adminSw.includes("nfcmenu-owner-order"), "admin SW no owner order tags");
assert(adminSw.includes("push"), "admin SW still handles push events");

const guestPush = read("src/lib/guest-order-push.ts");
assert(guestPush.includes("guest_order_push_subscriptions"), "guest push untouched");

const marketing = read("src/lib/venue-marketing-push-server.ts");
assert(marketing.includes("venue_marketing"), "marketing untouched");

const telegram = read("src/app/api/internal/telegram-order-notifications/route.ts");
assert(telegram.includes("TELEGRAM_ORDER_NOTIFY_CRON_SECRET"), "telegram worker untouched");

const guestSw = read("public/sw.js");
assert(guestSw.includes("ВАШ ЗАКАЗ ГОТОВ"), "guest sw intact");
assert(!guestSw.includes("nfcmenu-owner-order"), "guest sw not owner tags");

const kassaSw = read("public/kassa/sw.js");
assert(kassaSw.includes("showNotification"), "kassa SW still notifies");

console.log("owner-new-order-alert.check: OK");
