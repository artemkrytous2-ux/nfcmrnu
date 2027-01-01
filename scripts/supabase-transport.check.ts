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
  rewriteSupabaseRequestUrl,
  SUPABASE_TRANSPORT_PROBE_MS,
} from "../src/lib/supabase-transport";
import { SUPABASE_PROJECT_URL } from "../src/lib/supabase-url";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(SUPABASE_TRANSPORT_PROBE_MS <= 1500, "probe must stay short");
assert(getSupabaseDirectUrl() === SUPABASE_PROJECT_URL.replace(/\/$/, ""), "direct host");
assert(getSupabaseTransport() === "proxy", "default sticky transport is proxy");

const proxy = getSupabaseProxyUrl();
const restViaProxy = `${proxy}/rest/v1/businesses?select=id&limit=1`;
// Default proxy: no rewrite away from /sb
assert(rewriteSupabaseRequestUrl(restViaProxy) === restViaProxy, "proxy keeps /sb URL");

// Simulate direct sticky choice via session-less unit rewrite by temporarily
// patching through rewrite after forcing — we only test pure rewrite helper with
// known strings by reading source contracts below.

const transportSrc = readFileSync(join(process.cwd(), "src/lib/supabase-transport.ts"), "utf8");
assert(transportSrc.includes("directHit.ms < proxyHit.ms"), "prefer direct only when faster");
assert(transportSrc.includes("No automatic retry"), "documents no mutation retry");
assert(transportSrc.includes("nfcmenu.pro"), "documents site-host outage limit");
assert(!transportSrc.includes("createClient"), "transport must not create Supabase clients");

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
