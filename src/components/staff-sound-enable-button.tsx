"use client";

import { useEffect, useState } from "react";
import {
  armStaffOrderAlertSoundUnlock,
  isStaffOrderAlertSoundUnlocked,
  playStaffOrderAlertSound,
  unlockStaffOrderAlertSound,
} from "@/lib/staff-order-alert-sound";

/**
 * Explicit control for in-app Web Audio alerts (Android/Chrome autoplay policy).
 * Does not enable Web Push — only unlocks oscillator beeps while the tab is open.
 */
export function StaffSoundEnableButton({ className = "" }: { className?: string } = {}) {
  const [unlocked, setUnlocked] = useState(false);

  useEffect(() => {
    armStaffOrderAlertSoundUnlock();
    setUnlocked(isStaffOrderAlertSoundUnlocked());
    const timer = window.setInterval(() => {
      setUnlocked(isStaffOrderAlertSoundUnlocked());
    }, 1500);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div
      className={`rounded-2xl border border-line bg-card px-4 py-3 ${className}`.trim()}
    >
      <p className="text-sm font-semibold text-foreground">Звук нового заказа</p>
      <p className="mt-1 text-sm leading-5 text-muted">
        Нужен для сигнала, пока касса или кабинет открыты. На Android браузер блокирует звук до
        нажатия.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="panel-btn panel-btn-primary min-h-11 px-4 text-sm"
          onClick={() => {
            const ok = unlockStaffOrderAlertSound();
            if (ok) playStaffOrderAlertSound();
            setUnlocked(isStaffOrderAlertSoundUnlocked() || ok);
          }}
        >
          {unlocked ? "Проверить звук" : "Включить звук"}
        </button>
        <span className="text-sm text-muted" role="status">
          {unlocked ? "Звук разрешён в этой вкладке" : "Звук ещё не разрешён"}
        </span>
      </div>
    </div>
  );
}
