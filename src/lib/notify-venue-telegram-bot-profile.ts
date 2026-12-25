"use client";

import { getSupabase } from "@/lib/supabase";

/**
 * Fire-and-forget: copy «Моё приложение» name and icon onto the venue Telegram bot.
 * Failures are ignored so a successful PWA save is never rolled back.
 */
export function notifyVenueTelegramBotProfileChanged() {
  void (async () => {
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) return;
      await fetch("/api/owner/telegram-mini-app", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "sync-profile" }),
        cache: "no-store",
      });
    } catch {
      // ignore
    }
  })();
}
