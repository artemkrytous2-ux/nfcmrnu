import { createHmac, timingSafeEqual } from "node:crypto";

const INIT_DATA_MAX_AGE_SEC = 24 * 60 * 60;
const USER_ID_RE = /^[0-9]{1,20}$/;

export type TelegramMiniAppUser = {
  userId: string;
  username: string;
  firstName: string;
  authDate: number;
};

/**
 * Проверяет подпись Telegram Mini App.
 * Идентификатор гостя берётся только из проверенных данных, не из полей клиента.
 */
export function verifyTelegramMiniAppInitData(
  initData: string,
  botToken: string,
  nowSec = Math.floor(Date.now() / 1000),
): TelegramMiniAppUser | null {
  const raw = initData.trim();
  const token = botToken.trim();
  if (!raw || !token || raw.length > 4096) return null;

  const params = new URLSearchParams(raw);
  const hash = params.get("hash")?.trim().toLowerCase() ?? "";
  if (!/^[a-f0-9]{64}$/.test(hash)) return null;
  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const computed = createHmac("sha256", secret).update(dataCheckString).digest("hex");
  if (!safeEqualHex(computed, hash)) return null;

  const authDate = Number(params.get("auth_date"));
  if (!Number.isInteger(authDate) || authDate <= 0) return null;
  if (authDate > nowSec + 60 || nowSec - authDate > INIT_DATA_MAX_AGE_SEC) return null;

  const user = readUser(params.get("user"));
  if (!user) return null;
  return { ...user, authDate };
}

function readUser(raw: string | null): Omit<TelegramMiniAppUser, "authDate"> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { id?: unknown; username?: unknown; first_name?: unknown };
    const userId =
      typeof parsed.id === "number" && Number.isSafeInteger(parsed.id)
        ? String(parsed.id)
        : typeof parsed.id === "string"
          ? parsed.id.trim()
          : "";
    if (!USER_ID_RE.test(userId)) return null;
    return {
      userId,
      username: typeof parsed.username === "string" ? parsed.username.trim().slice(0, 32) : "",
      firstName: typeof parsed.first_name === "string" ? parsed.first_name.trim().slice(0, 80) : "",
    };
  } catch {
    return null;
  }
}

function safeEqualHex(left: string, right: string) {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
