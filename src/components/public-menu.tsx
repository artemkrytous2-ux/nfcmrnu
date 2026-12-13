"use client";

import dynamic from "next/dynamic";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { MenuBoard } from "@/components/menu-board";
import { PublicMenuPoweredBy } from "@/components/public-menu-powered-by";
import { menuTheme, menuThemeClass } from "@/lib/menu-theme";
import type { PublicMenuData } from "@/lib/public-menu";
import { usePublicMenu } from "@/lib/use-public-menu";

const BeautySite = dynamic(
  () => import("@/components/beauty/beauty-site").then((mod) => ({ default: mod.BeautySite })),
  {
    ssr: true,
    loading: () => (
      <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-8 sm:py-8">
        <div className="aspect-[2/1] animate-pulse rounded-[18px] bg-card" />
      </div>
    ),
  },
);

const VenueInstallPrompt = dynamic(
  () =>
    import("@/components/venue-install-prompt").then((mod) => ({
      default: mod.VenueInstallPrompt,
    })),
  { ssr: false },
);

export function PublicMenu({ slug, initial }: { slug: string; initial: PublicMenuData }) {
  // Meaningful fallback so PPR/SSR HTML already contains the menu instead of a pulse shell.
  // useSearchParams() must stay inside Suspense; preview theme is optional.
  return (
    <Suspense fallback={<PublicMenuView slug={slug} initial={initial} preview={null} />}>
      <PublicMenuWithPreview slug={slug} initial={initial} />
    </Suspense>
  );
}

function PublicMenuWithPreview({ slug, initial }: { slug: string; initial: PublicMenuData }) {
  const preview = useSearchParams().get("theme");
  return <PublicMenuView slug={slug} initial={initial} preview={preview} />;
}

function PublicMenuView({
  slug,
  initial,
  preview,
}: {
  slug: string;
  initial: PublicMenuData;
  preview: string | null;
}) {
  const { menu, theme, kind, ready, unavailable, promptEnabled, loadError, loadErrorMessage, retry } =
    usePublicMenu(slug, initial);
  const shown = preview === null ? theme : menuTheme(preview);

  return (
    <div className={`guest ${menuThemeClass(shown)} min-h-full`}>
      {ready && menu && !unavailable && !loadError && promptEnabled ? (
        <VenueInstallPrompt slug={slug} enabled={promptEnabled} />
      ) : null}
      {!ready ? (
        <MenuBoard menu={null} ready={false} cartScope={slug} showPoweredBy />
      ) : loadError ? (
        <div className="mx-auto w-full max-w-[440px] px-4 pt-16 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
          <p className="text-[22px] leading-none font-extrabold tracking-[-0.03em] uppercase">Нет соединения</p>
          <p className="mt-4 text-[15px] leading-6 text-muted" role="alert">
            {loadErrorMessage}
          </p>
          <button
            type="button"
            onClick={retry}
            className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-foreground px-5 text-[15px] font-semibold text-background"
          >
            Повторить
          </button>
          <PublicMenuPoweredBy />
        </div>
      ) : unavailable || !menu ? (
        <div className="mx-auto w-full max-w-[440px] px-4 pt-16 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
          <p className="text-[22px] leading-none font-extrabold tracking-[-0.03em] uppercase">Меню недоступно</p>
          <PublicMenuPoweredBy />
        </div>
      ) : kind === "beauty" ? (
        <BeautySite menu={menu} />
      ) : (
        <MenuBoard menu={menu} ready cartScope={slug} showPoweredBy />
      )}
    </div>
  );
}
