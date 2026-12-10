/**
 * Local contract checks for Auth cashiers / migration 75.
 * Does not call Supabase, DB, or production.
 *
 * Run: npx --yes tsx scripts/cashier-accounts.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  CASHIER_AUTH_EMAIL_DOMAIN,
  CASHIER_AUTH_ROLE,
  CASHIER_DISPLAY_NAME_MAX,
  CASHIER_INVITE_ACTIVATION_ORDER,
  CASHIER_INVITE_TTL_MS,
  CASHIER_LOGIN_MAX,
  CASHIER_LOGIN_MIN,
  KASSA_INVITE_PATH_PREFIX,
  KASSA_ORIGIN,
  cashierAuthMetadata,
  cashierInviteUrl,
  cashierSyntheticEmail,
  createCashierInviteTokenMaterial,
  hashCashierInviteToken,
  isCashierInviteRawToken,
  isCashierSyntheticEmail,
  normalizeCashierDisplayName,
  normalizeCashierLogin,
} from "../src/lib/cashier-auth";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const businessA = "11111111-1111-4111-8111-111111111111";
const businessB = "22222222-2222-4222-8222-222222222222";

const loginOk = normalizeCashierLogin("  Cash.ier_1 ");
assert(loginOk.ok && loginOk.login === "cash.ier_1", "login normalize");

assert(!normalizeCashierLogin("ab").ok, "login too short");
assert(!normalizeCashierLogin("a".repeat(CASHIER_LOGIN_MAX + 1)).ok, "login too long");
assert(!normalizeCashierLogin("Bad Login").ok, "login spaces rejected");
assert(!normalizeCashierLogin("UPPER!").ok, "login charset");
assert(normalizeCashierLogin("a".repeat(CASHIER_LOGIN_MIN)).ok, "login min length");

const nameOk = normalizeCashierDisplayName("  Касса 1 ");
assert(nameOk.ok && nameOk.displayName === "Касса 1", "display name trim");
assert(normalizeCashierDisplayName("").ok, "empty display name");
assert(!normalizeCashierDisplayName("x".repeat(CASHIER_DISPLAY_NAME_MAX + 1)).ok, "display too long");

const emailA1 = cashierSyntheticEmail(businessA, "alice");
const emailA1b = cashierSyntheticEmail(businessA, "Alice");
const emailA2 = cashierSyntheticEmail(businessA, "bob");
const emailB1 = cashierSyntheticEmail(businessB, "alice");

assert(emailA1 === emailA1b, "email deterministic + login normalize");
assert(emailA1 !== emailA2, "email differs by login");
assert(emailA1 !== emailB1, "email differs by business");
assert(isCashierSyntheticEmail(emailA1), "synthetic shape");
assert(emailA1.endsWith(`@${CASHIER_AUTH_EMAIL_DOMAIN}`), "synthetic domain");
assert(!emailA1.includes(businessA), "email does not embed raw uuid (hash only)");
assert(emailA1.length <= 64 + 1 + CASHIER_AUTH_EMAIL_DOMAIN.length, "email length sane");

let threw = false;
try {
  cashierSyntheticEmail("not-a-uuid", "alice");
} catch {
  threw = true;
}
assert(threw, "invalid businessId rejected");

const material = createCashierInviteTokenMaterial();
assert(isCashierInviteRawToken(material.raw), "raw token shape");
assert(/^[0-9a-f]{64}$/.test(material.tokenHash), "hash hex");
assert(material.tokenHash === hashCashierInviteToken(material.raw), "hash matches");
assert(!material.raw.includes(material.tokenHash), "raw is not hash");

const ttl = material.expiresAt.getTime() - Date.now();
assert(ttl > 0, "expires in future");
assert(ttl <= CASHIER_INVITE_TTL_MS, "TTL ≤ 48h");
assert(ttl >= CASHIER_INVITE_TTL_MS - 10_000, "TTL roughly 48h");

const fortyEightHours = 48 * 60 * 60 * 1000;
assert(CASHIER_INVITE_TTL_MS === fortyEightHours, "TTL constant is exactly 48 hours");

const url = cashierInviteUrl(material.raw);
assert(KASSA_ORIGIN === "https://nfcmenu.pro", "site origin");
assert(KASSA_INVITE_PATH_PREFIX === "/kassa/invite", "invite path prefix");
assert(url === `${KASSA_ORIGIN}/kassa/invite/${material.raw}`, "invite URL shape");
assert(url.startsWith(`${KASSA_ORIGIN}${KASSA_INVITE_PATH_PREFIX}/`), "invite URL origin+path");
assert(url.endsWith(material.raw), "raw in URL");
assert(!url.toLowerCase().includes("token_hash"), "no hash in URL");
assert(!url.includes(material.tokenHash), "hash not in URL");
assert(!url.includes("kassa.nfcmenu.pro"), "no subdomain invite host");

const meta = cashierAuthMetadata();
assert(meta.nfcmenu_role === CASHIER_AUTH_ROLE, "auth metadata role");
assert(CASHIER_AUTH_ROLE === "cashier", "role literal");

assert(
  CASHIER_INVITE_ACTIVATION_ORDER.join(">") ===
    "peek_or_validate_invite>create_or_reuse_auth_user_with_cashier_role>consume_cashier_invite>on_consume_failure_delete_orphaned_auth_user",
  "activation order contract",
);

const migrationPath = join(
  process.cwd(),
  "supabase",
  "safe-migrations",
  "75-cashier-accounts-and-invites.sql",
);
const sql = readFileSync(migrationPath, "utf8");

assert(sql.includes("create table if not exists public.cashier_accounts"), "SQL accounts table");
assert(sql.includes("create table if not exists public.cashier_invites"), "SQL invites table");
assert(sql.includes("assert_active_cashier_account"), "SQL assert RPC");
assert(sql.includes("get_my_cashier_context"), "SQL context RPC");
assert(sql.includes("consume_cashier_invite"), "SQL consume RPC");
assert(sql.includes("owner_disable_cashier"), "SQL disable RPC");
assert(sql.includes("owner_enable_cashier"), "SQL enable RPC");
assert(sql.includes("interval '48 hours'"), "SQL 48h TTL");
assert(sql.includes("token_hash ~ '^[0-9a-f]{64}$'"), "SQL hash format");
assert(sql.includes("nfcmenu_role"), "SQL role claim check");
assert(sql.includes("set search_path = pg_catalog, public"), "SQL search_path");
assert(
  sql.includes("grant execute on function public.consume_cashier_invite(text, uuid)") &&
    sql.includes("to service_role"),
  "SQL consume grant service_role",
);
assert(
  sql.includes("revoke all on function public.consume_cashier_invite(text, uuid)") &&
    sql.includes("from public, anon, authenticated"),
  "SQL consume revoke clients",
);
assert(sql.includes("cashier_accounts_protect_immutable_columns"), "SQL immutable trigger");
assert(
  !sql.toLowerCase().includes("business_notification_recipients"),
  "SQL must not touch Telegram recipients",
);
assert(!sql.toLowerCase().includes("business_bot_link_tokens"), "SQL must not touch bot link tokens");
assert(!/alter table\s+public\.orders\b/i.test(sql), "SQL must not ALTER orders");
assert(!/alter table\s+public\.order_items\b/i.test(sql), "SQL must not ALTER order_items");
assert(!/create table\s+if\s+not\s+exists\s+public\.orders\b/i.test(sql), "SQL must not create orders");
assert(
  !/create table\s+if\s+not\s+exists\s+public\.order_items\b/i.test(sql),
  "SQL must not create order_items",
);
assert(sql.includes("НЕ создаёт и НЕ меняет orders"), "SQL header states shared-orders invariant");

console.log("cashier-accounts.check: OK");
