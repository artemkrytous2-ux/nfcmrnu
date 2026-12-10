"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser Supabase client for NFCMENU «КАССА».
 * Separate storageKey so owner /admin session on the same origin (nfcmenu.pro)
 * is not overwritten by cashier auth.
 *
 * Must only be constructed in the browser with window.localStorage so PWA
 * cold starts restore the session (same pattern as getSupabase() for owners).
 */
const KASSA_STORAGE_KEY = "nfcmenu-kassa-auth";

let kassaClient: SupabaseClient | undefined;

export function getKassaSupabase(): SupabaseClient {
  if (typeof window === "undefined") {
    throw new Error("getKassaSupabase() только в браузере");
  }

  if (!kassaClient) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
    if (!url || !key) {
      throw new Error("Supabase не настроен для кассы. Проверьте NEXT_PUBLIC_SUPABASE_*.");
    }
    kassaClient = createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: KASSA_STORAGE_KEY,
        storage: window.localStorage,
      },
    });
  }
  return kassaClient;
}

export { KASSA_STORAGE_KEY };
