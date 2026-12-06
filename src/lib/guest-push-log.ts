/**
 * Safe diagnostic logging for guest Web Push.
 * Never logs private keys, capability/idempotency keys, PII, or full endpoints.
 */

type GuestPushLogFields = Record<
  string,
  string | number | boolean | null | undefined
>;

export function logGuestPush(
  stage: string,
  fields: GuestPushLogFields = {},
  error?: unknown,
) {
  const payload: GuestPushLogFields = { stage, ...fields };
  if (error !== undefined) {
    payload.errorName =
      error && typeof error === "object" && "name" in error
        ? String((error as { name?: unknown }).name ?? "Error")
        : "Error";
    payload.errorMessage = sanitizePushErrorMessage(error);
    const statusCode = readStatusCode(error);
    if (Number.isFinite(statusCode)) payload.statusCode = statusCode;
  }

  if (error !== undefined) {
    console.error("[guest-push]", payload);
    return;
  }
  console.info("[guest-push]", payload);
}

export function pushEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host.slice(0, 80) || "unknown";
  } catch {
    return "invalid";
  }
}

export function shortId(value: string): string {
  const id = value.trim().toLowerCase();
  if (!id) return "";
  return id.slice(0, 8);
}

function sanitizePushErrorMessage(error: unknown): string {
  let raw = "";
  if (typeof error === "string") raw = error;
  else if (error && typeof error === "object" && "message" in error) {
    raw = String((error as { message?: unknown }).message ?? "");
  } else {
    raw = String(error ?? "");
  }
  return raw
    .replace(/https?:\/\/[^\s"'`]+/gi, "[url]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "[uuid]")
    .replace(/B[A-Za-z0-9_-]{20,}/g, "[key]")
    .trim()
    .slice(0, 160);
}

function readStatusCode(error: unknown): number {
  if (!error || typeof error !== "object") return Number.NaN;
  if (!("statusCode" in error)) return Number.NaN;
  return Number((error as { statusCode?: number }).statusCode);
}
