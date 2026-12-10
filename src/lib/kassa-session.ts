import type { Session } from "@supabase/supabase-js";
import { getKassaSupabase } from "@/lib/kassa-supabase";

/**
 * Read cashier session from persisted Supabase auth (storageKey nfcmenu-kassa-auth).
 * Retries once after refresh when the in-memory session is briefly missing or near expiry.
 * Never stores the password — only Auth access/refresh tokens via supabase-js.
 */
export async function ensureKassaSession(): Promise<Session | null> {
  const supabase = getKassaSupabase();

  const first = await supabase.auth.getSession();
  let session = first.data.session ?? null;

  if (!session) {
    const refreshed = await supabase.auth.refreshSession();
    session = refreshed.data.session ?? null;
    return session;
  }

  const expiresAt = session.expires_at;
  const nowSec = Math.floor(Date.now() / 1000);
  // Refresh a bit before expiry so PWA cold starts don't hit APIs with a stale JWT.
  if (typeof expiresAt === "number" && expiresAt - nowSec < 60) {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.data.session) return refreshed.data.session;
  }

  return session;
}

export async function getKassaAccessToken(): Promise<string | null> {
  const session = await ensureKassaSession();
  return session?.access_token ?? null;
}
