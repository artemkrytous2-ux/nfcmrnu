/**
 * Local contract checks for cashier invite activation (Stage C).
 * Does not call Supabase, DB, or production.
 *
 * Run: npx --yes tsx scripts/cashier-activate.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  CASHIER_INVITE_ACTIVATION_ORDER,
  cashierAuthMetadata,
  cashierSyntheticEmail,
  createCashierInviteTokenMaterial,
  hashCashierInviteToken,
  isCashierInviteRawToken,
} from "../src/lib/cashier-auth";
import {
  CASHIER_PASSWORD_MAX,
  CASHIER_PASSWORD_MIN,
  validateCashierPassword,
} from "../src/lib/cashier-activate-server";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(validateCashierPassword("short").ok === false, "short password rejected");
assert(validateCashierPassword("a".repeat(CASHIER_PASSWORD_MIN)).ok, "min password ok");
assert(validateCashierPassword("a".repeat(CASHIER_PASSWORD_MAX + 1)).ok === false, "long password rejected");
assert(CASHIER_PASSWORD_MIN === 8 && CASHIER_PASSWORD_MAX === 72, "password bounds");

const material = createCashierInviteTokenMaterial();
assert(isCashierInviteRawToken(material.raw), "raw token");
assert(hashCashierInviteToken(material.raw) === material.tokenHash, "hash");

const meta = cashierAuthMetadata();
assert(meta.nfcmenu_role === "cashier", "role metadata");

const email = cashierSyntheticEmail("11111111-1111-4111-8111-111111111111", "kasir1");
assert(email.includes("@users.nfcmenu.internal"), "synthetic domain");

assert(
  CASHIER_INVITE_ACTIVATION_ORDER.includes("consume_cashier_invite"),
  "activation order includes consume",
);
assert(
  CASHIER_INVITE_ACTIVATION_ORDER.includes("on_consume_failure_delete_orphaned_auth_user"),
  "activation order includes cleanup",
);

const root = process.cwd();
const activateLib = readFileSync(join(root, "src/lib/cashier-activate-server.ts"), "utf8");
const peekRoute = readFileSync(join(root, "src/app/api/kassa/invites/[token]/route.ts"), "utf8");
const activateRoute = readFileSync(
  join(root, "src/app/api/kassa/invites/[token]/activate/route.ts"),
  "utf8",
);
const ui = readFileSync(join(root, "src/components/kassa-invite-activate.tsx"), "utf8");
const page = readFileSync(join(root, "src/app/kassa/invite/[token]/page.tsx"), "utf8");
const legacyPage = readFileSync(join(root, "src/app/invite/[token]/page.tsx"), "utf8");
assert(legacyPage.includes("/kassa/invite/"), "legacy invite redirects to /kassa/invite");
assert(page.includes("export const instant = false"), "invite instant=false");
const kassaClient = readFileSync(join(root, "src/lib/kassa-supabase.ts"), "utf8");
const migration = readFileSync(
  join(root, "supabase/safe-migrations/75-cashier-accounts-and-invites.sql"),
  "utf8",
);

assert(activateLib.includes("consume_cashier_invite"), "calls consume RPC");
assert(activateLib.includes("p_token_hash") && activateLib.includes("p_auth_user_id"), "RPC arg names");
assert(activateLib.includes("deleteUser"), "cleanup orphan Auth user");
assert(activateLib.includes("createUser"), "createUser on server");
assert(activateLib.includes("signInWithPassword"), "session via sign-in");
assert(activateLib.includes("cashierSyntheticEmail"), "deterministic email");
assert(activateLib.includes("cashierAuthMetadata"), "app_metadata cashier");
assert(!/console\.(log|info|debug|warn|error)\s*\([^)]*password/i.test(activateLib), "no password logs");
assert(!/console\.(log|info|debug|warn|error)\s*\([^)]*raw/i.test(activateLib), "no raw token logs");

assert(peekRoute.includes("peekCashierInvite"), "peek route");
assert(peekRoute.includes("createServiceRoleClient"), "peek service role server");
assert(
  !peekRoute.includes("inviteUrl") && !peekRoute.includes("access_token"),
  "peek does not return secrets",
);
assert(activateRoute.includes("activateCashierInvite"), "activate route");
assert(activateRoute.includes("passwordConfirm"), "confirm password");
assert(activateRoute.includes("createServiceRoleClient"), "activate service role server");

assert(ui.includes("getKassaSupabase"), "UI uses kassa client");
assert(ui.includes("setSession"), "UI sets session");
assert(!ui.includes("createServiceRoleClient"), "UI no service role");
assert(!ui.includes("SUPABASE_SERVICE_ROLE"), "UI no service role env");
assert(!ui.includes("cashier-activate-server"), "UI no server activate lib");
assert(!ui.includes("users.nfcmenu.internal"), "UI no synthetic email");
assert(!ui.includes("token_hash"), "UI no token_hash");

assert(page.includes("KassaInviteActivate"), "page wires component");
assert(page.includes("isCashierInviteRawToken"), "page validates token shape");

assert(kassaClient.includes("nfcmenu-kassa-auth"), "separate storage key");
assert(kassaClient.includes("persistSession: true"), "persist session");
assert(kassaClient.includes("autoRefreshToken: true"), "auto refresh");

assert(migration.includes("consume_cashier_invite(text, uuid)"), "SQL consume signature");
assert(migration.includes("p_token_hash") && migration.includes("p_auth_user_id"), "SQL params");

console.log("cashier-activate.check: OK");
