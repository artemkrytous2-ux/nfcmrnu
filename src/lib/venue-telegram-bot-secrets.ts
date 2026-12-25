import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM for a venue guest-bot token. Master key is never logged. */

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PREFIX = "v1:";

export class VenueTelegramSecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VenueTelegramSecretError";
  }
}

export function venueTelegramSecretsReady(env: NodeJS.ProcessEnv = process.env) {
  try {
    loadMasterKey(env);
    return true;
  } catch {
    return false;
  }
}

export function encryptVenueBotToken(
  plaintext: string,
  businessId: string,
  keyVersion = 1,
  env: NodeJS.ProcessEnv = process.env,
) {
  const key = loadMasterKey(env);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(businessId, keyVersion));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, encrypted, tag]).toString("base64url");
}

export function decryptVenueBotToken(
  ciphertext: string,
  businessId: string,
  keyVersion = 1,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (!ciphertext.startsWith(PREFIX)) {
    throw new VenueTelegramSecretError("Неверный формат токена.");
  }
  const packed = Buffer.from(ciphertext.slice(PREFIX.length), "base64url");
  if (packed.length <= IV_BYTES + TAG_BYTES) {
    throw new VenueTelegramSecretError("Неверный формат токена.");
  }
  const iv = packed.subarray(0, IV_BYTES);
  const tag = packed.subarray(packed.length - TAG_BYTES);
  const encrypted = packed.subarray(IV_BYTES, packed.length - TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", loadMasterKey(env), iv);
  decipher.setAAD(aad(businessId, keyVersion));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

function aad(businessId: string, keyVersion: number) {
  return Buffer.from(`venue-telegram-bot|${businessId}|${keyVersion}`, "utf8");
}

function loadMasterKey(env: NodeJS.ProcessEnv) {
  const raw = env.VENUE_TELEGRAM_BOT_MASTER_KEY?.trim() ?? "";
  if (!raw) {
    throw new VenueTelegramSecretError("Ключ хранения токена бота не задан.");
  }
  const key = decodeKey(raw);
  if (key.length !== KEY_BYTES) {
    throw new VenueTelegramSecretError("Ключ хранения токена бота имеет неверную длину.");
  }
  return key;
}

function decodeKey(raw: string) {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, "base64");
}
