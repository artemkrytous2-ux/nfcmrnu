/**
 * Local contract checks for KASSA orders API/UI (Stage E).
 * Does not call Supabase, DB, or production. Does not apply migrations.
 *
 * Run: npx --yes tsx scripts/kassa-orders.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  KASSA_ORDER_ACTIVE_STATUSES,
  KASSA_ORDER_ARCHIVE_STATUSES,
  KASSA_ORDERS_DEFAULT_LIMIT,
  KASSA_ORDERS_MAX_LIMIT,
  availableActionsForStatus,
  isKassaOrderAction,
  parseKassaOrdersFilter,
  parseKassaOrdersLimit,
  shortKassaOrderCode,
  statusesForKassaFilter,
} from "../src/lib/kassa-orders-server";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

// --- Pure helpers ---
assert(parseKassaOrdersFilter(null) === "new", "default filter new");
assert(parseKassaOrdersFilter("archive") === "archive", "archive filter");
assert(parseKassaOrdersFilter("accepted") === "accepted", "accepted filter");
assert(parseKassaOrdersFilter("done") === "done", "done filter");
assert(parseKassaOrdersFilter("active") === "active", "active alias");
assert(parseKassaOrdersFilter("weird") === "new", "unknown → new");
assert(statusesForKassaFilter("new").join(",") === "new", "statuses new");
assert(statusesForKassaFilter("accepted").join(",") === "accepted", "statuses accepted");
assert(statusesForKassaFilter("done").join(",") === "done", "statuses done");
assert(
  statusesForKassaFilter("archive").join(",") === "issued,cancelled",
  "statuses archive",
);
assert(parseKassaOrdersLimit(null) === KASSA_ORDERS_DEFAULT_LIMIT, "default limit");
assert(parseKassaOrdersLimit("999") === KASSA_ORDERS_MAX_LIMIT, "cap limit");
assert(parseKassaOrdersLimit("0") === KASSA_ORDERS_DEFAULT_LIMIT, "bad limit");

assert(
  shortKassaOrderCode("a1b2c3d4-e5f6-7890-abcd-ef1234567890") === "A1B2C3D4",
  "short code",
);

assert(JSON.stringify(availableActionsForStatus("new")) === '["accept"]', "actions new");
assert(
  JSON.stringify(availableActionsForStatus("accepted")) === '["mark_ready"]',
  "actions accepted",
);
assert(
  JSON.stringify(availableActionsForStatus("done")) === '["mark_issued"]',
  "actions done",
);
assert(availableActionsForStatus("issued").length === 0, "no actions issued");
assert(availableActionsForStatus("cancelled").length === 0, "no actions cancelled");

assert(isKassaOrderAction("accept"), "accept action");
assert(isKassaOrderAction("mark_ready"), "mark_ready action");
assert(isKassaOrderAction("mark_issued"), "mark_issued action");
assert(!isKassaOrderAction("confirm_payment"), "no confirm_payment");
assert(!isKassaOrderAction("cancel"), "no cancel");

assert(
  KASSA_ORDER_ACTIVE_STATUSES.join(",") === "new,accepted,done",
  "active statuses",
);
assert(
  KASSA_ORDER_ARCHIVE_STATUSES.join(",") === "issued,cancelled",
  "archive statuses",
);

// --- requireUserRequest is JWT-only (not owner-bound) ---
const userRequest = read("src/lib/user-request-server.ts");
assert(userRequest.includes("bearerToken"), "bearer JWT");
assert(userRequest.includes("auth.getUser"), "getUser");
assert(!userRequest.includes("current_business_id"), "no owner business helper");
assert(!userRequest.includes("owner_id"), "no owner_id check");
assert(!/from\(["']businesses["']\)/.test(userRequest), "no businesses lookup");

// --- Migration 76 Auth-RPC ---
const mig76 = read("supabase/safe-migrations/76-cashier-auth-order-actions.sql");
assert(mig76.includes("cashier_auth_accept_order"), "accept RPC");
assert(mig76.includes("cashier_auth_mark_order_ready"), "ready RPC");
assert(mig76.includes("cashier_auth_mark_order_issued"), "issued RPC");
assert(mig76.includes("assert_active_cashier_account"), "assert in RPC");
assert(mig76.includes("security definer"), "security definer");
assert(mig76.includes("set search_path = pg_catalog, public"), "fixed search_path");
assert(mig76.includes("and o.business_id = v_ctx.business_id"), "id+business lock");
assert(mig76.includes("for update"), "row lock");
assert(mig76.includes("grant execute") && mig76.includes("to authenticated"), "exec authenticated");
assert(mig76.includes("revoke all") && mig76.includes("from public, anon"), "revoke anon");
assert(!mig76.includes("p_channel"), "no telegram channel param");
assert(!mig76.includes("p_external_chat_id"), "no telegram chat param");
assert(!mig76.includes("assert_active_cashier_recipient"), "no telegram recipient assert");
assert(!mig76.includes("confirm_manual_transfer"), "no confirm_payment RPC");
assert(!mig76.includes("alter table public.orders"), "no orders DDL");
assert(!mig76.includes("alter table public.order_items"), "no order_items DDL");
assert(mig76.includes("replay"), "replay semantics");
assert(mig76.includes("status = 'new'"), "accept from new");
assert(mig76.includes("status = 'accepted'"), "ready from accepted");
assert(mig76.includes("status = 'done'"), "issued from done");

// Telegram RPCs must remain untouched by Stage E (separate files still exist).
const mig73 = read("supabase/safe-migrations/73-cashier-mark-order-issued.sql");
assert(mig73.includes("cashier_accept_order"), "telegram accept still present");
assert(mig73.includes("p_external_chat_id"), "telegram chat param intact");

const cashierActions = read("src/lib/cashier-actions.ts");
assert(cashierActions.includes("cashier_accept_order"), "telegram wrapper intact");
assert(!cashierActions.includes("cashier_auth_"), "telegram lib not wired to auth RPC");

// --- Server isolation helpers ---
const server = read("src/lib/kassa-orders-server.ts");
assert(server.includes("requireUserRequest"), "server uses requireUserRequest");
assert(server.includes("assertActiveCashierAccount"), "server asserts cashier");
assert(server.includes("createServiceRoleClient"), "list/detail via service role after assert");
assert(server.includes(".eq(\"business_id\", input.businessId)"), "business filter");
assert(server.includes(".eq(\"id\", orderId)"), "order id filter");
assert(server.includes("customer_phone"), "list/detail may load phone for tel:");
const listTypeBlock = server.slice(
  server.indexOf("export type KassaOrderListItem"),
  server.indexOf("export type KassaOrderItem"),
);
assert(listTypeBlock.includes("customerName"), "list type has name");
assert(listTypeBlock.includes("customerPhone"), "list type has phone for Call");
assert(listTypeBlock.includes("comment"), "list type has comment");
assert(listTypeBlock.includes("items:"), "list type has items preview");
assert(listTypeBlock.includes("For tel:"), "phone documented as Call-only");
const listMapper = server.slice(server.indexOf("function mapListRow"));
assert(listMapper.includes("customerName"), "list mapper has name");
assert(listMapper.includes("customerPhone"), "list mapper has phone for Call");
assert(listMapper.includes("comment"), "list mapper has comment");
assert(listMapper.includes("mapNestedOrderItems"), "list mapper loads items");
assert(server.includes("cashier_auth_accept_order"), "action → auth accept RPC");
assert(server.includes("cashier_auth_mark_order_ready"), "action → auth ready RPC");
assert(server.includes("cashier_auth_mark_order_issued"), "action → auth issued RPC");
assert(server.includes("status: 409"), "conflict 409");
assert(server.includes("status: 404"), "uniform 404");
assert(!server.includes("confirm_payment"), "no confirm_payment in server");

// Client business_id must be ignored in routes
const listRoute = read("src/app/api/kassa/orders/route.ts");
assert(listRoute.includes("requireKassaCashierRequest"), "list authz");
assert(listRoute.includes("access.context.businessId"), "list business from assert");
assert(listRoute.includes('url.searchParams.get("business_id")'), "explicit ignore business_id");
assert(listRoute.includes("parseKassaOrdersFilter"), "filter");
assert(!listRoute.includes("confirm_payment"), "list no confirm");

const detailRoute = read("src/app/api/kassa/orders/[orderId]/route.ts");
assert(detailRoute.includes("requireKassaCashierRequest"), "detail authz");
assert(detailRoute.includes("getKassaOrderDetail"), "detail helper");
assert(detailRoute.includes("access.context.businessId"), "detail business from assert");
assert(detailRoute.includes("not_found"), "detail 404 status");

const actionsRoute = read("src/app/api/kassa/orders/[orderId]/actions/route.ts");
assert(actionsRoute.includes("requireKassaCashierRequest"), "actions authz");
assert(actionsRoute.includes("runKassaOrderAction"), "actions helper");
assert(actionsRoute.includes("isKassaOrderAction"), "action allowlist");
assert(actionsRoute.includes("void record?.business_id"), "ignore body business_id");
assert(actionsRoute.includes("conflict"), "409 conflict mapping");
assert(actionsRoute.includes("notifyGuestOrderReady"), "guest ready push on mark_ready");
assert(actionsRoute.includes('action === "mark_ready"'), "push only for mark_ready");
assert(!actionsRoute.includes("confirm_payment"), "actions no confirm_payment");
assert(!actionsRoute.includes("cashier_accept_order"), "actions not telegram RPC");

// Disabled cashier path
assert(server.includes("cashierAssertDenied"), "disabled helper");
assert(server.includes('status: disabled ? "disabled"'), "disabled status");
assert(server.includes("403"), "disabled → 403");

// --- UI ---
const ordersUi = read("src/components/kassa-orders.tsx");
assert(ordersUi.includes("/api/kassa/orders"), "ui list endpoint");
assert(ordersUi.includes("/actions"), "ui actions endpoint");
assert(ordersUi.includes("filter=active"), "ui loads active via existing API");
assert(ordersUi.includes("filter=archive"), "ui loads archive via existing API");
assert(ordersUi.includes("Все заказы"), "all orders default filter");
assert(ordersUi.includes("Новые"), "new filter label");
assert(ordersUi.includes("Принятые"), "accepted filter");
assert(ordersUi.includes("Готовые"), "ready filter");
assert(ordersUi.includes("Выданные"), "issued filter label");
assert(ordersUi.includes('useState<FilterMode>("all")'), "default filter all");
assert(ordersUi.includes("Позвонить"), "call button");
assert(ordersUi.includes("tel:"), "tel href");
assert(ordersUi.includes("Комментарий"), "comment visible");
assert(ordersUi.includes("Принять заказ"), "accept on card");
assert(ordersUi.includes("Отметить готовым"), "ready action label");
assert(ordersUi.includes("Выдать заказ"), "issue action label");
assert(ordersUi.includes("POLL_MS"), "polling");
assert(ordersUi.includes("4000") || ordersUi.includes("3000") || ordersUi.includes("5000"), "poll 3–5s");
assert(ordersUi.includes("onDisabled"), "403 disabled hook");
assert(ordersUi.includes("onSessionInvalid"), "401 hook");
assert(ordersUi.includes("409"), "409 handling");
assert(ordersUi.includes("cache: \"no-store\""), "no-store fetches");
assert(!ordersUi.includes("Realtime"), "no Realtime promise");
assert(!ordersUi.includes("business_id"), "ui does not send business_id");
assert(!ordersUi.includes("confirm_payment"), "ui no confirm_payment");
assert(!ordersUi.includes("кассовая смена") && !ordersUi.includes("чек"), "no POS extras");

const gate = read("src/components/kassa-gate.tsx");
assert(gate.includes("KassaOrders"), "gate embeds orders");
assert(!gate.includes("Список заказов появится на следующем этапе"), "placeholder removed");

// --- Service Worker: no private API cache ---
const sw = read("public/kassa/sw.js");
assert(sw.includes('pathname.startsWith("/api/")'), "sw skips /api/");
assert(sw.includes("hasCredentialHeaders"), "sw skips auth headers");
assert(!sw.includes("nfcmenu-kassa-orders"), "no dedicated orders cache name");
assert(!sw.includes("/api/kassa"), "sw never names kassa api paths");
assert(sw.includes("/kassa"), "sw scoped to kassa paths");
const apiSkipIdx = sw.indexOf('pathname.startsWith("/api/")');
const networkIdx = sw.indexOf("networkOrOffline");
assert(apiSkipIdx >= 0 && networkIdx > apiSkipIdx, "api skip before network/offline");

// Isolation narrative encoded in contracts (static stand-ins for runtime A/B tests)
assert(
  server.includes('.eq("business_id", input.businessId)') &&
    server.includes('.eq("id", orderId)') &&
    detailRoute.includes("404"),
  "A≠B: foreign orderId → same 404 path",
);
assert(
  mig76.includes("and o.business_id = v_ctx.business_id") &&
    actionsRoute.includes("runKassaOrderAction"),
  "A≠B: mutate scoped by assert business_id",
);
assert(
  listRoute.includes("void url.searchParams.get(\"business_id\")") &&
    actionsRoute.includes("void record?.business_id"),
  "client business_id cannot steer authz",
);
assert(
  mig76.includes("нельзя принять заказ в статусе") &&
    mig76.includes("нельзя отметить готовым") &&
    mig76.includes("нельзя отметить выданным") &&
    server.includes("status: 409"),
  "invalid transition rejected → 409",
);
assert(
  mig76.includes("'replay', true") && server.includes("replay"),
  "replay does not force illegal transition",
);

console.log("kassa-orders.check: OK");
