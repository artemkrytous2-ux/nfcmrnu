/**
 * Local contract checks for KASSA PWA + persistent auth (path-based on nfcmenu.pro).
 * Does not call Supabase, DB, or production.
 *
 * Run: npx --yes tsx scripts/cashier-kassa-pwa.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  KASSA_APP_BASE_PATH,
  isKassaAppPath,
  isKassaHostname,
  kassaAppHomePath,
} from "../src/lib/kassa-host";
import { KASSA_STORAGE_KEY } from "../src/lib/kassa-supabase";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(KASSA_APP_BASE_PATH === "/kassa", "base path");
assert(isKassaAppPath("/kassa"), "path /kassa");
assert(isKassaAppPath("/kassa/"), "path /kassa/");
assert(isKassaAppPath("/kassa/invite/x"), "path invite");
assert(!isKassaAppPath("/"), "root not kassa");
assert(!isKassaAppPath("/admin"), "admin not kassa");
assert(!isKassaHostname("kassa.nfcmenu.pro"), "subdomain hosting retired");
assert(!isKassaHostname("nfcmenu.pro"), "main host not special-cased");
assert(KASSA_STORAGE_KEY === "nfcmenu-kassa-auth", "storage key");
assert(kassaAppHomePath() === "/kassa", "home path");

const root = process.cwd();
const sw = readFileSync(join(root, "public/kassa/sw.js"), "utf8");
const guestSw = readFileSync(join(root, "public/sw.js"), "utf8");
const gate = readFileSync(join(root, "src/components/kassa-gate.tsx"), "utf8");
const loginApi = readFileSync(join(root, "src/app/api/kassa/login/route.ts"), "utf8");
const sessionApi = readFileSync(join(root, "src/app/api/kassa/session/route.ts"), "utf8");
const loginLib = readFileSync(join(root, "src/lib/cashier-login-server.ts"), "utf8");
const inviteUi = readFileSync(join(root, "src/components/kassa-invite-activate.tsx"), "utf8");
const pwaReg = readFileSync(join(root, "src/components/pwa-register.tsx"), "utf8");
const kassaReg = readFileSync(join(root, "src/components/kassa-pwa-register.tsx"), "utf8");
const middleware = readFileSync(join(root, "src/middleware.ts"), "utf8");
const manifest = readFileSync(join(root, "src/app/kassa/manifest.webmanifest/route.ts"), "utf8");
const nextConfig = readFileSync(join(root, "next.config.ts"), "utf8");
const invitePage = readFileSync(join(root, "src/app/kassa/invite/[token]/page.tsx"), "utf8");

assert(sw.includes("nfcmenu-kassa-static-v2"), "kassa cache namespace");
assert(sw.includes('pathname.startsWith("/api/")'), "sw skips api");
assert(sw.includes('scope `/kassa/`') || sw.includes("/kassa/"), "sw scoped to kassa");
assert(!sw.includes("nfcmenu-static-v1") || sw.includes("nfcmenu-kassa"), "separate from guest cache name");
assert(guestSw.includes("nfcmenu-static-v1"), "guest sw untouched cache");
assert(!guestSw.includes("nfcmenu-kassa"), "guest sw not kassa");

assert(manifest.includes("NFCMENU КАССА"), "manifest name");
assert(manifest.includes('start_url: "/kassa/"'), "manifest start_url");
assert(manifest.includes('scope: "/kassa/"'), "manifest scope");

assert(gate.includes("getKassaSupabase"), "gate uses kassa client");
assert(gate.includes("/api/kassa/session"), "gate probes session");
assert(gate.includes("/api/kassa/login"), "gate login");
assert(gate.includes("signOut"), "gate logout");
assert(gate.includes("Выйти"), "logout button");
assert(!gate.includes("createServiceRoleClient"), "gate no service role");
assert(!gate.includes("SUPABASE_SERVICE_ROLE"), "gate no service role env");

assert(sessionApi.includes("assertActiveCashierAccount"), "session assert");
assert(sessionApi.includes("requireUserRequest"), "session bearer");
assert(loginApi.includes("loginCashierWithSlug"), "login helper");
assert(loginLib.includes("Неверный логин или пароль"), "generic login error");
assert(loginLib.includes("cashierSyntheticEmail"), "synthetic email server-side");
assert(loginLib.includes("assertActiveCashierAccount"), "login assert after sign-in");
assert(!loginLib.includes("console.log"), "no casual logs in login lib");

assert(inviteUi.includes("Перейти ко входу"), "activation without session → login CTA");
assert(inviteUi.includes("Повторно использовать эту ссылку приглашения не нужно"), "no re-invite");
assert(inviteUi.includes("sessionSaved"), "sessionSaved branch");
assert(invitePage.includes("export const instant = false"), "invite instant=false");

assert(pwaReg.includes("isKassaAppPath"), "guest SW skips /kassa paths");
assert(kassaReg.includes("/kassa/sw.js"), "kassa registers own SW");
assert(kassaReg.includes('"/kassa/"') || kassaReg.includes("SW_SCOPE = \"/kassa/\""), "kassa SW scope");
assert(!middleware.includes("isKassaHostname"), "no subdomain rewrite in middleware");
assert(!middleware.includes('url.pathname = "/kassa"'), "no / → /kassa rewrite");
assert(nextConfig.includes("/kassa/sw.js"), "kassa sw cache headers");
assert(!nextConfig.includes("/kassa-sw.js"), "legacy root sw header removed");

console.log("cashier-kassa-pwa.check: OK");
