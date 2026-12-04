/**
 * Local checks for Telegram cashier invites (migration 69 contract).
 * Does not call Telegram, DB, or production.
 *
 * Run: npx --yes tsx scripts/telegram-cashier-invites.check.ts
 */
import {
  TELEGRAM_LINK_TTL_MS,
  createTelegramLinkTokenMaterial,
  hashTelegramStartPayload,
  isTelegramLinkStartPayload,
  normalizeTelegramLinkKind,
  telegramLinkDeepLink,
} from "../src/lib/telegram-bot-link";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const kindOwner = normalizeTelegramLinkKind(undefined);
assert(kindOwner.ok && kindOwner.kind === "owner", "default kind must be owner");

const kindCashier = normalizeTelegramLinkKind("cashier");
assert(kindCashier.ok && kindCashier.kind === "cashier", "cashier kind");

const kindBad = normalizeTelegramLinkKind("admin");
assert(!kindBad.ok, "unknown kind rejected");

const kindOwnerBody = normalizeTelegramLinkKind("owner");
assert(kindOwnerBody.ok && kindOwnerBody.kind === "owner", "owner kind");

const material = createTelegramLinkTokenMaterial();
assert(isTelegramLinkStartPayload(material.raw), "payload shape");
assert(/^[0-9a-f]{64}$/.test(material.tokenHash), "hash hex");
assert(material.tokenHash === hashTelegramStartPayload(material.raw), "hash matches");
assert(!material.raw.includes(material.tokenHash), "raw is not hash");

const ttl = material.expiresAt.getTime() - Date.now();
assert(ttl > 0, "expires in future");
assert(ttl <= TELEGRAM_LINK_TTL_MS, "TTL ≤ 20 minutes");
assert(ttl >= TELEGRAM_LINK_TTL_MS - 5_000, "TTL roughly 20 minutes");

const deep = telegramLinkDeepLink(material.raw);
assert(deep.startsWith("https://t.me/"), "deep link host");
assert(deep.includes(`start=${material.raw}`), "start payload in link");
assert(!deep.toLowerCase().includes("token_hash"), "no hash in link");

const twentyMin = 20 * 60 * 1000;
assert(TELEGRAM_LINK_TTL_MS === twentyMin, "TTL constant is exactly 20 minutes");

console.log("telegram-cashier-invites.check: OK");
