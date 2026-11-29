/**
 * Early beforeinstallprompt capture for Android Chrome.
 * Must run before late/dynamic VenueInstallPrompt mounts so the event is not lost.
 */

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Listener = () => void;

let captureStarted = false;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<Listener>();

function notify() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so one bad UI cannot break capture.
    }
  }
}

function onBeforeInstallPrompt(event: Event) {
  event.preventDefault();
  deferredPrompt = event as BeforeInstallPromptEvent;
  notify();
}

function onAppInstalled() {
  deferredPrompt = null;
  notify();
}

/** Idempotent: safe to call from layout and from install UI. */
export function ensurePwaInstallCapture() {
  if (typeof window === "undefined" || captureStarted) return;
  captureStarted = true;
  window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  window.addEventListener("appinstalled", onAppInstalled);
}

export function getDeferredInstallPrompt() {
  return deferredPrompt;
}

export function clearDeferredInstallPrompt() {
  if (!deferredPrompt) return;
  deferredPrompt = null;
  notify();
}

export function subscribePwaInstallCapture(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
