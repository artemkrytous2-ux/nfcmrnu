"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseFetch } from "@/lib/supabase-fetch";
import { ensureSupabaseTransportProbe } from "@/lib/supabase-transport";

const SUPABASE_URL = "NEXT_PUBLIC_SUPABASE_URL";
const SUPABASE_PUBLISHABLE_KEY = "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY";

function requireSupabaseEnv(): { url: string; key: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  const missing = [
    [SUPABASE_URL, url],
    [SUPABASE_PUBLISHABLE_KEY, key],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (!url || !key) {
    throw new Error(
      `Supabase не настроен. В .env.local нет ${missing.join(" и ")}. Добавьте переменные и перезапустите приложение.`,
    );
  }

  return { url, key };
}

let client: SupabaseClient | undefined;

/**
 * Owner/superadmin/try client — single instance, single auth storage.
 * Constructed on `/sb`; fetch may rewrite to direct Supabase after a short probe.
 */
export function getSupabase(): SupabaseClient {
  if (!client) {
    const { url, key } = requireSupabaseEnv();
    void ensureSupabaseTransportProbe(key);
    client = createClient(url, key, {
      global: {
        fetch: createSupabaseFetch(),
      },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        ...(typeof window !== "undefined" ? { storage: window.localStorage } : {}),
      },
    });
  }

  return client;
}

let publicClient: SupabaseClient | undefined;

/**
 * Guest client: no cabinet session. Same transport probe/rewrite as getSupabase().
 * Still a separate instance (no auth storage) — not a second owner session.
 */
export function getPublicSupabase(): SupabaseClient {
  if (!publicClient) {
    const { url, key } = requireSupabaseEnv();
    void ensureSupabaseTransportProbe(key);
    publicClient = createClient(url, key, {
      global: {
        fetch: createSupabaseFetch(),
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }

  return publicClient;
}
