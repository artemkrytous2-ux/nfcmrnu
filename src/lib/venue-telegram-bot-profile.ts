import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { MENU_PHOTOS_BUCKET, isOwnedPhotoPath } from "@/lib/photos";
import { isMissingPwaColumn, pwaNameFromValue } from "@/lib/pwa-settings";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { decryptVenueBotToken, venueTelegramSecretsReady } from "@/lib/venue-telegram-bot-secrets";
import { loadDefaultVenuePwaIconSource } from "@/lib/venue-pwa-icon";

const TELEGRAM_NAME_MAX = 64;
const PHOTO_SIDE = 512;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const API_TIMEOUT_MS = 15_000;
const DEFAULT_APP_NAME = "Приложение";
const BULK_PAUSE_MS = 1_200;
const TELEGRAM_RETRY_LIMIT = 3;
const LIST_PAGE = 500;

export type VenueTelegramBotProfileSync = {
  nameApplied: boolean;
  photoApplied: boolean;
  name: string;
};

export type VenueTelegramBotProfilePlan = {
  name: string;
  icon: "custom" | "default";
  iconPath: string | null;
};

export type VenueTelegramBotProfileJobStatus = "updated" | "planned" | "skipped" | "error";

export type VenueTelegramBotProfileJobResult = {
  businessId: string;
  slug: string;
  username: string;
  status: VenueTelegramBotProfileJobStatus;
  name: string;
  icon: "custom" | "default" | "";
  reason: string;
};

export type VenueTelegramBotProfileBulkReport = {
  found: number;
  updated: number;
  skipped: number;
  errors: number;
  planned: number;
  dryRun: boolean;
  items: VenueTelegramBotProfileJobResult[];
};

type ActiveBotRow = {
  businessId: string;
  slug: string;
  username: string;
  hasToken: boolean;
};

/** Same label as «Моё приложение»: custom PWA name, otherwise venue name, otherwise «Приложение». */
export function venueTelegramBotDisplayName(pwaName: unknown, venueName: unknown) {
  const custom = pwaNameFromValue(pwaName);
  const venue = typeof venueName === "string" ? venueName.trim() : "";
  const name = custom || venue || DEFAULT_APP_NAME;
  return name.slice(0, TELEGRAM_NAME_MAX);
}

export function ownedVenuePwaIconPath(businessId: string, value: unknown) {
  if (typeof value !== "string") return null;
  const path = value.trim();
  return isOwnedPhotoPath(path, businessId, "pwa-icon") ? path : null;
}

export function planVenueTelegramBotProfile(input: {
  businessId: string;
  venueName: unknown;
  pwaName: unknown;
  pwaIconPath: unknown;
}): VenueTelegramBotProfilePlan {
  const iconPath = ownedVenuePwaIconPath(input.businessId, input.pwaIconPath);
  return {
    name: venueTelegramBotDisplayName(input.pwaName, input.venueName),
    icon: iconPath ? "custom" : "default",
    iconPath,
  };
}

/**
 * Best-effort profile sync for the venue guest bot.
 * Telegram failures never throw: callers keep the original save/connect result.
 */
export async function syncVenueTelegramBotProfileForBusiness(businessId: string): Promise<void> {
  const id = businessId.trim();
  if (!id) return;
  const admin = createServiceRoleClient();
  if (!admin) return;
  try {
    await syncVenueTelegramBotProfile({ admin, businessId: id });
  } catch {
    // Settings and connect stay successful even if Telegram is unavailable.
  }
}

export async function syncVenueTelegramBotProfile(input: {
  admin: SupabaseClient;
  businessId: string;
  token?: string;
}): Promise<VenueTelegramBotProfileSync> {
  const businessId = input.businessId.trim();
  const empty = { nameApplied: false, photoApplied: false, name: "" };
  if (!businessId) return empty;

  try {
    const token = input.token?.trim() || (await loadActiveBotToken(input.admin, businessId));
    if (!token) return empty;

    const profile = await loadVenueAppProfile(input.admin, businessId);
    if (!profile) return empty;
    const name = venueTelegramBotDisplayName(profile.pwaName, profile.venueName);
    const nameApplied = name ? (await telegramJson(token, "setMyName", { name })).ok : false;

    // Keep bot command list current for already-connected venues (A4: /stop).
    await telegramJson(token, "setMyCommands", {
      commands: [
        { command: "start", description: "Меню и подписка на акции" },
        { command: "stop", description: "Отписаться от акций" },
      ],
    });

    let photoApplied = false;
    const prepared = await loadProfileJpeg(input.admin, profile.iconPath);
    if (prepared) {
      photoApplied = (await telegramProfilePhoto(token, prepared.jpeg)).ok;
    }

    return { nameApplied, photoApplied, name };
  } catch {
    return empty;
  }
}

/**
 * One-time sequential sync of every active guest bot.
 * Dry-run only reads venue app data and never calls Telegram write methods.
 */
export async function syncActiveVenueTelegramBotProfiles(input: {
  admin: SupabaseClient;
  dryRun: boolean;
  pauseMs?: number;
  onItem?: (item: VenueTelegramBotProfileJobResult) => void;
}): Promise<VenueTelegramBotProfileBulkReport> {
  const report: VenueTelegramBotProfileBulkReport = {
    found: 0,
    updated: 0,
    skipped: 0,
    errors: 0,
    planned: 0,
    dryRun: input.dryRun,
    items: [],
  };

  const bots = await listActiveVenueTelegramBots(input.admin);
  report.found = bots.length;
  const pauseMs = input.pauseMs ?? BULK_PAUSE_MS;

  for (let index = 0; index < bots.length; index += 1) {
    const bot = bots[index];
    let item: VenueTelegramBotProfileJobResult;
    try {
      item = input.dryRun
        ? await previewActiveVenueTelegramBotProfile(input.admin, bot)
        : await applyActiveVenueTelegramBotProfile(input.admin, bot);
    } catch {
      item = jobResult(bot, "error", "", "", "sync_failed");
    }
    report.items.push(item);
    if (item.status === "updated") report.updated += 1;
    else if (item.status === "planned") report.planned += 1;
    else if (item.status === "skipped") report.skipped += 1;
    else report.errors += 1;
    input.onItem?.(item);

    if (!input.dryRun && index < bots.length - 1) {
      await delay(pauseMs);
    }
  }

  return report;
}

async function previewActiveVenueTelegramBotProfile(
  admin: SupabaseClient,
  bot: ActiveBotRow,
): Promise<VenueTelegramBotProfileJobResult> {
  if (!bot.hasToken) return jobResult(bot, "skipped", "", "", "missing_token");
  const profile = await loadVenueAppProfile(admin, bot.businessId);
  if (!profile) return jobResult(bot, "skipped", "", "", "venue_missing");
  const plan = planVenueTelegramBotProfile({
    businessId: bot.businessId,
    venueName: profile.venueName,
    pwaName: profile.pwaName,
    pwaIconPath: profile.iconPath,
  });
  const prepared = await loadProfileJpeg(admin, plan.iconPath);
  if (!prepared) return jobResult(bot, "error", plan.name, plan.icon, "icon_prepare_failed");
  return jobResult(bot, "planned", plan.name, prepared.icon, "");
}

async function applyActiveVenueTelegramBotProfile(
  admin: SupabaseClient,
  bot: ActiveBotRow,
): Promise<VenueTelegramBotProfileJobResult> {
  if (!bot.hasToken) return jobResult(bot, "skipped", "", "", "missing_token");
  if (!venueTelegramSecretsReady()) return jobResult(bot, "error", "", "", "secrets_unavailable");

  const token = await loadActiveBotToken(admin, bot.businessId);
  if (!token) return jobResult(bot, "error", "", "", "token_unavailable");

  const profile = await loadVenueAppProfile(admin, bot.businessId);
  if (!profile) return jobResult(bot, "skipped", "", "", "venue_missing");
  const plan = planVenueTelegramBotProfile({
    businessId: bot.businessId,
    venueName: profile.venueName,
    pwaName: profile.pwaName,
    pwaIconPath: profile.iconPath,
  });

  const nameApplied = plan.name ? (await telegramJson(token, "setMyName", { name: plan.name })).ok : false;
  const prepared = await loadProfileJpeg(admin, plan.iconPath);
  const photoApplied = prepared ? (await telegramProfilePhoto(token, prepared.jpeg)).ok : false;
  const icon = prepared?.icon ?? plan.icon;
  if (nameApplied && photoApplied) return jobResult(bot, "updated", plan.name, icon, "");
  if (!nameApplied && !photoApplied) return jobResult(bot, "error", plan.name, icon, "telegram_update_failed");
  if (!nameApplied) return jobResult(bot, "error", plan.name, icon, "name_update_failed");
  return jobResult(bot, "error", plan.name, icon, "photo_update_failed");
}

async function listActiveVenueTelegramBots(admin: SupabaseClient): Promise<ActiveBotRow[]> {
  const rows: ActiveBotRow[] = [];
  for (let from = 0; ; from += LIST_PAGE) {
    const { data, error } = await admin
      .from("venue_telegram_bots")
      .select("business_id, username, status, token_ciphertext")
      .eq("status", "active")
      .order("business_id", { ascending: true })
      .range(from, from + LIST_PAGE - 1);
    if (error) throw new Error("active_bots_unavailable");
    const page = Array.isArray(data) ? data : [];
    for (const row of page) {
      const businessId = typeof row.business_id === "string" ? row.business_id.trim() : "";
      if (!businessId) continue;
      rows.push({
        businessId,
        slug: "",
        username: typeof row.username === "string" ? row.username.trim() : "",
        hasToken: typeof row.token_ciphertext === "string" && row.token_ciphertext.length > 0,
      });
    }
    if (page.length < LIST_PAGE) break;
  }

  const slugs = await loadVenueSlugs(
    admin,
    rows.map((row) => row.businessId),
  );
  return rows.map((row) => ({
    ...row,
    slug: slugs.get(row.businessId) ?? "",
  }));
}

async function loadVenueSlugs(admin: SupabaseClient, businessIds: string[]) {
  const slugs = new Map<string, string>();
  for (let index = 0; index < businessIds.length; index += LIST_PAGE) {
    const chunk = businessIds.slice(index, index + LIST_PAGE);
    if (chunk.length === 0) continue;
    const { data, error } = await admin.from("businesses").select("id, slug").in("id", chunk);
    if (error || !Array.isArray(data)) continue;
    for (const row of data) {
      if (typeof row.id === "string" && typeof row.slug === "string") {
        slugs.set(row.id, row.slug.trim());
      }
    }
  }
  return slugs;
}

async function loadActiveBotToken(admin: SupabaseClient, businessId: string) {
  const { data, error } = await admin
    .from("venue_telegram_bots")
    .select("token_ciphertext, token_key_version, status")
    .eq("business_id", businessId)
    .eq("status", "active")
    .maybeSingle();
  if (error || !data || typeof data.token_ciphertext !== "string" || !data.token_ciphertext) {
    return "";
  }
  try {
    return decryptVenueBotToken(
      data.token_ciphertext,
      businessId,
      typeof data.token_key_version === "number" ? data.token_key_version : 1,
    );
  } catch {
    return "";
  }
}

async function loadVenueAppProfile(admin: SupabaseClient, businessId: string) {
  const withPwa = await admin
    .from("businesses")
    .select("id, name, slug, pwa_name, pwa_icon_path")
    .eq("id", businessId)
    .maybeSingle();
  if (!withPwa.error && withPwa.data) {
    return {
      venueName: typeof withPwa.data.name === "string" ? withPwa.data.name : "",
      pwaName: withPwa.data.pwa_name,
      iconPath: ownedVenuePwaIconPath(businessId, withPwa.data.pwa_icon_path),
    };
  }
  if (withPwa.error && !isMissingPwaColumn(withPwa.error)) return null;

  const nameOnly = await admin.from("businesses").select("id, name").eq("id", businessId).maybeSingle();
  if (nameOnly.error || !nameOnly.data) return null;
  return {
    venueName: typeof nameOnly.data.name === "string" ? nameOnly.data.name : "",
    pwaName: "",
    iconPath: null,
  };
}

async function loadProfileJpeg(admin: SupabaseClient, iconPath: string | null) {
  const custom = iconPath ? await downloadOwnedIcon(admin, iconPath) : null;
  const bytes = custom ?? (await loadDefaultVenuePwaIconSource(PHOTO_SIDE).catch(() => null));
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > PHOTO_MAX_BYTES) return null;
  try {
    const jpeg = await sharp(bytes)
      .resize(PHOTO_SIDE, PHOTO_SIDE, { fit: "cover", position: "centre" })
      .jpeg({ quality: 85 })
      .toBuffer();
    return { jpeg, icon: custom ? ("custom" as const) : ("default" as const) };
  } catch {
    return null;
  }
}

async function downloadOwnedIcon(admin: SupabaseClient, path: string) {
  try {
    const downloaded = await admin.storage.from(MENU_PHOTOS_BUCKET).download(path);
    if (downloaded.error || !downloaded.data) return null;
    const bytes = Buffer.from(await downloaded.data.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > PHOTO_MAX_BYTES) return null;
    return bytes;
  } catch {
    return null;
  }
}

async function telegramProfilePhoto(token: string, jpeg: Buffer) {
  return telegramWithRetry(() => telegramProfilePhotoOnce(token, jpeg));
}

async function telegramProfilePhotoOnce(token: string, jpeg: Buffer) {
  const form = new FormData();
  form.set("photo", JSON.stringify({ type: "static", photo: "attach://bot_avatar" }));
  form.set("bot_avatar", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "avatar.jpg");
  return telegramRequest(token, "setMyProfilePhoto", form);
}

async function telegramJson(token: string, method: string, body: Record<string, unknown>) {
  return telegramWithRetry(() => telegramJsonOnce(token, method, body));
}

async function telegramJsonOnce(token: string, method: string, body: Record<string, unknown>) {
  return telegramRequest(token, method, JSON.stringify(body), { "Content-Type": "application/json" });
}

async function telegramWithRetry(
  run: () => Promise<{ ok: boolean; retry: boolean; retryAfterMs: number }>,
) {
  let last = { ok: false, retry: false, retryAfterMs: 0 };
  for (let attempt = 1; attempt <= TELEGRAM_RETRY_LIMIT; attempt += 1) {
    last = await run();
    if (last.ok || !last.retry) return last;
    if (attempt < TELEGRAM_RETRY_LIMIT) {
      await delay(last.retryAfterMs || 400 * attempt);
    }
  }
  return last;
}

async function telegramRequest(
  token: string,
  method: string,
  body: BodyInit,
  headers?: Record<string, string>,
) {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    return { ok: false as const, retry: true, retryAfterMs: 0 };
  }
  let payload: { ok?: unknown; parameters?: { retry_after?: unknown } } | null = null;
  try {
    payload = (await response.json()) as { ok?: unknown; parameters?: { retry_after?: unknown } };
  } catch {
    payload = null;
  }
  const retryAfter =
    typeof payload?.parameters?.retry_after === "number" && payload.parameters.retry_after > 0
      ? Math.min(30, payload.parameters.retry_after) * 1000
      : 0;
  const retry = response.status === 429 || response.status >= 500;
  if (!response.ok || !payload || payload.ok !== true) {
    return { ok: false as const, retry, retryAfterMs: retryAfter };
  }
  return { ok: true as const, retry: false, retryAfterMs: 0 };
}

function jobResult(
  bot: ActiveBotRow,
  status: VenueTelegramBotProfileJobStatus,
  name: string,
  icon: "custom" | "default" | "",
  reason: string,
): VenueTelegramBotProfileJobResult {
  return {
    businessId: bot.businessId,
    slug: bot.slug ?? "",
    username: bot.username,
    status,
    name,
    icon,
    reason,
  };
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
