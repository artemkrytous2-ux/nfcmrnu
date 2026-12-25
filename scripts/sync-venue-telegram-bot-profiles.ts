/**
 * One-time sync of active guest Telegram bot names and avatars
 * from «Моё приложение» (pwa_name / pwa_icon_path and the same fallbacks).
 *
 * Dry-run:
 *   npx --yes tsx scripts/sync-venue-telegram-bot-profiles.ts --dry-run
 * Apply:
 *   npx --yes tsx scripts/sync-venue-telegram-bot-profiles.ts --apply
 *
 * Does not print bot tokens or secrets. Does not touch staff bots, orders,
 * notifications, or venue settings.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServiceRoleClient } from "../src/lib/supabase-service-role";
import { venueTelegramSecretsReady } from "../src/lib/venue-telegram-bot-secrets";
import {
  syncActiveVenueTelegramBotProfiles,
  type VenueTelegramBotProfileJobResult,
} from "../src/lib/venue-telegram-bot-profile";

loadEnvFile(".env.local");
loadEnvFile(".env");

const dryRun = process.argv.includes("--dry-run");
const apply = process.argv.includes("--apply");

if (dryRun === apply) {
  console.error("Укажите ровно один режим: --dry-run или --apply");
  process.exit(1);
}

void main();

async function main() {
  const admin = createServiceRoleClient();
  if (!admin) {
    console.error("Нет серверного доступа к базе. Проверьте SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  if (apply && !venueTelegramSecretsReady()) {
    console.error("Нет ключа хранения токенов гостевых ботов.");
    process.exit(1);
  }

  try {
    const report = await syncActiveVenueTelegramBotProfiles({
      admin,
      dryRun,
      onItem: printItem,
    });

    console.log("");
    console.log(dryRun ? "Режим: dry-run, профили Telegram не изменялись." : "Режим: обновление профилей Telegram.");
    console.log(`Найдено: ${report.found}`);
    console.log(`Успешно обновлено: ${report.updated}`);
    console.log(`Пропущено: ${report.skipped}`);
    console.log(`Ошибок: ${report.errors}`);
    if (dryRun) console.log(`К обновлению: ${report.planned}`);

    if (report.errors > 0) process.exit(2);
  } catch {
    console.error("Не удалось получить список активных гостевых ботов.");
    process.exit(1);
  }
}

function printItem(item: VenueTelegramBotProfileJobResult) {
  const venue = item.slug || item.businessId;
  const bot = item.username ? `@${item.username}` : "бот";
  const icon = item.icon === "custom" ? "своя иконка" : item.icon === "default" ? "стандартная иконка" : "иконка не определена";
  const name = item.name ? `«${item.name}»` : "имя не определено";
  const reason = item.reason ? ` (${safeReason(item.reason)})` : "";
  console.log(`${statusLabel(item.status)} ${venue} ${bot}: ${name}, ${icon}${reason}`);
}

function statusLabel(status: VenueTelegramBotProfileJobResult["status"]) {
  if (status === "updated") return "[обновлено]";
  if (status === "planned") return "[dry-run]";
  if (status === "skipped") return "[пропуск]";
  return "[ошибка]";
}

function safeReason(reason: string) {
  if (reason === "missing_token") return "нет сохранённого токена";
  if (reason === "venue_missing") return "заведение не найдено";
  if (reason === "icon_prepare_failed") return "не удалось подготовить иконку";
  if (reason === "secrets_unavailable") return "ключ хранения токенов недоступен";
  if (reason === "token_unavailable") return "токен бота недоступен";
  if (reason === "name_update_failed") return "Telegram не принял имя";
  if (reason === "photo_update_failed") return "Telegram не принял аватарку";
  if (reason === "telegram_update_failed") return "Telegram не обновил профиль";
  return "не удалось синхронизировать";
}

function loadEnvFile(fileName: string) {
  const path = resolve(process.cwd(), fileName);
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || process.env[key]) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
