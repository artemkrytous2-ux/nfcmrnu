"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { OwnerKassaCashiers } from "@/components/owner-kassa-cashiers";
import { OwnerTelegramNotifications } from "@/components/owner-telegram-notifications";

const COLLAPSE_KEY = "nfcmenu.owner.notifications.collapsed";

function readCollapsedPreference() {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(COLLAPSE_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

function writeCollapsedPreference(collapsed: boolean) {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    // ignore
  }
}

/**
 * Owner «Уведомления»: Telegram + КАССА as independent channels under one section.
 */
export function OwnerNotifications({
  venueSlug,
  startExpanded = false,
}: {
  venueSlug: string;
  startExpanded?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(() =>
    startExpanded ? false : readCollapsedPreference(),
  );

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      writeCollapsedPreference(next);
      return next;
    });
  };

  return (
    <section className="panel-card panel-card-flush mt-6">
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
        aria-controls="owner-notifications-panel"
        className="panel-collapse-trigger"
      >
        <span className="panel-section-title">Уведомления</span>
        <ChevronDown
          className={`size-5 shrink-0 text-muted transition-transform ${collapsed ? "" : "rotate-180"}`}
        />
      </button>

      {!collapsed ? (
        <div id="owner-notifications-panel" className="panel-collapse-body">
          <p className="rounded-2xl border border-accent/25 bg-accent/10 px-4 py-3 text-sm leading-6 text-foreground">
            Желательно подключить кассира к двум каналам уведомлений, чтобы не пропускать новые
            заказы.
          </p>

          <div className="mt-5 grid gap-5">
            <div className="rounded-2xl border border-line bg-background/40 px-4 py-4 sm:px-5">
              <p className="panel-eyebrow text-accent">Telegram</p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Мгновенные уведомления о заказах и кнопки управления в чате бота.
              </p>
              <div className="mt-4">
                <OwnerTelegramNotifications embedded />
              </div>
            </div>

            <div className="rounded-2xl border border-line bg-background/40 px-4 py-4 sm:px-5">
              <p className="panel-eyebrow text-accent">Касса</p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Приложение NFCMENU «КАССА» и push-уведомления кассиру на телефоне.
              </p>
              <div className="mt-4">
                <OwnerKassaCashiers embedded venueSlug={venueSlug} />
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
