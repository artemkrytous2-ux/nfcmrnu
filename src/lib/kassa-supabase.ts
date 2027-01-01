"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseFetch } from "@/lib/supabase-fetch";
import { ensureSupabaseTransportProbe } from "@/lib/supabase-transport";

/**
 * Browser Supabase client for NFCMENU «КАССА».
 * Separate storageKey so owner /admin session on the same origin (nfcmenu.pro)
 * is not overwritten by cashier auth.
 *
 * Single kassa client: constructed on `/sb`, fetch may rewrite to direct Supabase
 * after the shared transport probe (same sticky choice as owner/guest).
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
    void ensureSupabaseTransportProbe(key);
    kassaClient = createClient(url, key, {
      global: {
        fetch: createSupabaseFetch(),
      },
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
