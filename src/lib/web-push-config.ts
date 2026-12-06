/**
 * Web Push / VAPID configuration. Keys must be set in the environment —
 * never generate or invent secrets in code.
 */

export type WebPushVapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export function getWebPushVapidConfig(): WebPushVapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = process.env.VAPID_SUBJECT?.trim() ?? "";
  if (!publicKey || !privateKey || !subject) return null;
  if (!subject.startsWith("mailto:") && !subject.startsWith("https://")) return null;
  return { publicKey, privateKey, subject };
}

export function getWebPushPublicKey(): string | null {
  return getWebPushVapidConfig()?.publicKey ?? null;
}

export function isWebPushConfigured(): boolean {
  return getWebPushVapidConfig() !== null;
}
