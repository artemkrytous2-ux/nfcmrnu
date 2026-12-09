"use client";

import { useEffect, useRef, useState } from "react";
import {
  clearDeferredInstallPrompt,
  ensurePwaInstallCapture,
  getDeferredInstallPrompt,
  subscribePwaInstallCapture,
  type BeforeInstallPromptEvent,
} from "@/lib/pwa-install-capture";

type InstallMode = "hidden" | "safari" | "in-app" | "android";

const ANDROID_SOFT_DELAY_MS = 20_000;
const STORAGE_SCOPE = "kassa_app";

/** Install offer for NFCMENU «КАССА» PWA. */
export function KassaInstallPrompt({ enabled }: { enabled: boolean }) {
  const [mode, setMode] = useState<InstallMode>("hidden");
  const [androidReady, setAndroidReady] = useState(false);
  const [softGateOpen, setSoftGateOpen] = useState(false);
  const promptEvent = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    ensurePwaInstallCapture();
    let active = true;
    let cleanup: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      if (!active) return;

      if (!enabled || isStandalone() || isInstalled() || isSessionClosed()) {
        setMode("hidden");
        setAndroidReady(false);
        return;
      }

      const agent = navigator.userAgent;
      if (isTelegramOrInstagram(agent)) {
        setMode("in-app");
        return;
      }
      if (isIosSafari(agent)) {
        setMode("safari");
        return;
      }

      const syncPrompt = () => {
        if (!active) return;
        if (isStandalone() || isInstalled() || isSessionClosed()) {
          promptEvent.current = null;
          setAndroidReady(false);
          setMode("hidden");
          return;
        }
        const event = getDeferredInstallPrompt();
        promptEvent.current = event;
        setAndroidReady(Boolean(event));
      };

      syncPrompt();
      const unsubscribe = subscribePwaInstallCapture(syncPrompt);

      const onInstalled = () => {
        promptEvent.current = null;
        clearDeferredInstallPrompt();
        rememberInstalled();
        setAndroidReady(false);
        setMode("hidden");
      };
      window.addEventListener("appinstalled", onInstalled);

      cleanup = () => {
        unsubscribe();
        window.removeEventListener("appinstalled", onInstalled);
      };
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
      cleanup?.();
    };
  }, [enabled]);

  useEffect(() => {
    let softCleanup: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      if (!enabled || mode === "safari" || mode === "in-app") {
        setSoftGateOpen(true);
        return;
      }
      if (!androidReady) {
        setSoftGateOpen(false);
        return;
      }
      if (isSessionClosed() || isInstalled() || isStandalone()) {
        setSoftGateOpen(false);
        return;
      }

      let opened = false;
      const open = () => {
        if (opened) return;
        opened = true;
        setSoftGateOpen(true);
      };

      const softTimer = window.setTimeout(open, ANDROID_SOFT_DELAY_MS);
      const onScroll = () => open();
      const onPointer = () => open();
      window.addEventListener("scroll", onScroll, { passive: true, once: true });
      window.addEventListener("pointerdown", onPointer, { passive: true, once: true });

      softCleanup = () => {
        window.clearTimeout(softTimer);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("pointerdown", onPointer);
      };
    }, 0);

    return () => {
      window.clearTimeout(timer);
      softCleanup?.();
    };
  }, [enabled, androidReady, mode]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!enabled) {
        setMode((current) => (current === "safari" || current === "in-app" ? current : "hidden"));
        return;
      }
      setMode((current) => {
        if (current === "safari" || current === "in-app") return current;
        if (androidReady && softGateOpen && !isSessionClosed() && !isInstalled() && !isStandalone()) {
          return "android";
        }
        return current === "android" ? "hidden" : current;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [enabled, androidReady, softGateOpen]);

  if (!enabled || mode === "hidden") return null;

  const close = () => {
    rememberSessionClosed();
    setMode("hidden");
  };

  const install = () => {
    const event = promptEvent.current ?? getDeferredInstallPrompt();
    if (!event) {
      setMode("hidden");
      return;
    }

    void event
      .prompt()
      .then(async () => {
        await event.userChoice;
        if (promptEvent.current === event) promptEvent.current = null;
        clearDeferredInstallPrompt();
        setAndroidReady(false);
        setMode("hidden");
      })
      .catch(() => {
        promptEvent.current = null;
        setAndroidReady(false);
        setMode("hidden");
      });
  };

  return (
    <div className="mx-auto w-full max-w-md px-4 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <section className="rounded-2xl border border-line bg-card px-4 py-4">
        {mode === "android" ? (
          <p className="text-sm leading-6 text-foreground">
            Установите NFCMENU КАССА на экран телефона — быстрее открывать смену.
          </p>
        ) : null}
        {mode === "safari" ? (
          <p className="text-sm leading-6 text-foreground">
            Установите кассу: «Поделиться» → «На экран Домой».
          </p>
        ) : null}
        {mode === "in-app" ? (
          <p className="text-sm leading-6 text-foreground">
            {isIos(navigator.userAgent)
              ? "Откройте страницу в Safari, чтобы установить кассу."
              : "Откройте страницу в Chrome, чтобы установить кассу."}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {mode === "android" ? (
            <button
              type="button"
              onClick={install}
              className="h-11 rounded-full bg-accent px-4 text-sm font-medium text-[#062117]"
            >
              Установить
            </button>
          ) : null}
          <button type="button" onClick={close} className="h-11 rounded-full border border-line px-4 text-sm">
            {mode === "android" ? "Не сейчас" : "Закрыть"}
          </button>
        </div>
      </section>
    </div>
  );
}

function sessionKey() {
  return `nfcmenu-pwa-prompt-session:${STORAGE_SCOPE}`;
}

function installedKey() {
  return `nfcmenu-pwa-installed:${STORAGE_SCOPE}`;
}

function isSessionClosed() {
  try {
    return sessionStorage.getItem(sessionKey()) === "1";
  } catch {
    return false;
  }
}

function rememberSessionClosed() {
  try {
    sessionStorage.setItem(sessionKey(), "1");
  } catch {
    // ignore
  }
}

function isInstalled() {
  try {
    return localStorage.getItem(installedKey()) === "1";
  } catch {
    return false;
  }
}

function rememberInstalled() {
  try {
    localStorage.setItem(installedKey(), "1");
  } catch {
    // ignore
  }
}

function isStandalone() {
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  return "standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

function isIos(agent: string) {
  return /iPhone|iPad|iPod/i.test(agent);
}

function isTelegramOrInstagram(agent: string) {
  return /Telegram|Instagram/i.test(agent);
}

function isIosSafari(agent: string) {
  if (!isIos(agent) || isTelegramOrInstagram(agent)) return false;
  if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(agent)) return false;
  return /Safari/i.test(agent);
}
