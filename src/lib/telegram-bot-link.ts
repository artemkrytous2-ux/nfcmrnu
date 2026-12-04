import { createHash, randomBytes } from "crypto";

/** Public bot used for owner venue linking (start payload ≤ 64 chars). */
export const TELEGRAM_LINK_BOT = "SytyiBroBot";

/** Must match CHECK on business_bot_link_tokens.expires_at (≤ created_at + 20 minutes). */
export const TELEGRAM_LINK_TTL_MS = 20 * 60 * 1000;

/** Soft slack so JS expires_at stays within DB CHECK if clocks differ by ~1s. */
const TTL_INSERT_SLACK_MS = 2_000;

export const TELEGRAM_LINK_MAX_OPEN = 3;
export const TELEGRAM_LINK_MAX_PER_HOUR = 10;
export const TELEGRAM_LINK_LABEL_MAX = 80;

/** Matches business_bot_link_tokens.link_kind / recipients.recipient_role (migration 69). */
export type TelegramLinkKind = "owner" | "cashier";

export type TelegramLinkTokenMaterial = {
  /** One-time start payload; never persist or log. */
  raw: string;
  /** sha256(raw) hex — only value stored in DB. */
  tokenHash: string;
  expiresAt: Date;
};

/** Default owner when omitted — keeps existing owner self-link clients working. */
export function normalizeTelegramLinkKind(
  value: unknown,
): { ok: true; kind: TelegramLinkKind } | { ok: false } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, kind: "owner" };
  }
  if (typeof value !== "string") return { ok: false };
  const kind = value.trim().toLowerCase();
  if (kind === "owner" || kind === "cashier") return { ok: true, kind };
  return { ok: false };
}

/** Stage 59/60 contract: SHA-256 hex of the exact Telegram start payload (UTF-8). */
export function hashTelegramStartPayload(raw: string) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** True when payload matches stage-59 generator: base64url(24 bytes) → 32 chars. */
export function isTelegramLinkStartPayload(raw: string) {
  return /^[A-Za-z0-9_-]{32}$/.test(raw);
}

/** 24 cryptographically random bytes → base64url (32 chars). */
export function createTelegramLinkTokenMaterial(nowMs: number = Date.now()): TelegramLinkTokenMaterial {
  const raw = randomBytes(24).toString("base64url");
  const tokenHash = hashTelegramStartPayload(raw);
  const expiresAt = new Date(nowMs + TELEGRAM_LINK_TTL_MS - TTL_INSERT_SLACK_MS);
  return { raw, tokenHash, expiresAt };
}

export function telegramLinkDeepLink(raw: string) {
  return `https://t.me/${TELEGRAM_LINK_BOT}?start=${raw}`;
}

export function normalizeTelegramLinkLabel(value: unknown): { ok: true; label: string } | { ok: false } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, label: "" };
  }
  if (typeof value !== "string") return { ok: false };
  const label = value.trim();
  if (label.length > TELEGRAM_LINK_LABEL_MAX) return { ok: false };
  return { ok: true, label };
}
