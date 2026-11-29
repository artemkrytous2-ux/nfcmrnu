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

export function VenueInstallPrompt({ slug, enabled }: { slug: string; enabled: boolean }) {
  const [mode, setMode] = useState<InstallMode>("hidden");
  const [androidReady, setAndroidReady] = useState(false);
  const [softGateOpen, setSoftGateOpen] = useState(false);
  const promptEvent = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    ensurePwaInstallCapture();

    if (!enabled || isStandalone() || isInstalled(slug) || isSessionClosed(slug)) {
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

    // Android / desktop Chromium: use early-captured BIP (may already be stored).
    const syncPrompt = () => {
      if (isStandalone() || isInstalled(slug) || isSessionClosed(slug)) {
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
      rememberInstalled(slug);
      setAndroidReady(false);
      setMode("hidden");
    };
    window.addEventListener("appinstalled", onInstalled);

    return () => {
      unsubscribe();
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [enabled, slug]);

  // Soft gate: not on first paint — after delay or first meaningful interaction.
  useEffect(() => {
    if (!enabled || mode === "safari" || mode === "in-app") {
      setSoftGateOpen(true);
      return;
    }
    if (!androidReady) {
      setSoftGateOpen(false);
      return;
    }
    if (isSessionClosed(slug) || isInstalled(slug) || isStandalone()) {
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
  }, [enabled, androidReady, mode, slug]);

  useEffect(() => {
    if (!enabled) {
      setMode((current) => (current === "safari" || current === "in-app" ? current : "hidden"));
      return;
    }
    setMode((current) => {
      if (current === "safari" || current === "in-app") return current;
      if (
        androidReady &&
        softGateOpen &&
        !isSessionClosed(slug) &&
        !isInstalled(slug) &&
        !isStandalone()
      ) {
        return "android";
      }
      return current === "android" ? "hidden" : current;
    });
  }, [enabled, androidReady, softGateOpen, slug]);

  if (!enabled || mode === "hidden") return null;

  const close = () => {
    rememberSessionClosed(slug);
    setMode("hidden");
  };

  const install = () => {
    const event = promptEvent.current ?? getDeferredInstallPrompt();
    if (!event) {
      setMode("hidden");
      return;
    }

    // prompt() must run in the same user-gesture turn as the click.
    const prompted = event.prompt();

    void prompted
      .then(async () => {
        await event.userChoice;
        if (promptEvent.current === event) promptEvent.current = null;
        clearDeferredInstallPrompt();
        // accepted is not proof of install — wait for appinstalled / standalone.
        // dismissed: no permanent dismiss; BIP may return later.
        setAndroidReady(false);
        setMode("hidden");
      })
      .catch(() => {
        // prompt() failed. Do not write dismiss / installed flags.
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
    <div className="mx-auto w-full max-w-[440px] px-4 pt-4">
      <section className="rounded-2xl border border-line bg-card px-4 py-4">
        {mode === "android" ? (
          <p className="text-sm leading-6 text-foreground">Установите приложение этого заведения на экран телефона.</p>
        ) : null}
        {mode === "safari" ? (
          <p className="text-sm leading-6 text-foreground">
            Установите приложение: нажмите «Поделиться», затем «На экран Домой».
          </p>
        ) : null}
        {mode === "in-app" ? (
          <p className="text-sm leading-6 text-foreground">
            {isIos(navigator.userAgent)
              ? "Откройте эту страницу в Safari, чтобы установить приложение."
              : "Откройте эту страницу в Chrome, чтобы установить приложение."}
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

function sessionKey(slug: string) {
  return `nfcmenu-pwa-prompt-session:${slug}`;
}

function installedKey(slug: string) {
  return `nfcmenu-pwa-installed:${slug}`;
}

function isSessionClosed(slug: string) {
  try {
    return sessionStorage.getItem(sessionKey(slug)) === "1";
  } catch {
    return false;
  }
}

function rememberSessionClosed(slug: string) {
  try {
    sessionStorage.setItem(sessionKey(slug), "1");
  } catch {
    // Хранилище браузера может быть закрыто. Страница при этом продолжает работать.
  }
}

function isInstalled(slug: string) {
  try {
    return localStorage.getItem(installedKey(slug)) === "1";
  } catch {
    return false;
  }
}

function rememberInstalled(slug: string) {
  try {
    localStorage.setItem(installedKey(slug), "1");
  } catch {
    // Хранилище браузера может быть закрыто. Страница при этом продолжает работать.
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
