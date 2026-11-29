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
/** Must not match PUBLIC_MENU_SLUG_PATTERN (no underscore in venue slugs). */
const STORAGE_SCOPE = "owner_admin";

/** Compact install offer for the owner cabinet PWA (`/admin/`). */
export function AdminInstallPrompt({ enabled }: { enabled: boolean }) {
  const [mode, setMode] = useState<InstallMode>("hidden");
  const [androidReady, setAndroidReady] = useState(false);
  const [softGateOpen, setSoftGateOpen] = useState(false);
  const promptEvent = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    ensurePwaInstallCapture();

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

    return () => {
      unsubscribe();
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [enabled]);

  useEffect(() => {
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

    const timer = window.setTimeout(open, ANDROID_SOFT_DELAY_MS);
    const onScroll = () => open();
    const onPointer = () => open();
    window.addEventListener("scroll", onScroll, { passive: true, once: true });
    window.addEventListener("pointerdown", onPointer, { passive: true, once: true });

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [enabled, androidReady, mode]);

  useEffect(() => {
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

    const prompted = event.prompt();
    void prompted
      .then(async () => {
        await event.userChoice;
        if (promptEvent.current === event) promptEvent.current = null;
        clearDeferredInstallPrompt();
        setAndroidReady(false);
        setMode("hidden");
      })
      .catch(() => {
        if (getDeferredInstallPrompt() === event || promptEvent.current === event) {
          promptEvent.current = event;
          setAndroidReady(true);
          setMode("android");
          return;
        }
        promptEvent.current = null;
        setAndroidReady(false);
        setMode("hidden");
      });
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6">
      <section className="rounded-2xl border border-line bg-card px-4 py-4">
        {mode === "android" ? (
          <p className="text-sm leading-6 text-foreground">
            Установите кабинет NFCMENU на экран телефона — так удобнее открывать меню и заказы.
          </p>
        ) : null}
        {mode === "safari" ? (
          <p className="text-sm leading-6 text-foreground">
            Установите кабинет: нажмите «Поделиться», затем «На экран Домой».
          </p>
        ) : null}
        {mode === "in-app" ? (
          <p className="text-sm leading-6 text-foreground">
            {isIos(navigator.userAgent)
              ? "Откройте эту страницу в Safari, чтобы установить кабинет."
              : "Откройте эту страницу в Chrome, чтобы установить кабинет."}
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
  return "standalone" in navigator && navigator.standalone === true;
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
