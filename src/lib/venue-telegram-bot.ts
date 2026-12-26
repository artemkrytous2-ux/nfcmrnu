import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { VENUE_PUBLIC_ORIGIN } from "@/lib/venue-slug";
import {
  decryptVenueBotToken,
  encryptVenueBotToken,
  venueTelegramSecretsReady,
} from "@/lib/venue-telegram-bot-secrets";

const TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{30,120}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{16,128}$/;
const API_TIMEOUT_MS = 10_000;
const MENU_BUTTON_TEXT = "Меню";

export type VenueTelegramPublicStatus = {
  connected: boolean;
  name: string;
  username: string;
  botLink: string;
  menuUrl: string;
};

type BotRow = {
  id: string;
  business_id: string;
  bot_id: string;
  username: string;
  status: string;
  token_ciphertext: string | null;
  token_key_version: number;
  webhook_secret_hash: string | null;
  web_app_url: string;
};

export function venueMiniAppUrl(slug: string) {
  return `${VENUE_PUBLIC_ORIGIN}/tg/m/${slug}`;
}

export function venueBotLink(username: string) {
  return `https://t.me/${username}`;
}

export async function readOwnerVenueTelegramBot(admin: SupabaseClient, businessId: string) {
  const { data, error } = await admin
    .from("venue_telegram_bots")
    .select("id, business_id, bot_id, username, status, token_ciphertext, token_key_version, web_app_url")
    .eq("business_id", businessId)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error.message)) {
      return { ok: false as const, status: 503, message: unavailableMessage(), retry: true };
    }
    return {
      ok: false as const,
      status: 503,
      message: "Не удалось проверить подключение. Повторите попытку.",
      retry: true,
    };
  }

  const row = data as Pick<
    BotRow,
    "business_id" | "username" | "status" | "token_ciphertext" | "token_key_version" | "web_app_url"
  > | null;
  if (!row || row.status !== "active" || !USERNAME_RE.test(row.username)) {
    return { ok: true as const, bot: emptyStatus("") };
  }
  return {
    ok: true as const,
    bot: {
      connected: true,
      name: await readBotName(row),
      username: row.username,
      botLink: venueBotLink(row.username),
      menuUrl: row.web_app_url,
    } satisfies VenueTelegramPublicStatus,
  };
}

export async function connectOwnerVenueTelegramBot(input: {
  admin: SupabaseClient;
  businessId: string;
  slug: string;
  token: string;
}) {
  if (!venueTelegramSecretsReady()) {
    return {
      ok: false as const,
      status: 503,
      message: "Подключение пока недоступно. Повторите попытку позже.",
      retry: true,
    };
  }
  const slug = input.slug.trim().toLowerCase();
  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return { ok: false as const, status: 400, message: "Сначала сохраните адрес страницы заведения." };
  }
  const token = normalizeBotToken(input.token);
  if (!TOKEN_RE.test(token)) {
    return {
      ok: false as const,
      status: 400,
      message: "Проверьте токен бота и попробуйте ещё раз.",
    };
  }

  const me = await telegramCall(token, "getMe", {});
  if (!me.ok) {
    return {
      ok: false as const,
      status: me.retry ? 502 : 400,
      message: me.retry
        ? "Telegram временно недоступен. Повторите попытку."
        : "Проверьте токен бота и попробуйте ещё раз.",
      retry: me.retry,
    };
  }
  const username = typeof me.result.username === "string" ? me.result.username : "";
  const name = typeof me.result.first_name === "string" ? me.result.first_name.trim() : "";
  const botId = me.result.id;
  if (!USERNAME_RE.test(username) || !/bot$/i.test(username) || typeof botId !== "number") {
    return {
      ok: false as const,
      status: 400,
      message: "Проверьте токен бота и попробуйте ещё раз.",
    };
  }

  const existing = await loadRow(input.admin, input.businessId);
  if (!existing.ok) return existing;
  const other = await input.admin
    .from("venue_telegram_bots")
    .select("business_id")
    .eq("bot_id", String(botId))
    .eq("status", "active")
    .neq("business_id", input.businessId)
    .maybeSingle();
  if (other.error) {
    if (isMissingTable(other.error.message)) {
      return { ok: false as const, status: 503, message: unavailableMessage(), retry: true };
    }
    return {
      ok: false as const,
      status: 503,
      message: "Подключение пока недоступно. Повторите попытку позже.",
      retry: true,
    };
  }
  if (other.data) {
    return {
      ok: false as const,
      status: 409,
      message: "Этот бот уже подключён к другому заведению.",
    };
  }

  if (existing.row?.status === "active" && existing.row.bot_id !== String(botId)) {
    await releaseTelegram(existing.row, input.businessId);
  }

  const secret = randomBytes(24).toString("base64url");
  const menuUrl = venueMiniAppUrl(slug);
  const webhookUrl = `${VENUE_PUBLIC_ORIGIN}/api/telegram/venue-bots/webhook`;
  const hooked = await telegramCall(token, "setWebhook", {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  if (!hooked.ok) {
    await rollbackTelegramSetup(token);
    return {
      ok: false as const,
      status: 502,
      message: hooked.retry
        ? "Telegram временно недоступен. Повторите попытку."
        : "Не удалось завершить подключение. Повторите попытку.",
      retry: true,
    };
  }
  const menu = await telegramCall(token, "setChatMenuButton", {
    menu_button: {
      type: "web_app",
      text: MENU_BUTTON_TEXT,
      web_app: { url: menuUrl },
    },
  });
  if (!menu.ok) {
    await rollbackTelegramSetup(token);
    return {
      ok: false as const,
      status: 502,
      message: "Telegram временно недоступен. Повторите попытку.",
      retry: true,
    };
  }
  await telegramCall(token, "setMyCommands", {
    commands: [
      { command: "start", description: "Меню и подписка на акции" },
      { command: "stop", description: "Отписаться от акций" },
    ],
  });
  const confirmed = await confirmTelegramSetup(token, webhookUrl, menuUrl);
  if (!confirmed) {
    await rollbackTelegramSetup(token);
    return {
      ok: false as const,
      status: 502,
      message: "Telegram временно недоступен. Повторите попытку.",
      retry: true,
    };
  }

  let ciphertext: string;
  try {
    ciphertext = encryptVenueBotToken(token, input.businessId, 1);
  } catch {
    await rollbackTelegramSetup(token);
    return {
      ok: false as const,
      status: 503,
      message: "Подключение пока недоступно. Повторите попытку позже.",
      retry: true,
    };
  }

  const saved = await input.admin.from("venue_telegram_bots").upsert(
    {
      business_id: input.businessId,
      bot_id: String(botId),
      username,
      status: "active",
      token_ciphertext: ciphertext,
      token_key_version: 1,
      webhook_secret_hash: hashSecret(secret),
      web_app_url: menuUrl,
      last_error: "",
      connected_at: new Date().toISOString(),
      disconnected_at: null,
    },
    { onConflict: "business_id" },
  );
  if (saved.error) {
    await rollbackTelegramSetup(token);
    if (isMissingTable(saved.error.message)) {
      return { ok: false as const, status: 503, message: unavailableMessage(), retry: true };
    }
    if (/venue_telegram_bots_active_bot/i.test(saved.error.message)) {
      return {
        ok: false as const,
        status: 409,
        message: "Этот бот уже подключён к другому заведению.",
      };
    }
    return {
      ok: false as const,
      status: 503,
      message: "Не удалось завершить подключение. Повторите попытку.",
      retry: true,
    };
  }

  const profile = await applyVenueAppProfile(input.admin, input.businessId, token);

  return {
    ok: true as const,
    bot: {
      connected: true,
      name: (profile.nameApplied && profile.name) || name || username,
      username,
      botLink: venueBotLink(username),
      menuUrl,
    } satisfies VenueTelegramPublicStatus,
  };
}

export async function disconnectOwnerVenueTelegramBot(admin: SupabaseClient, businessId: string) {
  const existing = await loadRow(admin, businessId);
  if (!existing.ok) return existing;
  if (!existing.row || existing.row.status !== "active") {
    return { ok: true as const, bot: emptyStatus("") };
  }
  await releaseTelegram(existing.row, businessId);
  const { error } = await admin
    .from("venue_telegram_bots")
    .update({
      status: "disconnected",
      token_ciphertext: null,
      webhook_secret_hash: null,
      disconnected_at: new Date().toISOString(),
      last_error: "",
    })
    .eq("id", existing.row.id)
    .eq("business_id", businessId);
  if (error) {
    return {
      ok: false as const,
      status: 503,
      message: "Не удалось отключить бота. Повторите попытку.",
      retry: true,
    };
  }
  return { ok: true as const, bot: emptyStatus(existing.row.web_app_url) };
}

export async function handleVenueTelegramWebhook(request: Request) {
  const secret = request.headers.get("x-telegram-bot-api-secret-token")?.trim() ?? "";
  if (!SECRET_RE.test(secret)) return false;

  const admin = createServiceRoleClient();
  if (!admin) return false;
  const { data, error } = await admin
    .from("venue_telegram_bots")
    .select("id, business_id, bot_id, username, status, token_ciphertext, token_key_version, webhook_secret_hash, web_app_url")
    .eq("status", "active")
    .eq("webhook_secret_hash", hashSecret(secret))
    .maybeSingle();
  if (error || !data) return false;
  const row = data as BotRow;
  if (!row.webhook_secret_hash || !safeEqualHex(row.webhook_secret_hash, hashSecret(secret))) return false;

  let update: unknown = null;
  try {
    update = await request.json();
  } catch {
    return true;
  }
  const command = readPrivateBotCommand(update);
  if (!command || !row.token_ciphertext) return true;
  try {
    const token = decryptVenueBotToken(row.token_ciphertext, row.business_id, row.token_key_version);
    if (command.command === "start") {
      const {
        VENUE_TELEGRAM_MARKETING_START_TEXT,
        subscribeGuestVenueTelegramMarketing,
        venueTelegramStartDisclosesMarketing,
      } = await import("@/lib/guest-venue-telegram-marketing");
      const text = VENUE_TELEGRAM_MARKETING_START_TEXT;
      // Only persist subscription after the guest is told about promo notices.
      if (!venueTelegramStartDisclosesMarketing(text)) return true;
      const sent = await telegramCall(token, "sendMessage", {
        chat_id: command.chatId,
        text,
        disable_web_page_preview: true,
      });
      if (sent.ok) {
        await subscribeGuestVenueTelegramMarketing({
          admin,
          businessId: row.business_id,
          telegramUserId: String(command.chatId),
        });
      }
      return true;
    }

    if (command.command === "stop") {
      const {
        VENUE_TELEGRAM_MARKETING_STOP_TEXT,
        unsubscribeGuestVenueTelegramMarketing,
      } = await import("@/lib/guest-venue-telegram-marketing");
      await unsubscribeGuestVenueTelegramMarketing({
        admin,
        businessId: row.business_id,
        telegramUserId: String(command.chatId),
      });
      await telegramCall(token, "sendMessage", {
        chat_id: command.chatId,
        text: VENUE_TELEGRAM_MARKETING_STOP_TEXT,
        disable_web_page_preview: true,
      });
    }
  } catch {
    // Guest still gets HTTP 200. Do not log the token or the update.
  }
  return true;
}

/**
 * Сообщение гостю через бота его заведения.
 * Токен берётся только у active-бота этого business_id.
 */
export async function sendVenueGuestTelegramText(input: {
  admin: SupabaseClient;
  businessId: string;
  chatId: string;
  text: string;
}): Promise<boolean> {
  const businessId = input.businessId.trim();
  const chatId = input.chatId.trim();
  const text = input.text;
  if (!businessId || !/^[0-9]{1,20}$/.test(chatId) || !text) return false;

  const { data, error } = await input.admin
    .from("venue_telegram_bots")
    .select("token_ciphertext, token_key_version, status")
    .eq("business_id", businessId)
    .eq("status", "active")
    .maybeSingle();
  if (error || !data || typeof data.token_ciphertext !== "string" || !data.token_ciphertext) {
    return false;
  }

  try {
    const token = decryptVenueBotToken(
      data.token_ciphertext,
      businessId,
      typeof data.token_key_version === "number" ? data.token_key_version : 1,
    );
    const sent = await telegramCall(token, "sendMessage", {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    });
    return sent.ok;
  } catch {
    return false;
  }
}

/**
 * Маркетинговое сообщение гостю через бота заведения.
 * Отдельно от ready-notify: возвращает blocked при блокировке бота.
 */
export async function sendVenueGuestTelegramMarketing(input: {
  admin: SupabaseClient;
  businessId: string;
  chatId: string;
  text: string;
}): Promise<"sent" | "blocked" | "failed"> {
  const businessId = input.businessId.trim();
  const chatId = input.chatId.trim();
  const text = input.text.trim();
  if (!businessId || !/^[0-9]{1,20}$/.test(chatId) || !text) return "failed";

  const { data, error } = await input.admin
    .from("venue_telegram_bots")
    .select("token_ciphertext, token_key_version, status")
    .eq("business_id", businessId)
    .eq("status", "active")
    .maybeSingle();
  if (error || !data || typeof data.token_ciphertext !== "string" || !data.token_ciphertext) {
    return "failed";
  }

  try {
    const token = decryptVenueBotToken(
      data.token_ciphertext,
      businessId,
      typeof data.token_key_version === "number" ? data.token_key_version : 1,
    );
    const sent = await telegramCall(token, "sendMessage", {
      chat_id: chatId,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
    });
    if (sent.ok) return "sent";
    if (isTelegramBlockedGuest(sent.description)) return "blocked";
    return "failed";
  } catch {
    return "failed";
  }
}

function isTelegramBlockedGuest(description: string) {
  const text = description.toLowerCase();
  return /bot was blocked|user is deactivated|chat not found|forbidden: bot was blocked|peer_id_invalid/i.test(
    text,
  );
}

async function applyVenueAppProfile(admin: SupabaseClient, businessId: string, token: string) {
  try {
    const { syncVenueTelegramBotProfile } = await import("@/lib/venue-telegram-bot-profile");
    return await syncVenueTelegramBotProfile({ admin, businessId, token });
  } catch {
    return { nameApplied: false, photoApplied: false, name: "" };
  }
}

async function releaseTelegram(row: BotRow, businessId: string) {
  if (!row.token_ciphertext) return;
  try {
    const token = decryptVenueBotToken(row.token_ciphertext, businessId, row.token_key_version);
    await telegramCall(token, "deleteWebhook", { drop_pending_updates: false });
    await telegramCall(token, "setChatMenuButton", { menu_button: { type: "default" } });
  } catch {
    // Disconnect still proceeds. Token is wiped by the caller.
  }
}

async function loadRow(admin: SupabaseClient, businessId: string) {
  const { data, error } = await admin
    .from("venue_telegram_bots")
    .select("id, business_id, bot_id, username, status, token_ciphertext, token_key_version, webhook_secret_hash, web_app_url")
    .eq("business_id", businessId)
    .maybeSingle();
  if (error) {
    if (isMissingTable(error.message)) {
      return { ok: false as const, status: 503, message: unavailableMessage(), retry: true };
    }
    return {
      ok: false as const,
      status: 503,
      message: "Не удалось проверить подключение. Повторите попытку.",
      retry: true,
    };
  }
  return { ok: true as const, row: (data as BotRow | null) ?? null };
}

async function readBotName(
  row: Pick<BotRow, "business_id" | "username" | "token_ciphertext" | "token_key_version">,
) {
  if (!row.token_ciphertext) return row.username;
  try {
    const token = decryptVenueBotToken(row.token_ciphertext, row.business_id, row.token_key_version);
    const me = await telegramCall(token, "getMe", {});
    const name = typeof me.result.first_name === "string" ? me.result.first_name.trim() : "";
    return me.ok && name ? name : row.username;
  } catch {
    return row.username;
  }
}

async function confirmTelegramSetup(token: string, webhookUrl: string, menuUrl: string) {
  const hook = await telegramCall(token, "getWebhookInfo", {});
  const menu = await telegramCall(token, "getChatMenuButton", {});
  if (!hook.ok || !menu.ok) return false;
  if (hook.result.url !== webhookUrl) return false;
  const webApp = menu.result.web_app;
  const menuLink =
    webApp && typeof webApp === "object" && typeof (webApp as { url?: unknown }).url === "string"
      ? (webApp as { url: string }).url
      : "";
  return menu.result.type === "web_app" && menuLink === menuUrl;
}

async function rollbackTelegramSetup(token: string) {
  await telegramCall(token, "deleteWebhook", { drop_pending_updates: false });
  await telegramCall(token, "setChatMenuButton", { menu_button: { type: "default" } });
}

function normalizeBotToken(value: string) {
  const match = value.trim().match(/\d{5,20}:[A-Za-z0-9_-]{30,120}/);
  return match?.[0] ?? value.trim();
}

async function telegramCall(token: string, method: string, body: Record<string, unknown>) {
  const first = await telegramCallOnce(token, method, body);
  if (first.ok || !first.retry) return first;
  await new Promise((resolve) => setTimeout(resolve, 400));
  return telegramCallOnce(token, method, body);
}

async function telegramCallOnce(token: string, method: string, body: Record<string, unknown>) {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    return {
      ok: false as const,
      retry: true,
      result: {} as Record<string, unknown>,
      description: "",
    };
  }
  let payload: { ok?: unknown; result?: unknown; description?: unknown } | null = null;
  try {
    payload = (await response.json()) as {
      ok?: unknown;
      result?: unknown;
      description?: unknown;
    };
  } catch {
    payload = null;
  }
  const description =
    typeof payload?.description === "string" ? payload.description.trim().slice(0, 200) : "";
  const retry = response.status === 429 || response.status >= 500;
  if (!response.ok || !payload || payload.ok !== true) {
    return {
      ok: false as const,
      retry,
      result: {} as Record<string, unknown>,
      description,
    };
  }
  if (payload.result === true) {
    return { ok: true as const, retry: false, result: {}, description: "" };
  }
  if (!payload.result || typeof payload.result !== "object") {
    return {
      ok: false as const,
      retry: false,
      result: {} as Record<string, unknown>,
      description,
    };
  }
  return {
    ok: true as const,
    retry: false,
    result: payload.result as Record<string, unknown>,
    description: "",
  };
}

function readPrivateBotCommand(update: unknown): { command: "start" | "stop"; chatId: number } | null {
  if (!update || typeof update !== "object") return null;
  const message = (update as { message?: unknown }).message;
  if (!message || typeof message !== "object") return null;
  const chat = (message as { chat?: unknown }).chat;
  const text = (message as { text?: unknown }).text;
  if (!chat || typeof chat !== "object") return null;
  if ((chat as { type?: unknown }).type !== "private") return null;
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  const start = /^\/start(?:@\w+)?(?:\s|$)/.test(trimmed);
  const stop = /^\/stop(?:@\w+)?(?:\s|$)/.test(trimmed);
  if (!start && !stop) return null;
  const chatId = (chat as { id?: unknown }).id;
  if (typeof chatId !== "number" || !Number.isSafeInteger(chatId) || chatId <= 0) return null;
  return { command: start ? "start" : "stop", chatId };
}

function hashSecret(secret: string) {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function safeEqualHex(left: string, right: string) {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function emptyStatus(menuUrl: string): VenueTelegramPublicStatus {
  return { connected: false, name: "", username: "", botLink: "", menuUrl };
}

function unavailableMessage() {
  return "Подключение пока недоступно. Повторите попытку позже.";
}

function isMissingTable(message: string) {
  return /venue_telegram_bots/i.test(message) && /does not exist|schema cache|PGRST/i.test(message);
}
