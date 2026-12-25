"use client";

import { useEffect } from "react";

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        ready?: () => void;
        expand?: () => void;
        initData?: string;
        initDataUnsafe?: {
          user?: { first_name?: string };
        };
      };
    };
  }
}

/** Opens the Mini App in Telegram and expands it to the available height. */
export function TelegramMiniAppBoot() {
  useEffect(() => {
    const app = window.Telegram?.WebApp;
    app?.ready?.();
    app?.expand?.();
  }, []);
  return null;
}

export function readTelegramMiniAppInitData() {
  if (typeof window === "undefined") return "";
  return window.Telegram?.WebApp?.initData?.trim() ?? "";
}

export function readTelegramMiniAppFirstName() {
  if (typeof window === "undefined") return "";
  const name = window.Telegram?.WebApp?.initDataUnsafe?.user?.first_name;
  return typeof name === "string" ? name.trim().slice(0, 80) : "";
}
