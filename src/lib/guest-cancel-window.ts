/** Client-safe cancel window helpers (no server / service-role imports). */

export const GUEST_CANCEL_WINDOW_MS = 30_000;

/** Remaining ms until cancel deadline (clamped ≥ 0). Deadline must come from the server. */
export function guestCancelRemainingMs(
  cancelAvailableUntil: string | null | undefined,
  nowMs = Date.now(),
) {
  if (!cancelAvailableUntil) return 0;
  const until = Date.parse(cancelAvailableUntil);
  if (!Number.isFinite(until)) return 0;
  return Math.max(0, until - nowMs);
}

export function computeCancelAvailableUntil(createdAt: string | null | undefined): string | null {
  if (!createdAt) return null;
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return null;
  return new Date(created + GUEST_CANCEL_WINDOW_MS).toISOString();
}
