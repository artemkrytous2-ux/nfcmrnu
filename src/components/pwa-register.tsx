"use client";

import { useEffect } from "react";
import { ensurePwaInstallCapture } from "@/lib/pwa-install-capture";

// As soon as this root client module loads — before dynamic VenueInstallPrompt.
if (typeof window !== "undefined") {
  ensurePwaInstallCapture();
}

export function PwaRegister() {
  useEffect(() => {
    ensurePwaInstallCapture();

    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
  }, []);

  return null;
}
