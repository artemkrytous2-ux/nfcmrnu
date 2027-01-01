/**
 * Contract: optimizer URLs are direct Supabase Storage; browser plain-img uses /sb.
 * Run: npx --yes tsx scripts/menu-photos-url.check.ts
 */
import { readFileSync } from "fs";
import { join } from "path";
import { menuPhotoBrowserUrl, menuPhotoUrl, toMenuPhotoBrowserUrl } from "../src/lib/photos";
import { SUPABASE_PROJECT_URL } from "../src/lib/supabase-url";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const key = "6ff1be4b-da3a-495f-aed5-97f0ff0a33ef/products/dish-1.jpg";
const optimized = menuPhotoUrl(key);
assert(optimized.startsWith(`${SUPABASE_PROJECT_URL}/storage/v1/object/public/menu-photos/`), "optimizer uses project host");
assert(!optimized.includes("nfcmenu.pro/sb"), "optimizer must not hairpin /sb");

const browser = menuPhotoBrowserUrl(key);
assert(browser.includes("/sb/storage/v1/object/public/menu-photos/"), "browser URL stays on /sb");

const fromProxy = menuPhotoUrl(
  "https://nfcmenu.pro/sb/storage/v1/object/public/menu-photos/6ff1be4b-da3a-495f-aed5-97f0ff0a33ef/products/dish-1.jpg",
);
assert(fromProxy.startsWith(`${SUPABASE_PROJECT_URL}/storage/v1/object/public/menu-photos/`), "rewrite /sb abs → direct");

const back = toMenuPhotoBrowserUrl(optimized);
assert(back.includes("/sb/storage/v1/object/public/menu-photos/"), "round-trip to browser proxy");

const dish = readFileSync(join(process.cwd(), "src/components/dish-photo.tsx"), "utf8");
assert(dish.includes("toMenuPhotoBrowserUrl"), "DishPhoto falls back to /sb img");

const fetchWrap = readFileSync(join(process.cwd(), "src/lib/supabase-fetch.ts"), "utf8");
assert(fetchWrap.includes("AbortSignal.timeout"), "supabase fetch aborts on timeout");
assert(fetchWrap.includes("SUPABASE_UPLOAD_FETCH_TIMEOUT_MS"), "uploads keep longer budget");

const client = readFileSync(join(process.cwd(), "src/lib/supabase.ts"), "utf8");
assert(client.includes("createSupabaseFetch"), "browser supabase uses timed fetch");
assert(client.includes("ensureSupabaseTransportProbe"), "transport probe on client create");

const nextConfig = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
assert(nextConfig.includes('source: "/sb/:path*"'), "/sb rewrite untouched");

console.log("menu-photos-url.check: OK");
