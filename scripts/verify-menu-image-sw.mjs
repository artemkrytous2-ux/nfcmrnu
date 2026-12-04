/**
 * Local verification for public/sw.js menu-image caching helpers.
 * Run: node scripts/verify-menu-image-sw.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "public", "sw.js"), "utf8");

const start = source.indexOf("function isMenuPhotoImageRequest");
const end = source.indexOf("function isDefaultPwaIcon");
assert.ok(start >= 0 && end > start, "helper block not found");

const prelude = `
function hasCredentialHeaders(request) {
  return request.headers.has("authorization") || request.headers.has("cookie");
}
function isNextImageOptimizer(pathname) {
  return pathname === "/_next/image";
}
`;

const storeStart = source.indexOf("function canStore(request, response)");
const storeEnd = source.indexOf("async function cacheFirstMenuImage");
assert.ok(storeStart >= 0 && storeEnd > storeStart, "canStore helpers not found");

const sandbox = { URL, console };
vm.createContext(sandbox);
vm.runInContext(
  `${prelude}\n${source.slice(start, end)}\n${source.slice(storeStart, storeEnd)}\n`,
  sandbox,
);

function headers(map) {
  const normalized = Object.fromEntries(
    Object.entries(map).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    has: (key) => Object.prototype.hasOwnProperty.call(normalized, key.toLowerCase()),
    get: (key) => normalized[key.toLowerCase()] ?? null,
  };
}

const menuSrc = "https://nfcmenu.pro/sb/storage/v1/object/public/menu-photos/biz/products/a-123.jpg";
const w384 = new URL(`https://nfcmenu.pro/_next/image?url=${encodeURIComponent(menuSrc)}&w=384&q=75`);
const w640 = new URL(`https://nfcmenu.pro/_next/image?url=${encodeURIComponent(menuSrc)}&w=640&q=75`);
const q90 = new URL(`https://nfcmenu.pro/_next/image?url=${encodeURIComponent(menuSrc)}&w=384&q=90`);
const foreign = new URL(
  `https://nfcmenu.pro/_next/image?url=${encodeURIComponent("https://cdn.example/x.jpg")}&w=384&q=75`,
);
const missingQ = new URL(`https://nfcmenu.pro/_next/image?url=${encodeURIComponent(menuSrc)}&w=384`);

assert.equal(sandbox.isMenuPhotoImageRequest(w384), true);
assert.equal(sandbox.isMenuPhotoImageRequest(w640), true);
assert.equal(sandbox.isMenuPhotoImageRequest(q90), true);
assert.equal(sandbox.isMenuPhotoImageRequest(foreign), false);
assert.equal(sandbox.isMenuPhotoImageRequest(missingQ), false);
assert.equal(sandbox.isMenuPhotosPublicUrl("/sb/storage/v1/object/public/menu-photos/x/y.jpg"), true);
assert.equal(sandbox.isMenuPhotosPublicUrl("/sb/storage/v1/object/public/menu-photos/../secret"), false);
assert.notEqual(w384.href, w640.href);
assert.notEqual(w384.href, q90.href);

const req = { headers: headers({}) };
assert.equal(
  sandbox.canStoreMenuImage(req, {
    ok: true,
    type: "basic",
    headers: headers({ "content-type": "image/avif", "content-length": "6387" }),
  }),
  true,
);
assert.equal(
  sandbox.canStoreMenuImage(req, {
    ok: false,
    type: "basic",
    headers: headers({ "content-type": "image/avif", "content-length": "10" }),
  }),
  false,
);
assert.equal(
  sandbox.canStoreMenuImage(req, {
    ok: true,
    type: "basic",
    headers: headers({ "content-type": "image/avif", "content-length": "0" }),
  }),
  false,
);
assert.equal(
  sandbox.canStoreMenuImage(req, {
    ok: true,
    type: "basic",
    headers: headers({ "content-type": "text/html", "content-length": "100" }),
  }),
  false,
);

assert.match(source, /nfcmenu-menu-images-v1/);
assert.match(source, /MENU_IMAGE_CACHE_MAX_ENTRIES = 80/);
assert.match(source, /CURRENT_CACHES = new Set\(\[[\s\S]*MENU_IMAGE_CACHE/);
assert.match(source, /cacheFirstMenuImage/);
assert.match(source, /trimCache/);

console.log("verify-menu-image-sw: all checks passed");
