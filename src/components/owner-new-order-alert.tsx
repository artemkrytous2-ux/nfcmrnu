"use client";

import { useEffect } from "react";
import { getSupabase } from "@/lib/supabase";
import { unsubscribeOwnerPush } from "@/lib/owner-push-client";

/**
 * Owner cabinet no longer shows new-order popups / Web Push opt-in.
 * On mount: best-effort unsubscribe of any leftover `/admin/` push subscription
 * so background duplicates stop without touching `/kassa/` SW or cashier subs.
 * Order lists elsewhere in the cabinet keep polling/updating as before.
 */
export function OwnerNewOrderAlert() {
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const supabase = getSupabase();
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (cancelled) return;
        await unsubscribeOwnerPush(session?.access_token ?? null);
      } catch {
        // best-effort cleanup only
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
