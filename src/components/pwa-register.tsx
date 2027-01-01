"use client";

import { useEffect } from "react";
import { ensurePwaInstallCapture } from "@/lib/pwa-install-capture";
import { isKassaAppPath } from "@/lib/kassa-host";
import { ensureSupabaseTransportProbe } from "@/lib/supabase-transport";

// As soon as this root client module loads — before dynamic VenueInstallPrompt.
if (typeof window !== "undefined") {
  ensurePwaInstallCapture();
  // Transport probe: skipped on /m/* inside ensureSupabaseTransportProbe; reused via sessionStorage TTL elsewhere.
  void ensureSupabaseTransportProbe();
}

const SW_URL = "/sw.js";
const SW_SCOPE = "/";
/** Min gap between registration.update() calls (visibility/focus can fire often). */
const UPDATE_MIN_INTERVAL_MS = 30_000;

/**
 * Registers the guest/menu Service Worker and checks for a newer `/sw.js` when
 * the app is opened or returns to the foreground.
 *
 * Push handlers live in the active worker. `sw.js` already calls `skipWaiting()`
 * and `clients.claim()`, so after a successful update the new script handles
 * subsequent pushes without deleting PushSubscriptions or reloading in a loop.
 *
 * Skipped under `/kassa` so guest SW does not fight the cashier PWA scope.
 */
export function PwaRegister() {
  useEffect(() => {
    ensurePwaInstallCapture();

    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    if (isKassaAppPath(window.location.pathname)) return;
    if (window.location.pathname === "/tg" || window.location.pathname.startsWith("/tg/")) return;

    let cancelled = false;
    let lastUpdateAt = 0;
    let registration: ServiceWorkerRegistration | null = null;

    const requestUpdate = (reg: ServiceWorkerRegistration) => {
      const now = Date.now();
      if (now - lastUpdateAt < UPDATE_MIN_INTERVAL_MS) return;
      lastUpdateAt = now;
      void reg.update().catch(() => {
        // Offline / transient network — next focus/visibility will retry.
      });
    };

    const onWorkerStateChange = (worker: ServiceWorker) => {
      // installing → installed (may briefly wait) → activating → activated.
      // skipWaiting() in sw.js advances waiting → activating without a client prompt.
      // No location.reload here: push uses the newly activated worker; reload loops are unsafe.
      if (worker.state === "redundant") return;
    };

    const onUpdateFound = () => {
      const reg = registration;
      if (!reg) return;
      const worker = reg.installing ?? reg.waiting;
      if (!worker) return;
      worker.addEventListener("statechange", () => onWorkerStateChange(worker));
      onWorkerStateChange(worker);
    };

    const onVisibilityOrFocus = () => {
      if (cancelled || !registration) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      requestUpdate(registration);
    };

    const onPageShow = (event: PageTransitionEvent) => {
      // iOS Home Screen / bfcache restore — force an update check.
      if (cancelled || !registration) return;
      if (event.persisted) {
        lastUpdateAt = 0;
      }
      requestUpdate(registration);
    };

    const onControllerChange = () => {
      // New worker claimed clients (clients.claim in sw.js). Do not reload —
      // a reload here can loop when skipWaiting activates mid-session.
    };

    void navigator.serviceWorker
      .register(SW_URL, { scope: SW_SCOPE, updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        registration = reg;
        reg.addEventListener("updatefound", onUpdateFound);

        if (reg.installing) {
          onUpdateFound();
        } else if (reg.waiting) {
          // Rare with skipWaiting; still attach state listeners.
          reg.waiting.addEventListener("statechange", () => {
            if (reg.waiting) onWorkerStateChange(reg.waiting);
          });
        }

        // Check immediately after register (covers already-installed PWA reopen).
        requestUpdate(reg);
      })
      .catch(() => {});

    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      cancelled = true;
      if (registration) {
        registration.removeEventListener("updatefound", onUpdateFound);
      }
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return null;
}
