"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell } from "lucide-react";
import { getSupabase } from "@/lib/supabase";
import {
  dispatchSuperadminInboxFocus,
  type SuperadminInboxItem,
} from "@/lib/superadmin-inbox";

const POLL_MS = 30_000;
const PANEL_PAD = 8;

export function SuperadminInboxBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SuperadminInboxItem[] | null>(null);
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const supabase = getSupabase();
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        setItems([]);
        return;
      }
      const response = await fetch("/api/superadmin/inbox", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        items?: SuperadminInboxItem[];
        message?: string;
      } | null;
      if (!response.ok || !payload?.ok || !Array.isArray(payload.items)) {
        setError(payload?.message?.trim() || "Не удалось загрузить уведомления");
        return;
      }
      setError("");
      setItems(payload.items);
    } catch {
      setError("Не удалось загрузить уведомления");
    }
  }, []);

  useEffect(() => {
    const boot = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), POLL_MS);
    const onFocus = () => void load();
    const onProcessed = () => void load();
    window.addEventListener("focus", onFocus);
    window.addEventListener("nfcmenu-superadmin-inbox-refresh", onProcessed);
    return () => {
      window.clearTimeout(boot);
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("nfcmenu-superadmin-inbox-refresh", onProcessed);
    };
  }, [load]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const button = buttonRef.current;
      const panel = panelRef.current;
      if (!button || !panel) return;
      const rect = button.getBoundingClientRect();
      const width = Math.min(22 * 16, window.innerWidth - PANEL_PAD * 2);
      let left = rect.right - width;
      left = Math.max(PANEL_PAD, Math.min(left, window.innerWidth - width - PANEL_PAD));
      const top = Math.min(rect.bottom + 8, window.innerHeight - PANEL_PAD - 120);
      panel.style.width = `${width}px`;
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.visibility = "visible";
    };
    place();
    const raf = window.requestAnimationFrame(place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, items]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const count = items?.length ?? 0;

  const panel =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Новые уведомления"
            className="fixed z-[70] max-h-[min(24rem,calc(100dvh-5rem))] overflow-hidden rounded-2xl border border-line bg-card shadow-[0_16px_40px_rgba(0,0,0,0.45)]"
            style={{ top: 0, left: 0, visibility: "hidden" }}
          >
            <div className="border-b border-line px-4 py-3">
              <p className="text-sm font-semibold text-foreground">Новые уведомления</p>
              <p className="mt-1 text-xs leading-5 text-muted">
                Открытие списка не отмечает их обработанными
              </p>
            </div>
            <div className="max-h-[min(18rem,calc(100dvh-10rem))] overflow-y-auto overscroll-contain">
              {error ? (
                <p className="px-4 py-3 text-sm text-accent" role="alert">
                  {error}
                </p>
              ) : null}
              {items === null && !error ? (
                <div className="m-3 h-16 animate-pulse rounded-xl bg-background" />
              ) : null}
              {items && items.length === 0 && !error ? (
                <p className="px-4 py-6 text-sm text-muted">Новых уведомлений нет</p>
              ) : null}
              {items && items.length > 0 ? (
                <ul className="divide-y divide-line">
                  {items.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        className="block w-full px-4 py-3 text-left hover:bg-background"
                        onClick={() => {
                          setOpen(false);
                          dispatchSuperadminInboxFocus({
                            kind: item.kind,
                            targetId: item.targetId,
                          });
                        }}
                      >
                        <p className="break-words text-sm font-medium text-foreground">{item.title}</p>
                        <p className="mt-1 break-words text-xs leading-5 text-muted">{item.subtitle}</p>
                        {item.createdAt ? (
                          <p className="mt-1 text-[11px] text-muted">
                            {new Date(item.createdAt).toLocaleString("ru-RU")}
                          </p>
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={count > 0 ? `Уведомления: ${count}` : "Уведомления"}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((value) => !value);
          void load();
        }}
        className="relative inline-flex size-9 items-center justify-center rounded-full border border-line bg-card text-foreground hover:bg-background sm:size-10"
      >
        <Bell className="size-5" aria-hidden="true" strokeWidth={1.75} />
        {count > 0 ? (
          <span className="absolute -right-1 -top-1 inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-[11px] font-bold leading-none text-background">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </button>
      {panel}
    </div>
  );
}

export function refreshSuperadminInbox() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("nfcmenu-superadmin-inbox-refresh"));
}
