"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Collapses QR preview + download actions. Fields/settings stay outside.
 * Default: collapsed.
 */
export function OwnerMarketingQrReveal({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const [open, setOpen] = useState(false);

  return (
    <div className={`min-w-0 ${className}`.trim()}>
      <button
        type="button"
        className="flex w-full min-h-11 items-center justify-between gap-3 rounded-2xl border border-line bg-background px-4 py-3 text-left text-sm font-semibold text-foreground transition hover:border-accent/40"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span>Показать QR-код</span>
        <ChevronDown
          className={`size-5 shrink-0 text-muted transition-transform duration-200 ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
          strokeWidth={1.75}
        />
      </button>

      <div
        id={panelId}
        className="owner-marketing-qr-reveal-panel"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        data-open={open ? "true" : "false"}
        aria-hidden={!open}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="grid min-w-0 gap-3 pt-3">{children}</div>
        </div>
      </div>
    </div>
  );
}
