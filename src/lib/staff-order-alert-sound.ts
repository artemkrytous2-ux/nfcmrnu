/**
 * Short in-app alert for staff new-order UX (Kassa + owner cabinet).
 * Uses Web Audio oscillators — no external asset. Autoplay: unlock after a user gesture.
 * Browser-only; safe to import from client components.
 */

let audioCtx: AudioContext | null = null;
let unlocked = false;
let arming = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  return audioCtx;
}

/** Call from a user gesture (click/tap/key). Idempotent. */
export function unlockStaffOrderAlertSound(): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
    unlocked = ctx.state === "running" || ctx.state === "suspended";
    return unlocked;
  } catch {
    return false;
  }
}

export function isStaffOrderAlertSoundUnlocked() {
  return unlocked;
}

/**
 * Arm one-time listeners so the first pointer/key unlocks audio (autoplay policy).
 * Safe to call multiple times.
 */
export function armStaffOrderAlertSoundUnlock() {
  if (typeof window === "undefined" || arming || unlocked) return;
  arming = true;
  const unlock = () => {
    unlockStaffOrderAlertSound();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
    arming = false;
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock);
}

/**
 * Play a short two-tone alert. Returns false if blocked / not unlocked yet.
 * Does not throw.
 */
export function playStaffOrderAlertSound(): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
  } catch {
    return false;
  }

  if (ctx.state !== "running" && !unlocked) {
    return false;
  }
  unlocked = true;

  try {
    const now = ctx.currentTime;
    beep(ctx, now, 880, 0.12);
    beep(ctx, now + 0.16, 1175, 0.16);
    return true;
  } catch {
    return false;
  }
}

function beep(ctx: AudioContext, start: number, freq: number, duration: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}
