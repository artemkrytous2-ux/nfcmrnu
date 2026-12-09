/** Hostnames served as NFCMENU «КАССА» PWA origin. */
export function isKassaHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().split(":")[0] ?? "";
  return host === "kassa.nfcmenu.pro" || host.startsWith("kassa.");
}

/** In-browser home path: `/` on kassa origin, `/kassa` when testing on main site. */
export function kassaAppHomePath(): string {
  if (typeof window === "undefined") return "/kassa";
  return isKassaHostname(window.location.hostname) ? "/" : "/kassa";
}
