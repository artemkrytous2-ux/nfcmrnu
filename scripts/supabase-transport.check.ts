/**
 * Contract: single-client /sb↔direct transport probe (no dual auth clients, no mutation retry).
 * Run: npx --yes tsx scripts/supabase-transport.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  getSupabaseDirectUrl,
  getSupabaseProxyUrl,
  getSupabaseTransport,
  isGuestPublicMenuPath,
  rewriteSupabaseRequestUrl,
  SUPABASE_TRANSPORT_PROBE_MS,
  SUPABASE_TRANSPORT_PROBE_TTL_MS,
} from "../src/lib/supabase-transport";
import { SUPABASE_PROJECT_URL } from "../src/lib/supabase-url";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(SUPABASE_TRANSPORT_PROBE_MS <= 1500, "probe must stay short");
assert(SUPABASE_TRANSPORT_PROBE_TTL_MS >= 60 * 60 * 1000, "reuse probe for at least 1h");
assert(getSupabaseDirectUrl() === SUPABASE_PROJECT_URL.replace(/\/$/, ""), "direct host");
assert(getSupabaseTransport() === "proxy", "default sticky transport is proxy");
assert(isGuestPublicMenuPath("/m/nfcmenu-demo"), "guest /m path detected");
assert(isGuestPublicMenuPath("/tg/m/nfcmenu-demo"), "guest /tg/m path detected");
assert(!isGuestPublicMenuPath("/admin"), "admin is not guest menu");
assert(!isGuestPublicMenuPath("/kassa"), "kassa is not guest menu");

const proxy = getSupabaseProxyUrl();
const restViaProxy = `${proxy}/rest/v1/businesses?select=id&limit=1`;
// Default proxy: no rewrite away from /sb
assert(rewriteSupabaseRequestUrl(restViaProxy) === restViaProxy, "proxy keeps /sb URL");

const transportSrc = readFileSync(join(process.cwd(), "src/lib/supabase-transport.ts"), "utf8");
assert(transportSrc.includes("directHit.ms < proxyHit.ms"), "prefer direct only when faster");
assert(transportSrc.includes("No automatic retry"), "documents no mutation retry");
assert(transportSrc.includes("isGuestPublicMenuPath"), "guest paths skip dual probe");
assert(transportSrc.includes("SUPABASE_TRANSPORT_PROBE_TTL_MS"), "TTL reuse of probe");
assert(transportSrc.includes("nfcmenu.pro"), "documents site-host outage limit");
assert(!transportSrc.includes("createClient"), "transport must not create Supabase clients");

const photos = readFileSync(join(process.cwd(), "src/lib/photos.ts"), "utf8");
assert(photos.includes("SUPABASE_PROJECT_URL"), "photo optimizer URLs stay on direct host");
assert(!photos.includes("menuPhotosPublicBase"), "no revert to /sb-only menuPhotoUrl base");

const fetchSrc = readFileSync(join(process.cwd(), "src/lib/supabase-fetch.ts"), "utf8");
assert(fetchSrc.includes("rewriteSupabaseRequestUrl"), "fetch rewrites origin");
assert(fetchSrc.includes("Never auto-retries"), "fetch forbids dual-transport retry");
assert(fetchSrc.includes("ensureSupabaseTransportProbe"), "fetch kicks probe");

const owner = readFileSync(join(process.cwd(), "src/lib/supabase.ts"), "utf8");
assert((owner.match(/createClient\(/g) || []).length === 2, "owner+public only two createClient calls");
assert(owner.includes("ensureSupabaseTransportProbe"), "owner kicks probe");
assert(!owner.includes("createClient(getSupabaseDirectUrl"), "no second direct-only owner client");

const kassa = readFileSync(join(process.cwd(), "src/lib/kassa-supabase.ts"), "utf8");
assert((kassa.match(/createClient\(/g) || []).length === 1, "single kassa client");
assert(kassa.includes("ensureSupabaseTransportProbe"), "kassa kicks probe");

const nextConfig = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
assert(nextConfig.includes('source: "/sb/:path*"'), "/sb rewrite remains");

const orderCart = readFileSync(join(process.cwd(), "src/components/order-cart.tsx"), "utf8");
assert(orderCart.includes("idempotencyKey"), "guest orders keep idempotency");

console.log("supabase-transport.check: OK");
