"use client";

import { useEffect, useId, useRef } from "react";

export const TURNSTILE_GUEST_ORDER_ACTION = "guest_order";

export type TurnstileWidgetStatus = "loading" | "ready" | "error" | "expired";

type TurnstileApi = {
  render: (
    element: string | HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
      theme?: "light" | "dark" | "auto";
      size?: "normal" | "compact" | "flexible";
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_ID = "cf-turnstile-script";
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptPromise: Promise<void> | null = null;

/** Loads the Cloudflare script once; safe to call repeatedly. Failed loads can be retried. */
export function loadTurnstileScript() {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const finishOk = () => {
      if (window.turnstile) resolve();
      else reject(new Error("turnstile api missing"));
    };
    const finishErr = () => reject(new Error("turnstile script"));

    const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener("load", finishOk, { once: true });
      existing.addEventListener("error", finishErr, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = finishOk;
    script.onerror = finishErr;
    document.head.appendChild(script);
  }).then(
    () => undefined,
    (error) => {
      scriptPromise = null;
      const stale = document.getElementById(SCRIPT_ID);
      if (stale?.parentNode) stale.parentNode.removeChild(stale);
      throw error;
    },
  );

  return scriptPromise;
}

export function TurnstileWidget({
  siteKey,
  onToken,
  onStatus,
}: {
  siteKey: string;
  onToken: (token: string) => void;
  onStatus?: (status: TurnstileWidgetStatus) => void;
}) {
  const hostId = useId().replace(/:/g, "");
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const onStatusRef = useRef(onStatus);

  useEffect(() => {
    onTokenRef.current = onToken;
    onStatusRef.current = onStatus;
  }, [onToken, onStatus]);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    onStatusRef.current?.("loading");

    void loadTurnstileScript()
      .then(() => {
        if (cancelled || !window.turnstile) return;
        const host = document.getElementById(hostId);
        if (!host) return;
        host.innerHTML = "";
        widgetIdRef.current = window.turnstile.render(host, {
          sitekey: siteKey,
          action: TURNSTILE_GUEST_ORDER_ACTION,
          theme: "dark",
          size: "flexible",
          callback: (token) => {
            onStatusRef.current?.("ready");
            onTokenRef.current(token);
          },
          "expired-callback": () => {
            onStatusRef.current?.("expired");
            onTokenRef.current("");
          },
          "error-callback": () => {
            onStatusRef.current?.("error");
            onTokenRef.current("");
          },
        });
        // Widget is rendered; token may arrive asynchronously via callback.
        onStatusRef.current?.("ready");
      })
      .catch(() => {
        if (cancelled) return;
        onStatusRef.current?.("error");
        onTokenRef.current("");
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
      }
      widgetIdRef.current = null;
    };
  }, [hostId, siteKey]);

  return <div id={hostId} className="mt-4 min-h-[65px]" />;
}

export function resetTurnstile() {
  if (typeof window === "undefined" || !window.turnstile) return;
  try {
    window.turnstile.reset();
  } catch {
    // ignore
  }
}
