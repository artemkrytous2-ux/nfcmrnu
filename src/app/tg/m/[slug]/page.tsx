import type { Metadata } from "next";
import { PublicMenu } from "@/components/public-menu";
import { loadPublicMenuBySlug } from "@/lib/load-public-menu";
import { PUBLIC_MENU_SLUG_PATTERN, unavailablePublicMenu } from "@/lib/public-menu";
import { listPublishedVenueSlugs, loadVenuePwaMetadata } from "@/lib/venue-pwa";

export async function generateStaticParams() {
  const slugs = await listPublishedVenueSlugs();
  if (!slugs || slugs.length === 0) return [{ slug: "_" }];
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const venue = PUBLIC_MENU_SLUG_PATTERN.test(slug) ? await loadVenuePwaMetadata(slug) : null;
  return {
    title: venue?.title ?? "Меню",
    description: "Меню заведения в Telegram.",
    robots: { index: false, follow: false },
  };
}

export default async function TelegramVenueMenuPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const initial = PUBLIC_MENU_SLUG_PATTERN.test(slug)
    ? await loadPublicMenuBySlug(slug)
    : unavailablePublicMenu(slug);
  return <PublicMenu slug={slug} initial={initial} surface="telegram" />;
}
