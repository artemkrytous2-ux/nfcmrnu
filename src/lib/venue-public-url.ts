/**
 * Публичный URL меню заведения (тот же путь, что «Посмотреть сайт»).
 */
export function venuePublicMenuUrl(origin: string, slug: string): string {
  const base = origin.replace(/\/$/, "");
  const clean = slug.trim().toLowerCase();
  return `${base}/m/${clean}/`;
}

export function venueMarketingFileStem(slug: string, venueName: string): string {
  const fromSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  if (fromSlug) return `nfcmenu-${fromSlug}`;
  const fromName = venueName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return fromName ? `nfcmenu-${fromName}` : "nfcmenu-flyer";
}
