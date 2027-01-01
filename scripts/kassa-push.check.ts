/**
 * Local contract checks for KASSA cashier Web Push (Stage F + 30s reminds).
 * Does not call Supabase, DB, or production. Does not apply migrations.
 *
 * Run: npx --yes tsx scripts/kassa-push.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  KASSA_PUSH_REMIND_INTERVAL_SEC,
  verifyKassaOrderPushCronSecret,
} from "../src/lib/kassa-push-server";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

assert(KASSA_PUSH_REMIND_INTERVAL_SEC === 30, "remind interval 30s");

const mig77 = read("supabase/safe-migrations/77-cashier-order-push.sql");
assert(mig77.includes("cashier_push_subscriptions"), "subs table");
assert(mig77.includes("cashier_order_push_outbox"), "outbox table");
assert(mig77.includes("constraint cashier_order_push_outbox_order_uidx unique (order_id)"), "unique order");
assert(mig77.includes("enqueue_cashier_order_push"), "enqueue");
assert(mig77.includes("claim_cashier_order_push_jobs"), "claim");
assert(mig77.includes("for update skip locked"), "claim lock / no parallel dup");
assert(mig77.includes("kick_cashier_order_push_worker"), "kick");
assert(mig77.includes("orders_enqueue_cashier_push"), "insert trigger name");
assert(mig77.includes("new.status is not distinct from 'new'"), "enqueue only status=new");
assert(mig77.includes("mark_cashier_order_push_reschedule"), "reschedule RPC");
assert(mig77.includes("p_reschedule_seconds"), "reschedule seconds param");
assert(mig77.includes("attempt_count = 0"), "reset attempts on successful remind");
assert(mig77.includes("stop_cashier_order_push_for_order"), "stop RPC");
assert(mig77.includes("orders_stop_cashier_push"), "stop trigger on status leave new");
assert(mig77.includes("old.status is not distinct from 'new'"), "stop when leaving new");
assert(mig77.includes("kassa_order_push_cron_secret"), "separate vault secret");
assert(!mig77.includes("TELEGRAM_ORDER_NOTIFY"), "not telegram secret");
assert(mig77.includes("delete from public.cashier_push_subscriptions"), "disable deletes subs");
assert(mig77.includes("owner_disable_cashier"), "disable replaced safely");
assert(mig77.includes("b.owner_id = v_uid"), "disable still owner-scoped");
assert(
  !/create (or replace )?function public\.place_guest_order_idempotent/i.test(mig77),
  "place RPC not rewritten",
);
assert(!mig77.includes("guest_order_push_subscriptions"), "no guest table touch");
assert(!mig77.includes("telegram_order_notification_outbox"), "no telegram outbox");
assert(mig77.includes("15–30") || mig77.includes("15-30") || mig77.includes("≥ раз в 30"), "cron cadence note");

const server = read("src/lib/kassa-push-server.ts");
assert(server.includes("saveKassaPushSubscription"), "save");
assert(server.includes("deleteKassaPushSubscription"), "delete own");
assert(server.includes('.eq("cashier_id", input.cashierId)'), "delete scoped to cashier");
assert(server.includes("processKassaOrderPushJobs"), "worker");
assert(server.includes("cashier_accounts.active"), "active filter");
assert(server.includes("KASSA_ORDER_PUSH_CRON_SECRET"), "own cron secret");
assert(!server.includes("TELEGRAM_ORDER_NOTIFY_CRON_SECRET"), "not telegram secret");
assert(server.includes("statusCode === 404 || statusCode === 410"), "gone cleanup");
assert(server.includes("MAX_JOB_ATTEMPTS"), "finite failure retries");
assert(server.includes("KASSA_PUSH_REMIND_INTERVAL_SEC"), "remind constant");
assert(server.includes("mark_cashier_order_push_reschedule"), "worker reschedules");
assert(server.includes("loadOrderStatusForJob"), "status re-check");
assert(server.includes('orderStatus !== "new"'), "stop when not new before send");
assert(server.includes("statusAfter !== \"new\"") || server.includes("statusAfter !== 'new'"), "stop after send if left new");
assert(
  server.includes("worker.wait_no_recipients") && server.includes("mark_cashier_order_push_reschedule"),
  "no recipients → reschedule while still new (late subscribe)",
);
assert(server.includes("nudgeKassaOrderPushAfterSubscribe"), "nudge after subscribe");
assert(!server.includes("worker.stop_no_recipients"), "do not terminal-stop on empty recipients");
assert(server.includes("url: kassaPath"), "payload url kassa only");
assert(!server.includes("/admin?order="), "no admin deep link in worker payload");
assert(server.includes("code"), "short code in payload");
assert(!/customer_phone|customer_name|product_name/.test(server), "no PII columns in send path");
assert(!/"comment"/.test(server), "no comment field in payload");
assert(server.includes("No name/phone"), "PII exclusion documented");
assert(server.includes("/kassa/?order="), "deep link path under /kassa");
assert(server.includes("p_base_backoff_seconds: KASSA_PUSH_REMIND_INTERVAL_SEC"), "backoff not faster than remind");

const vapidRoute = read("src/app/api/kassa/push/vapid-public-key/route.ts");
assert(vapidRoute.includes("requireKassaCashierRequest"), "vapid requires cashier");
assert(vapidRoute.includes("getWebPushPublicKey"), "reuses VAPID_*");

const subRoute = read("src/app/api/kassa/push/subscribe/route.ts");
assert(subRoute.includes("requireKassaCashierRequest"), "subscribe authz");
assert(subRoute.includes("access.context.cashierId"), "cashier from assert");
assert(subRoute.includes("access.context.businessId"), "business from assert");
assert(subRoute.includes("void record?.business_id"), "ignore client business");
assert(subRoute.includes("void record?.cashier_id"), "ignore client cashier");
assert(subRoute.includes("DELETE"), "logout delete method");

const workerRoute = read("src/app/api/internal/kassa-order-push/route.ts");
assert(workerRoute.includes("verifyKassaOrderPushCronSecret"), "internal secret");
assert(workerRoute.includes("processKassaOrderPushJobs"), "worker process");
assert(!workerRoute.includes("requireUserRequest"), "no cashier JWT on worker");
assert(!workerRoute.includes("processTelegramOrderNotificationJobs"), "not telegram worker");

const sw = read("public/kassa/sw.js");
assert(sw.includes('addEventListener("push"'), "sw push");
assert(sw.includes("notificationclick"), "sw click");
assert(sw.includes("Новый заказ"), "fixed title");
assert(sw.includes("sanitizeKassaOpenPath"), "url sanitize");
assert(sw.includes('pathname.startsWith("/api/")'), "sw skips api");
assert(sw.includes("/kassa/?order="), "opens order deep link under /kassa");
assert(sw.includes("renotify: true"), "renotify for reminds");
assert(!sw.includes("ВАШ ЗАКАЗ ГОТОВ"), "not guest copy");
assert(sw.includes('scope `/kassa/`') || sw.includes("/kassa/"), "sw documents kassa scope");
assert(sw.includes("icon:"), "android icon");
assert(sw.includes("badge:"), "android badge");
assert(sw.includes("pushsubscriptionchange"), "subscription rotation");
assert(sw.includes("kassa-push-subscription-change"), "notify clients on rotate");

const guestSw = read("public/sw.js");
assert(guestSw.includes("ВАШ ЗАКАЗ ГОТОВ"), "guest sw title");
assert(guestSw.includes("Можете забирать!"), "guest sw body");
assert(!guestSw.includes("Готов #"), "guest sw no Telegram status line");
assert(!guestSw.includes("nfcmenu-kassa-order"), "guest sw not kassa tags");

const guestPush = read("src/lib/guest-order-push.ts");
assert(guestPush.includes("guest_order_push_subscriptions"), "guest push intact");
assert(guestPush.includes('READY_TITLE = "ВАШ ЗАКАЗ ГОТОВ"'), "guest push title const");
assert(guestPush.includes('READY_BODY = "Можете забирать!"'), "guest push body const");
assert(!guestPush.includes("cashierOrderStatusHeadline"), "guest push not Telegram headline");
assert(!guestPush.includes("cashier_push_subscriptions"), "guest not wired to cashier");

const telegramWorker = read("src/app/api/internal/telegram-order-notifications/route.ts");
assert(telegramWorker.includes("TELEGRAM_ORDER_NOTIFY_CRON_SECRET"), "telegram secret intact");

const optin = read("src/components/kassa-push-optin.tsx");
assert(optin.includes("Включить уведомления"), "opt-in CTA");
assert(optin.includes("subscribeKassaPush"), "subscribe helper");
assert(optin.includes('role="dialog"'), "floating opt-in dialog");
assert(optin.includes("Уведомления о новых заказах"), "opt-in title");
assert(!optin.includes("Новые заказы на телефон"), "no static card title");
assert(
  optin.includes(
    "pointer-events-none fixed inset-x-0 top-0 z-[45] flex justify-center px-3 pt-[max(0.5rem,env(safe-area-inset-top))]",
  ),
  "guest sheet outer chrome",
);
assert(
  optin.includes(
    "pointer-events-auto w-full max-w-[440px] rounded-2xl border border-line bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur-md",
  ),
  "guest sheet card chrome",
);
assert(optin.includes("menu-on-accent"), "guest primary button tone");
assert(optin.includes("flex flex-col gap-2 sm:flex-row"), "guest mobile button stack");

const guestCart = read("src/components/order-cart.tsx");
assert(guestCart.includes('id="guest-push-optin-title"'), "guest sample sheet intact");
assert(guestCart.includes("Получать уведомления о готовности заказа и скидках"), "guest sample copy intact");

const client = read("src/lib/kassa-push-client.ts");
assert(client.includes("Notification.requestPermission"), "permission after gesture");
assert(client.includes("unsubscribeKassaPush"), "logout unsubscribe");
assert(client.includes("ensureKassaServiceWorkerRegistration"), "explicit kassa SW");
assert(client.includes("/kassa/sw.js"), "kassa sw url");
assert(client.includes("getRegistration(KASSA_SW_SCOPE)"), "scope-bound registration");
assert(!client.includes("navigator.serviceWorker.ready"), "no generic ready (guest race)");
assert(client.includes("getKassaPushStatus"), "status before claiming enabled");
assert(client.includes("/api/kassa/push/status"), "server status check");

const statusRoute = read("src/app/api/kassa/push/status/route.ts");
assert(statusRoute.includes("requireKassaCashierRequest"), "status authz");
assert(statusRoute.includes("cashier_push_subscriptions"), "status reads subs");

assert(!server.includes("loadOwnerSubscriptions(admin"), "no owner fan-out");
assert(server.includes("loadActiveSubscriptions(admin"), "cashier fan-out intact");
assert(server.includes("owner_order_push_subscriptions"), "owner table helpers may remain");
assert(server.includes('kind: "cashier"') || server.includes('audience: "cashier"'), "cashier kind");

const mig88 = read("supabase/safe-migrations/88-owner-order-push.sql");
assert(mig88.includes("owner_order_push_subscriptions"), "mig 88 table");
assert(!mig88.includes("guest_order_push"), "mig 88 no guest");
assert(!mig88.includes("telegram_order_notification"), "mig 88 no telegram");

const ownerClient = read("src/lib/owner-push-client.ts");
assert(ownerClient.includes("/admin/sw.js"), "owner admin SW");
assert(ownerClient.includes('ADMIN_SW_URL = "/admin/sw.js"'), "owner registers admin SW only");
assert(ownerClient.includes("unsubscribeOwnerPush"), "owner can unsubscribe");
assert(!ownerClient.includes('register("/kassa/sw.js"'), "owner does not register kassa SW");
assert(!ownerClient.includes('register("/sw.js"'), "owner does not register guest SW");

const adminSw = read("public/admin/sw.js");
assert(!adminSw.includes("showNotification"), "admin SW silent on push");
assert(!adminSw.includes("nfcmenu-owner-order"), "admin SW no owner order tags");
assert(adminSw.includes("pushsubscriptionchange"), "admin SW clears leftover subs");
assert(!adminSw.includes("ВАШ ЗАКАЗ ГОТОВ"), "owner sw not guest copy");
assert(!adminSw.includes("venue_marketing"), "owner sw not marketing");

const optinFull = read("src/components/kassa-push-optin.tsx");
assert(optinFull.includes('setUi("hidden")'), "hide sheet when push active / after enable");
assert(optinFull.includes('setUi("broken")'), "broken subscription restore");
assert(optinFull.includes("Подписка"), "restore copy when subscription lost");
assert(!optinFull.includes("подтверждены на сервере"), "no persistent enabled card");
assert(!optinFull.includes("StaffSoundEnableButton"), "no in-app sound CTA");
assert(!optinFull.includes("staff-order-alert-sound"), "no sound import in opt-in");
assert(!optinFull.includes("unsubscribeKassaPush"), "no disable CTA in opt-in sheet");
assert(optinFull.includes("Не сейчас"), "dismiss CTA");
assert(optinFull.includes("dismissKassaPushPrompt"), "dismiss persists");

const gate = read("src/components/kassa-gate.tsx");
assert(gate.includes("unsubscribeKassaPush"), "logout removes sub");
assert(gate.includes("KassaPushOptIn"), "opt-in in ready");
assert(!gate.includes("headerExtra={<KassaPushOptIn"), "opt-in not static header card");

const ordersUi = read("src/components/kassa-orders.tsx");
assert(ordersUi.includes("highlightId"), "deep link highlight");
assert(!ordersUi.includes("playStaffOrderAlertSound"), "no in-app new-order sound");
assert(!ordersUi.includes("staff-order-alert-sound"), "no sound import in orders");
assert(ordersUi.includes("visibilitychange"), "refresh on wake/focus");
assert(ordersUi.includes("online"), "refresh on reconnect");
assert(ordersUi.includes("knownNewIdsRef"), "alert once per new id");
assert(ordersUi.includes("newOrderAlert"), "visual new-order alert");

assert(sw.includes("requireInteraction: true"), "push stays visible");
assert(sw.includes("vibrate"), "push vibrate");

const owner = read("src/lib/cashier-owner-server.ts");
assert(owner.includes("deleteAllKassaPushSubscriptionsForCashier"), "disable also deletes subs");

const fakeReq = new Request("http://localhost/api/internal/kassa-order-push", {
  method: "POST",
  headers: { Authorization: "Bearer wrong" },
});
assert(verifyKassaOrderPushCronSecret(fakeReq) === false, "wrong secret rejected without env");

// Scenario contracts (static)
assert(
  mig77.includes("unique (order_id)") && server.includes("loadActiveSubscriptions"),
  "one job + fan-out to all active cashiers of venue",
);
assert(
  server.includes("mark_cashier_order_push_reschedule") &&
    mig77.includes("status = 'pending'") &&
    server.includes("KASSA_PUSH_REMIND_INTERVAL_SEC"),
  "new order: first notify then +30s while still new",
);
assert(
  mig77.includes("orders_stop_cashier_push") && server.includes('!== "new"'),
  "accepted/cancelled: stop reminds (trigger + worker re-check)",
);
assert(
  mig77.includes("for update skip locked") && server.includes("reschedule_stale"),
  "parallel workers: claim lock + stale mark = no dup wave",
);
assert(
  server.includes("statusCode === 404 || statusCode === 410") &&
    server.includes('.delete()'),
  "410/404 deletes invalid subscription only",
);
assert(
  server.includes("mark_cashier_order_push_failed") && server.includes("MAX_JOB_ATTEMPTS"),
  "send errors use backoff, not infinite tight loop",
);

console.log("kassa-push.check: OK");
console.log(
  "Cron note: schedule /api/internal/kassa-order-push every 15–30s (≤ remind interval).",
);
