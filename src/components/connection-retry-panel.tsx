"use client";

import { useRef, useState } from "react";
import { authPrimaryButton } from "@/components/auth-frame";
import { CONNECTION_BOOT_MESSAGE } from "@/lib/connection-boot";

export function ConnectionRetryPanel({
  message = CONNECTION_BOOT_MESSAGE,
  onRetry,
  pending = false,
}: {
  message?: string;
  onRetry: () => void | Promise<void>;
  pending?: boolean;
}) {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const disabled = pending || busy;

  const handleRetry = () => {
    if (pending || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void onRetry();
    // Stay locked until unmount. Parents leave this panel on retry (checking/skeleton);
    // a later connectionError remounts a fresh panel with the button enabled again.
  };

  return (
    <div className="mx-auto w-full max-w-md px-5 py-16 sm:px-8">
      <section className="panel-card mt-0">
        <p className="text-sm text-accent" role="alert">
          {message}
        </p>
        <button
          type="button"
          className={`${authPrimaryButton} mt-6`}
          disabled={disabled}
          onClick={handleRetry}
        >
          {disabled ? "Повтор…" : "Повторить"}
        </button>
      </section>
    </div>
  );
}
