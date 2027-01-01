import { getSupabasePublicUrl, SUPABASE_PROJECT_URL } from "@/lib/supabase-url";

/**
 * Browser Supabase transport selection.
 *
 * Safe model:
 * - One SupabaseClient per app surface (owner / public / kassa) — never two clients
 *   for the same auth storage when switching hosts.
 * - Client is constructed on the `/sb` public URL (works without VPN).
 * - A short parallel probe may switch the *fetch origin* to direct Supabase.
 * - Default until probe finishes: `proxy` (`/sb`).
 * - No automatic retry of POST/PATCH/PUT/DELETE on the other transport
 *   (avoids duplicate guest/owner writes if a switch happens mid-flight).
 * - Guest `/m/*` and `/tg/m/*` stay on `/sb` without dual-origin probe (SSR/API).
 * - Successful probe results are reused from sessionStorage for a limited TTL.
 *
 * If `nfcmenu.pro` itself is unreachable, this module cannot help — HTML/JS
 * never load; fix DNS/hosting/VPN routing to the site first.
 */

export type SupabaseTransport = "direct" | "proxy";

/** Wall-clock budget for the startup probe (both targets in parallel). */
export const SUPABASE_TRANSPORT_PROBE_MS = 900;

/** Reuse a sticky probe result across reloads within this window. */
export const SUPABASE_TRANSPORT_PROBE_TTL_MS = 6 * 60 * 60 * 1000;

const HINT_KEY = "nfcmenu:supabase-transport-v1";

let activeTransport: SupabaseTransport = "proxy";
let probeStarted = false;
let probePromise: Promise<SupabaseTransport> | null = null;

export function getSupabaseDirectUrl() {
  return SUPABASE_PROJECT_URL.replace(/\/$/, "");
}

/** Public reverse-proxy base (`https://nfcmenu.pro/sb` in production). */
export function getSupabaseProxyUrl() {
  const configured = getSupabasePublicUrl().replace(/\/$/, "");
  if (configured) return configured;
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/sb`;
  }
  return "https://nfcmenu.pro/sb";
}

/** Sticky choice used by the shared fetch wrapper. */
export function getSupabaseTransport(): SupabaseTransport {
  return activeTransport;
}

/** Guest venue menu surfaces — no browser transport probe needed. */
export function isGuestPublicMenuPath(pathname?: string): boolean {
  const path =
    pathname ??
    (typeof window !== "undefined" && window.location?.pathname
      ? window.location.pathname
      : "");
  return (
    path === "/m" ||
    path.startsWith("/m/") ||
    path === "/tg/m" ||
    path.startsWith("/tg/m/")
  );
}

/**
 * Kick a non-blocking probe when needed. Resolves with the sticky transport.
 * Safe to call many times; does not delay first paint beyond the caller awaiting it.
 */
export function ensureSupabaseTransportProbe(
  publishableKey?: string,
): Promise<SupabaseTransport> {
  if (typeof window === "undefined") {
    return Promise.resolve("proxy");
  }
  if (probePromise) return probePromise;

  // Guest menus use SSR + same-origin APIs; keep /sb and skip dual probe.
  if (isGuestPublicMenuPath()) {
    activeTransport = "proxy";
    probeStarted = true;
    probePromise = Promise.resolve("proxy");
    return probePromise;
  }

  const cached = readStoredTransport();
  if (cached) {
    activeTransport = cached;
    probeStarted = true;
    probePromise = Promise.resolve(cached);
    return probePromise;
  }

  probeStarted = true;
  probePromise = runTransportProbe(publishableKey)
    .then((chosen) => {
      activeTransport = chosen;
      writeStoredTransport(chosen);
      return chosen;
    })
    .catch(() => {
      activeTransport = "proxy";
      return "proxy" as const;
    });

  return probePromise;
}

export function didSupabaseTransportProbeStart() {
  return probeStarted;
}

/**
 * Rewrite a Supabase request URL to the active transport origin.
 * Only swaps `proxy` ↔ `direct` bases; leaves unrelated URLs untouched.
 */
export function rewriteSupabaseRequestUrl(rawUrl: string): string {
  const proxy = getSupabaseProxyUrl();
  const direct = getSupabaseDirectUrl();
  const transport = getSupabaseTransport();

  if (transport === "direct") {
    if (rawUrl === proxy || rawUrl.startsWith(`${proxy}/`)) {
      return `${direct}${rawUrl.slice(proxy.length)}`;
    }
    if (rawUrl.startsWith("/sb/") || rawUrl === "/sb") {
      return `${direct}${rawUrl.slice("/sb".length)}`;
    }
    return rawUrl;
  }

  // proxy (default): keep /sb; if a direct URL slipped through, map back.
  if (rawUrl === direct || rawUrl.startsWith(`${direct}/`)) {
    return `${proxy}${rawUrl.slice(direct.length)}`;
  }
  return rawUrl;
}

function readStoredTransport(): SupabaseTransport | null {
  try {
    const raw = window.sessionStorage.getItem(HINT_KEY);
    if (!raw) return null;

    // Legacy plain value from c0d25fb — upgrade to TTL record without re-probing.
    if (raw === "direct" || raw === "proxy") {
      writeStoredTransport(raw);
      return raw;
    }

    const parsed = JSON.parse(raw) as { transport?: unknown; at?: unknown };
    if (parsed.transport !== "direct" && parsed.transport !== "proxy") return null;
    if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at)) return null;
    if (Date.now() - parsed.at > SUPABASE_TRANSPORT_PROBE_TTL_MS) return null;
    return parsed.transport;
  } catch {
    return null;
  }
}

function writeStoredTransport(transport: SupabaseTransport) {
  try {
    window.sessionStorage.setItem(
      HINT_KEY,
      JSON.stringify({ transport, at: Date.now() }),
    );
  } catch {
    // private mode / blocked storage
  }
}

async function runTransportProbe(publishableKey?: string): Promise<SupabaseTransport> {
  const key =
    publishableKey?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    "";
  if (!key) return "proxy";

  const proxy = getSupabaseProxyUrl();
  const direct = getSupabaseDirectUrl();
  // Same host for both targets → nothing to choose.
  if (originsMatch(proxy, direct)) return "proxy";

  const [directHit, proxyHit] = await Promise.all([
    pingAuthSettings(direct, key, SUPABASE_TRANSPORT_PROBE_MS),
    pingAuthSettings(proxy, key, SUPABASE_TRANSPORT_PROBE_MS),
  ]);

  if (directHit.ok && proxyHit.ok) {
    // Prefer direct only when it is actually faster.
    return directHit.ms < proxyHit.ms ? "direct" : "proxy";
  }
  if (directHit.ok) return "direct";
  if (proxyHit.ok) return "proxy";
  // Neither answered in budget — keep safe /sb default.
  return "proxy";
}

async function pingAuthSettings(
  base: string,
  key: string,
  timeoutMs: number,
): Promise<{ ok: boolean; ms: number }> {
  const started =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}/auth/v1/settings`, {
      method: "GET",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ms =
      (typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now()) - started;
    // Reachable if settings load or auth gateway responds (not a network black hole).
    const ok = response.ok || response.status === 401 || response.status === 403;
    return { ok, ms };
  } catch {
    const ms =
      (typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now()) - started;
    return { ok: false, ms };
  }
}

function originsMatch(left: string, right: string) {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return left.replace(/\/$/, "") === right.replace(/\/$/, "");
  }
}
