"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser Supabase client for NFCMENU «КАССА».
 * Separate storageKey so owner /admin session on the same origin is not overwritten.
 * On kassa.nfcmenu.pro the origin is already isolated; storageKey stays explicit.
 */
const KASSA_STORAGE_KEY = "nfcmenu-kassa-auth";

let kassaClient: SupabaseClient | undefined;

export function getKassaSupabase(): SupabaseClient {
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
        ...(typeof window !== "undefined" ? { storage: window.localStorage } : {}),
      },
    });
  }
  return kassaClient;
}

export { KASSA_STORAGE_KEY };
