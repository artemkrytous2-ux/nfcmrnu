"use client";

import { useEffect } from "react";
import { ensurePwaInstallCapture } from "@/lib/pwa-install-capture";
import { isKassaHostname } from "@/lib/kassa-host";

const SW_URL = "/kassa-sw.js";
const SW_SCOPE = "/";
const UPDATE_MIN_INTERVAL_MS = 30_000;

/** Registers КАССА SW only on kassa origin (or always when forced for /kassa path testing). */
export function KassaPwaRegister({ force = false }: { force?: boolean } = {}) {
  useEffect(() => {
    ensurePwaInstallCapture();

    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    const hostOk = isKassaHostname(window.location.hostname);
    const pathOk = window.location.pathname === "/kassa" || window.location.pathname.startsWith("/kassa/");
    if (!force && !hostOk && !pathOk) return;
    // On main marketing host avoid claiming `/` with kassa-sw unless under /kassa — scope `/` would fight guest SW.
    if (!hostOk) return;

    let cancelled = false;
    let lastUpdateAt = 0;
    let registration: ServiceWorkerRegistration | null = null;

    const requestUpdate = (reg: ServiceWorkerRegistration) => {
      const now = Date.now();
      if (now - lastUpdateAt < UPDATE_MIN_INTERVAL_MS) return;
      lastUpdateAt = now;
      void reg.update().catch(() => {});
    };

    void navigator.serviceWorker
      .register(SW_URL, { scope: SW_SCOPE, updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        registration = reg;
        requestUpdate(reg);
      })
      .catch(() => {});

    const onVisibility = () => {
      if (cancelled || !registration) return;
      if (document.visibilityState === "hidden") return;
      requestUpdate(registration);
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [force]);

  return null;
}
