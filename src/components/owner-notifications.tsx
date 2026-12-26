"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { OwnerKassaCashiers } from "@/components/owner-kassa-cashiers";
import { OwnerTelegramNotifications } from "@/components/owner-telegram-notifications";

const COLLAPSE_KEY = "nfcmenu.owner.notifications.collapsed";

type NotificationsTab = "kassa" | "telegram";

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
 * Owner «Уведомления»: КАССА + Telegram as tabs (same chrome as Marketing).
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
  const [tab, setTab] = useState<NotificationsTab>("kassa");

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
        <div id="owner-notifications-panel" className="panel-collapse-body min-w-0">
          <p className="rounded-2xl border border-accent/25 bg-accent/10 px-4 py-3 text-sm leading-6 text-foreground">
            Желательно подключить кассира к двум каналам уведомлений, чтобы не пропускать новые
            заказы.
          </p>

          <div
            className="mb-5 mt-5 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-card p-1"
            role="tablist"
            aria-label="Подразделы уведомлений"
          >
            <button
              type="button"
              role="tab"
              id="owner-notifications-tab-kassa"
              aria-selected={tab === "kassa"}
              aria-controls="owner-notifications-panel-kassa"
              onClick={() => setTab("kassa")}
              className={`min-h-11 rounded-xl px-1.5 text-sm font-semibold transition sm:px-2 ${
                tab === "kassa"
                  ? "bg-accent text-[#062117] shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              <span className="block leading-snug">Приложение «Касса»</span>
            </button>
            <button
              type="button"
              role="tab"
              id="owner-notifications-tab-telegram"
              aria-selected={tab === "telegram"}
              aria-controls="owner-notifications-panel-telegram"
              onClick={() => setTab("telegram")}
              className={`min-h-11 rounded-xl px-2 text-sm font-semibold transition ${
                tab === "telegram"
                  ? "bg-accent text-[#062117] shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              Telegram-бот
            </button>
          </div>

          {tab === "kassa" ? (
            <div
              id="owner-notifications-panel-kassa"
              role="tabpanel"
              aria-labelledby="owner-notifications-tab-kassa"
              className="grid min-w-0 gap-4"
            >
              <div className="min-w-0">
                <p className="panel-eyebrow text-accent">Касса</p>
                <p className="mt-2 text-sm leading-6 text-muted">
                  Приложение NFCMENU «КАССА» и push-уведомления кассиру на телефоне.
                </p>
              </div>
              <OwnerKassaCashiers embedded venueSlug={venueSlug} />
            </div>
          ) : (
            <div
              id="owner-notifications-panel-telegram"
              role="tabpanel"
              aria-labelledby="owner-notifications-tab-telegram"
              className="grid min-w-0 gap-4"
            >
              <div className="min-w-0">
                <p className="panel-eyebrow text-accent">Telegram</p>
                <p className="mt-2 text-sm leading-6 text-muted">
                  Мгновенные уведомления о заказах и кнопки управления в чате бота.
                </p>
              </div>
              <OwnerTelegramNotifications embedded />
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
