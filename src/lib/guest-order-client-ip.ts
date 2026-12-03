/**
 * Client IP resolution for guest-order rate limiting.
 *
 * Timeweb App Platform terminates TLS on Caddy in front of the app, but public
 * docs do not state whether Caddy overwrites client-supplied X-Forwarded-For /
 * X-Real-IP. Until that is verified, we only treat an address as usable for
 * shared IP rate limits when the header is a *single* syntactically valid IP
 * (overwrite-style). Multi-hop XFF is treated as untrusted → no IP bucket.
 */

export type GuestClientIpResolution =
  | { available: true; ip: string; via: "x-real-ip" | "x-forwarded-for-single" }
  | {
      available: false;
      reason: "missing" | "untrusted-multi-hop" | "invalid";
    };

const IPV4_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
/** Loose IPv6 check: hex groups / compressed form, optional zone id stripped. */
const IPV6_RE = /^[0-9a-f:]+$/i;

export function normalizeIpCandidate(raw: string): string | null {
  let value = raw.trim();
  if (!value || value.length > 64) return null;

  // Strip surrounding brackets from [::1]
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }

  // Drop zone id (fe80::1%eth0) and unexpected ports on IPv4 (1.2.3.4:1234).
  const zone = value.indexOf("%");
  if (zone >= 0) value = value.slice(0, zone);

  if (IPV4_RE.test(value)) return value;

  // IPv4-mapped or host:port — only accept bare IPv4 above; reject host:port.
  if (value.includes(".") && value.includes(":")) return null;

  if (value.includes(":") && IPV6_RE.test(value) && value.split(":").length >= 3) {
    return value.toLowerCase();
  }

  return null;
}

/**
 * Resolve a client IP only when the signal is not an obvious multi-proxy chain
 * that a client could have prefixed. Returns available:false instead of
 * inventing "unknown" — callers must skip IP rate limits in that case.
 */
export function resolveGuestClientIp(request: Request): GuestClientIpResolution {
  const realRaw = request.headers.get("x-real-ip");
  if (realRaw !== null && realRaw.trim() !== "") {
    if (realRaw.includes(",")) {
      return { available: false, reason: "untrusted-multi-hop" };
    }
    const ip = normalizeIpCandidate(realRaw);
    if (!ip) return { available: false, reason: "invalid" };
    return { available: true, ip, via: "x-real-ip" };
  }

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null && forwarded.trim() !== "") {
    const parts = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) return { available: false, reason: "missing" };
    if (parts.length > 1) {
      // Multiple hops: without a documented Timeweb hop count we cannot know
      // which entry is client vs spoofed prefix → do not rate-limit by IP.
      return { available: false, reason: "untrusted-multi-hop" };
    }
    const ip = normalizeIpCandidate(parts[0] ?? "");
    if (!ip) return { available: false, reason: "invalid" };
    return { available: true, ip, via: "x-forwarded-for-single" };
  }

  return { available: false, reason: "missing" };
}

/**
 * Soft key for in-process status polling only. Never use as the sole create limit.
 * Empty when IP is unavailable (avoids collapsing all clients into one bucket).
 */
export function guestClientIpSoftKey(request: Request): string {
  const resolved = resolveGuestClientIp(request);
  return resolved.available ? resolved.ip : "";
}
