"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { ChevronDown, Mail } from "lucide-react";
import type { MenuTheme } from "@/lib/menu-theme";
import { getSupabase } from "@/lib/supabase";

const MESSAGES_COLLAPSE_KEY = "nfcmenu.owner.messages.collapsed";
const TELEGRAM_COLLAPSE_KEY = "nfcmenu.owner.telegram.collapsed";

const sectionLoadingClass = "mt-6 h-14 animate-pulse rounded-2xl border border-line bg-card";

const OwnerMarketingSection = dynamic(
  () =>
    import("@/components/owner-marketing").then((mod) => ({
      default: mod.OwnerMarketingSection,
    })),
  {
    ssr: false,
    loading: () => <div className={sectionLoadingClass} aria-hidden="true" />,
  },
);

const OwnerMessages = dynamic(
  () =>
    import("@/components/owner-messages").then((mod) => ({
      default: mod.OwnerMessages,
    })),
  {
    ssr: false,
    loading: () => <div className={sectionLoadingClass} aria-hidden="true" />,
  },
);

const OwnerTelegramNotifications = dynamic(
  () =>
    import("@/components/owner-telegram-notifications").then((mod) => ({
      default: mod.OwnerTelegramNotifications,
    })),
  {
    ssr: false,
    loading: () => <div className={sectionLoadingClass} aria-hidden="true" />,
  },
);

type MarketingProps = {
  venueName: string;
  bannerSrc: string;
  hasBanner: boolean;
  theme: MenuTheme;
  slug: string;
  published: boolean;
  pwaName: string;
  pwaIconPath: string;
  pwaStorage: "ready" | "missing";
};

function wasSectionExpanded(key: string) {
  if (typeof window === "undefined") return false;
  return readCollapsedPreference(key) === false;
}

/** Collapsed stub until first open — keeps jspdf/html-to-image/qrcode out of the initial admin graph. */
export function LazyOwnerMarketingSection(props: MarketingProps) {
  const [armed, setArmed] = useState(false);

  if (!armed) {
    return (
      <section className="mt-6 overflow-hidden rounded-2xl border border-line bg-card">
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setArmed(true)}
          className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left"
        >
          <span className="font-medium">Маркетинг</span>
          <ChevronDown className="size-5 shrink-0 text-muted" />
        </button>
      </section>
    );
  }

  return <OwnerMarketingSection {...props} defaultOpen />;
}

/** Loads messages chunk on first expand (or if the user left it expanded). */
export function LazyOwnerMessages() {
  const [armed, setArmed] = useState(() => wasSectionExpanded(MESSAGES_COLLAPSE_KEY));
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (armed) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void prefetchUnreadCount().then((count) => {
        if (active) setUnreadCount(count);
      });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [armed]);

  if (!armed) {
    return (
      <section className="mt-6 rounded-2xl border border-line bg-card p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              writeCollapsedPreference(MESSAGES_COLLAPSE_KEY, false);
              setArmed(true);
            }}
            aria-expanded={false}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line text-accent">
              <Mail className="size-4" aria-hidden="true" strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-extrabold tracking-[0.04em] text-muted uppercase">
                Сообщения
              </span>
            </span>
            {unreadCount > 0 ? (
              <span className="inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full bg-accent px-2 text-xs font-semibold text-[#062117]">
                {unreadCount}
              </span>
            ) : null}
            <span
              className="grid size-8 shrink-0 place-items-center rounded-full border border-line text-muted"
              aria-hidden="true"
            >
              <ChevronDown className="size-4" strokeWidth={1.75} />
            </span>
          </button>
        </div>
      </section>
    );
  }

  return <OwnerMessages startExpanded />;
}

/** Loads telegram chunk on first expand (or if the user left it expanded). */
export function LazyOwnerTelegramNotifications() {
  const [armed, setArmed] = useState(() => wasSectionExpanded(TELEGRAM_COLLAPSE_KEY));

  if (!armed) {
    return (
      <section className="mt-6 overflow-hidden rounded-2xl border border-line bg-card">
        <button
          type="button"
          onClick={() => {
            writeCollapsedPreference(TELEGRAM_COLLAPSE_KEY, false);
            setArmed(true);
          }}
          aria-expanded={false}
          aria-controls="owner-telegram-panel"
          className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Уведомления в Telegram</span>
          </span>
          <span
            className="grid size-8 shrink-0 place-items-center rounded-full border border-line text-muted"
            aria-hidden="true"
          >
            <ChevronDown className="size-4" strokeWidth={1.75} />
          </span>
        </button>
      </section>
    );
  }

  return <OwnerTelegramNotifications startExpanded />;
}

function readCollapsedPreference(key: string) {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

function writeCollapsedPreference(key: string, collapsed: boolean) {
  try {
    window.localStorage.setItem(key, collapsed ? "1" : "0");
  } catch {
    // ignore
  }
}

async function prefetchUnreadCount() {
  try {
    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return 0;
    const response = await fetch("/api/owner/messages", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean;
      unreadCount?: number;
      messages?: { unread?: boolean }[];
    } | null;
    if (!response.ok || !payload?.ok) return 0;
    if (typeof payload.unreadCount === "number") return payload.unreadCount;
    if (Array.isArray(payload.messages)) {
      return payload.messages.filter((row) => row.unread).length;
    }
    return 0;
  } catch {
    return 0;
  }
}
