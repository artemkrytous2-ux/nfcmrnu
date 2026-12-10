/**
 * Local contract checks for owner KASSA cashiers (Stage B).
 * Does not call Supabase, DB, or production.
 *
 * Run: npx --yes tsx scripts/cashier-owner.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  CASHIER_INVITE_TTL_MS,
  cashierInviteUrl,
  createCashierInviteTokenMaterial,
  normalizeCashierDisplayName,
  normalizeCashierLogin,
} from "../src/lib/cashier-auth";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const login = normalizeCashierLogin("  Kasir_1 ");
assert(login.ok && login.login === "kasir_1", "login normalize");

const name = normalizeCashierDisplayName("  Анна ");
assert(name.ok && name.displayName === "Анна", "display name");

const material = createCashierInviteTokenMaterial();
const url = cashierInviteUrl(material.raw);
assert(url.includes("/kassa/invite/"), "invite url path");
assert(!url.includes("kassa.nfcmenu.pro"), "no subdomain invite host");
assert(!url.includes(material.tokenHash), "hash not in url");
assert(CASHIER_INVITE_TTL_MS === 48 * 60 * 60 * 1000, "48h ttl");

const root = process.cwd();
const serverLib = readFileSync(join(root, "src/lib/cashier-owner-server.ts"), "utf8");
const listRoute = readFileSync(join(root, "src/app/api/owner/cashiers/route.ts"), "utf8");
const inviteRoute = readFileSync(join(root, "src/app/api/owner/cashiers/invites/route.ts"), "utf8");
const disableRoute = readFileSync(
  join(root, "src/app/api/owner/cashiers/[cashierId]/disable/route.ts"),
  "utf8",
);
const enableRoute = readFileSync(
  join(root, "src/app/api/owner/cashiers/[cashierId]/enable/route.ts"),
  "utf8",
);
const ui = readFileSync(join(root, "src/components/owner-kassa-cashiers.tsx"), "utf8");
const lazy = readFileSync(join(root, "src/components/owner-admin-lazy.tsx"), "utf8");
const adminPanel = readFileSync(join(root, "src/components/admin-panel.tsx"), "utf8");
const migration = readFileSync(
  join(root, "supabase/safe-migrations/75-cashier-accounts-and-invites.sql"),
  "utf8",
);

assert(listRoute.includes("loadOwnBusiness"), "list uses loadOwnBusiness");
assert(listRoute.includes("requireUserRequest"), "list uses requireUserRequest");
assert(!listRoute.includes("body.business_id") && !listRoute.includes("businessId"), "list no client businessId trust");
assert(listRoute.includes("listOwnerCashiers") && listRoute.includes("listOwnerCashierInvites"), "list helpers");

assert(inviteRoute.includes("loadOwnBusiness"), "invite uses loadOwnBusiness");
assert(inviteRoute.includes("createServiceRoleClient"), "invite service role server-only");
assert(inviteRoute.includes("createOwnerCashierInvite"), "invite helper");
assert(inviteRoute.includes("inviteUrl"), "returns inviteUrl once");

assert(disableRoute.includes("owner_disable_cashier") || disableRoute.includes("disableOwnerCashier"), "disable path");
assert(enableRoute.includes("owner_enable_cashier") || enableRoute.includes("enableOwnerCashier"), "enable path");
assert(disableRoute.includes("loadOwnBusiness") && enableRoute.includes("loadOwnBusiness"), "disable/enable venue scope");

assert(serverLib.includes("delete()"), "expired invite cleanup");
assert(serverLib.includes("consumed_at"), "open invite check");
assert(serverLib.includes("ban_duration"), "session revoke via ban");
assert(serverLib.includes("owner_disable_cashier"), "disable RPC name");
assert(serverLib.includes("owner_enable_cashier"), "enable RPC name");
assert(!/console\.(log|info|debug|warn|error)\s*\([^)]*raw/i.test(serverLib), "no raw token logs");
assert(!/console\.(log|info|debug|warn|error)\s*\([^)]*tokenHash/i.test(serverLib), "no hash logs");

assert(migration.includes("owner_disable_cashier"), "migration has disable RPC");
assert(migration.includes("owner_enable_cashier"), "migration has enable RPC");
assert(migration.includes("assert_active_cashier_account"), "migration has assert RPC");

assert(ui.includes("Действующие кассиры"), "UI active cashiers list");
assert(ui.includes("Код заведения"), "UI venue code on create card");
assert(ui.includes("Пароль кассир придумает самостоятельно"), "UI password self-set copy");
assert(ui.includes("48 часов") || ui.includes("48"), "UI mentions TTL");
assert(ui.includes("generateMarketingQr"), "reuses existing QR helper");
assert(ui.includes("row.active"), "UI filters active cashiers");
assert(!ui.includes("enableCashier"), "UI no re-enable disabled cashiers");
assert(!ui.includes("createServiceRoleClient"), "UI has no service role");
assert(!ui.includes("cashier-owner-server"), "UI does not import server invite lib");
assert(!ui.includes("SUPABASE_SERVICE_ROLE"), "UI no service role env");
assert(!ui.includes("token_hash"), "UI no token_hash");
assert(!ui.includes("auth_user_id"), "UI no auth_user_id");
assert(!ui.includes("users.nfcmenu.internal"), "UI no synthetic email");
assert(ui.includes("window.confirm"), "confirm dangerous actions");

const notificationsUi = readFileSync(join(root, "src/components/owner-notifications.tsx"), "utf8");
assert(notificationsUi.includes("Уведомления"), "notifications section title");
assert(notificationsUi.includes("двум каналам"), "dual-channel hint");
assert(notificationsUi.includes("OwnerTelegramNotifications"), "telegram channel nested");
assert(notificationsUi.includes("OwnerKassaCashiers"), "kassa channel nested");

assert(lazy.includes("LazyOwnerNotifications"), "lazy notifications export");
assert(adminPanel.includes("LazyOwnerNotifications"), "wired into admin panel");
assert(!adminPanel.includes("LazyOwnerKassaCashiers"), "standalone kassa section removed");
assert(!adminPanel.includes("LazyOwnerTelegramNotifications"), "standalone telegram section removed");

assert(inviteRoute.includes("venueSlug"), "invite API returns venueSlug");

console.log("cashier-owner.check: OK");
