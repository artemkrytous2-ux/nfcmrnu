/** Path prefix for NFCMENU «КАССА» on the main site origin. */
export const KASSA_APP_BASE_PATH = "/kassa";

/** True when pathname is the cashier app (or a nested kassa route). */
export function isKassaAppPath(pathname: string): boolean {
  const path = pathname.trim() || "/";
  return path === KASSA_APP_BASE_PATH || path.startsWith(`${KASSA_APP_BASE_PATH}/`);
}

/**
 * @deprecated Subdomain hosting removed — КАССА lives on nfcmenu.pro/kassa.
 * Kept as always-false so any leftover callers stay safe.
 */
export function isKassaHostname(hostname: string): boolean {
  void hostname;
  return false;
}

/** In-browser / Link home for the cashier app. */
export function kassaAppHomePath(): string {
  return KASSA_APP_BASE_PATH;
}
