import { createHmac, timingSafeEqual } from "crypto";

/** Soft antibot: reject near-instant automated POSTs. */
export const GUEST_ORDER_FORM_MIN_AGE_MS = 1_500;
/** Reject absurdly stale / replayed openedAt (and signed tickets). */
export const GUEST_ORDER_FORM_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60_000;

const GENERIC_REJECT = {
  ok: false as const,
  status: 400 as const,
  message: "Некорректный запрос",
};

/**
 * Honeypot: real browsers leave this empty (field is hidden).
 * Do not reveal why the request failed.
 */
export function assertGuestOrderHoneypot(website: unknown): typeof GENERIC_REJECT | { ok: true } {
  if (website === undefined || website === null) return { ok: true };
  if (typeof website !== "string") return GENERIC_REJECT;
  if (website.trim() !== "") return GENERIC_REJECT;
  return { ok: true };
}

/**
 * HMAC material for form tickets. Prefer optional GUEST_ORDER_FORM_SECRET;
 * otherwise derive from SUPABASE_SERVICE_ROLE_KEY (already required for create).
 */
function guardSecret(): string | null {
  const dedicated = process.env.GUEST_ORDER_FORM_SECRET?.trim();
  if (dedicated) return dedicated;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (serviceRole) return `nfcmenu-guest-order-form-v1:${serviceRole}`;
  return null;
}

export function mintGuestOrderFormOpenedAt(slug: string, nowMs = Date.now()) {
  const formOpenedAt = nowMs;
  const secret = guardSecret();
  if (!secret) {
    return { formOpenedAt, formOpenedSig: "" as string };
  }
  return {
    formOpenedAt,
    formOpenedSig: signFormOpenedAt(slug, formOpenedAt, secret),
  };
}

function signFormOpenedAt(slug: string, formOpenedAt: number, secret: string) {
  const payload = `${slug.trim().toLowerCase()}|${formOpenedAt}`;
  return createHmac("sha256", secret).update(payload).digest("hex");
}

function signaturesMatch(a: string, b: string) {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

/**
 * Timing + HMAC when a server secret is available.
 * Spoofing an old openedAt without a valid signature fails closed.
 * Even a valid ticket does not bypass IP / phone / venue rate limits.
 */
export function assertGuestOrderFormTiming(input: {
  slug: string;
  formOpenedAt: unknown;
  formOpenedSig?: unknown;
  nowMs?: number;
}): typeof GENERIC_REJECT | { ok: true } {
  const now = input.nowMs ?? Date.now();
  if (typeof input.formOpenedAt !== "number" || !Number.isFinite(input.formOpenedAt)) {
    return GENERIC_REJECT;
  }
  const openedAt = Math.trunc(input.formOpenedAt);
  if (openedAt > now + CLOCK_SKEW_MS) return GENERIC_REJECT;

  const age = now - openedAt;
  if (age < GUEST_ORDER_FORM_MIN_AGE_MS) {
    return {
      ok: false,
      status: 400,
      message: "Подождите секунду и отправьте заказ снова",
    };
  }
  if (age > GUEST_ORDER_FORM_MAX_AGE_MS) return GENERIC_REJECT;

  const secret = guardSecret();
  if (secret) {
    const sig = typeof input.formOpenedSig === "string" ? input.formOpenedSig.trim().toLowerCase() : "";
    const expected = signFormOpenedAt(input.slug, openedAt, secret);
    if (!signaturesMatch(sig, expected)) return GENERIC_REJECT;
  }

  return { ok: true };
}
