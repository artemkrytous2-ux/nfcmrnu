import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ownedVenuePwaIconPath,
  planVenueTelegramBotProfile,
  venueTelegramBotDisplayName,
} from "../src/lib/venue-telegram-bot-profile";

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

assert(
  venueTelegramBotDisplayName("Кафе у дома", "Заведение") === "Кафе у дома",
  "custom PWA name is used for the bot",
);
assert(
  venueTelegramBotDisplayName("", "Кафе NFCMENU") === "Кафе NFCMENU",
  "empty PWA name falls back to the venue name",
);
assert(
  venueTelegramBotDisplayName("  ", "  ") === "Приложение",
  "missing name and venue fall back to the default app title",
);
assert(
  venueTelegramBotDisplayName("a".repeat(80), "Заведение") === "Заведение",
  "PWA names longer than 40 characters are ignored like the app settings",
);
assert(
  venueTelegramBotDisplayName("", "я".repeat(80)).length === 64,
  "Telegram bot name is cut to 64 characters",
);

const businessId = "11111111-1111-4111-8111-111111111111";
assert(
  ownedVenuePwaIconPath(businessId, `${businessId}/pwa-icon/icon-1.jpg`) === `${businessId}/pwa-icon/icon-1.jpg`,
  "owned PWA icon path is accepted",
);
assert(ownedVenuePwaIconPath(businessId, `${businessId}/banner/cover.jpg`) === null, "banner path is rejected");
assert(ownedVenuePwaIconPath(businessId, "other/pwa-icon/icon-1.jpg") === null, "foreign icon path is rejected");
assert(ownedVenuePwaIconPath(businessId, null) === null, "missing icon uses the default");

const planned = planVenueTelegramBotProfile({
  businessId,
  venueName: "Кафе NFCMENU",
  pwaName: "",
  pwaIconPath: null,
});
assert(planned.name === "Кафе NFCMENU", "bulk plan uses the venue name when PWA name is empty");
assert(planned.icon === "default", "bulk plan uses the default icon when none is stored");

const root = process.cwd();
const profile = readFileSync(join(root, "src/lib/venue-telegram-bot-profile.ts"), "utf8");
const bot = readFileSync(join(root, "src/lib/venue-telegram-bot.ts"), "utf8");
const ownerMenu = readFileSync(join(root, "src/lib/use-owner-menu.ts"), "utf8");
const staff = readFileSync(join(root, "src/lib/telegram-webhook.ts"), "utf8");
const bulk = readFileSync(join(root, "scripts/sync-venue-telegram-bot-profiles.ts"), "utf8");

assert(profile.includes('telegramJson(token, "setMyName"'), "sync uses official setMyName");
assert(profile.includes('"setMyProfilePhoto"'), "sync uses official setMyProfilePhoto");
assert(profile.includes('type: "static"'), "profile photo is a static JPG");
assert(bot.includes("syncVenueTelegramBotProfile"), "bot connect applies the venue app profile");
assert(ownerMenu.includes("notifyVenueTelegramBotProfileChanged"), "owner PWA saves trigger bot profile sync");
assert(!staff.includes("setMyName"), "staff bot name is not changed");
assert(!staff.includes("setMyProfilePhoto"), "staff bot photo is not changed");
assert(profile.includes("syncActiveVenueTelegramBotProfiles"), "bulk sync lives in the shared profile module");
assert(bulk.includes("--dry-run"), "bulk script supports dry-run");
assert(bulk.includes("--apply"), "bulk script requires an explicit apply flag");
assert(profile.includes('.eq("status", "active")'), "bulk sync lists only active guest bots");
assert(!profile.includes("TELEGRAM_BOT_TOKEN"), "profile sync does not use the staff bot token");
assert(!bulk.includes("TELEGRAM_BOT_TOKEN"), "bulk script does not use the staff bot token");
assert(!/console\.(log|error|info)\([^)]*token/i.test(bulk), "bulk script does not print tokens");

console.log("venue-telegram-bot-profile.check.ts ok");
