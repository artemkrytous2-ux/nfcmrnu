"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { OwnerTelegramMiniApp } from "@/components/owner-telegram-mini-app";
import {
  OwnerWebAppSettings,
  type OwnerWebAppSettingsProps,
} from "@/components/owner-web-app-settings";

type AppsTab = "web" | "telegram";

export type OwnerAppsSectionProps = OwnerWebAppSettingsProps & {
  defaultOpen?: boolean;
};

/**
 * Combined owner section: web PWA settings + Telegram Mini App, same tab chrome as Marketing.
 */
export function OwnerAppsSection({ defaultOpen = false, ...webProps }: OwnerAppsSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [appsTab, setAppsTab] = useState<AppsTab>("web");

  return (
    <section className="panel-card panel-card-flush mt-6">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="panel-collapse-trigger"
      >
        <span className="panel-section-title min-w-0 text-left leading-snug">
          Веб-приложение / Telegram Mini App
        </span>
        <ChevronDown
          className={`size-5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open ? (
        <div className="panel-collapse-body min-w-0">
          <div
            className="mb-5 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-card p-1"
            role="tablist"
            aria-label="Подразделы приложений"
          >
            <button
              type="button"
              role="tab"
              id="owner-apps-tab-web"
              aria-selected={appsTab === "web"}
              aria-controls="owner-apps-panel-web"
              onClick={() => setAppsTab("web")}
              className={`min-h-11 rounded-xl px-2 text-sm font-semibold transition ${
                appsTab === "web"
                  ? "bg-accent text-[#062117] shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              Веб-приложение
            </button>
            <button
              type="button"
              role="tab"
              id="owner-apps-tab-telegram"
              aria-selected={appsTab === "telegram"}
              aria-controls="owner-apps-panel-telegram"
              onClick={() => setAppsTab("telegram")}
              className={`min-h-11 rounded-xl px-1.5 text-sm font-semibold transition sm:px-2 ${
                appsTab === "telegram"
                  ? "bg-accent text-[#062117] shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              <span className="block truncate sm:whitespace-normal">Telegram Mini App</span>
            </button>
          </div>

          {appsTab === "web" ? (
            <div
              id="owner-apps-panel-web"
              role="tabpanel"
              aria-labelledby="owner-apps-tab-web"
              className="min-w-0"
            >
              <OwnerWebAppSettings {...webProps} />
            </div>
          ) : (
            <div
              id="owner-apps-panel-telegram"
              role="tabpanel"
              aria-labelledby="owner-apps-tab-telegram"
              className="min-w-0"
            >
              <OwnerTelegramMiniApp embedded />
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
