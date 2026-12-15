import { PUBLIC_MENU_SLUG_PATTERN } from "@/lib/public-menu";

/** Max slug length aligned with activation slugFromVenueName. */
export const VENUE_SLUG_MAX = 48;
export const VENUE_SLUG_MIN = 2;

/**
 * Reserved path/segment names — must not become /m/{slug}.
 * Keep in sync with supabase/safe-migrations/82-register-owner-business-with-trial.sql.
 */
export const RESERVED_VENUE_SLUGS = new Set([
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "callback",
  "cashier",
  "connection-leads",
  "demo",
  "docs",
  "ftp",
  "health",
  "home",
  "internal",
  "invite",
  "kassa",
  "login",
  "m",
  "mail",
  "nfcmenu",
  "null",
  "owner",
  "preview",
  "public",
  "recover",
  "register",
  "reset",
  "root",
  "sb",
  "signup",
  "static",
  "status",
  "superadmin",
  "support",
  "telegram",
  "test",
  "try",
  "undefined",
  "webhook",
  "www",
  "www2",
]);

export function normalizeVenueSlug(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

export function validateVenueSlug(value: unknown): string | null {
  const slug = normalizeVenueSlug(value);
  if (!slug) return "Введите адрес страницы";
  if (slug.length < VENUE_SLUG_MIN) return "Адрес слишком короткий";
  if (slug.length > VENUE_SLUG_MAX) return `Адрес не длиннее ${VENUE_SLUG_MAX} символов`;
  if (!PUBLIC_MENU_SLUG_PATTERN.test(slug)) {
    return "Только строчные латинские буквы, цифры и дефис";
  }
  if (RESERVED_VENUE_SLUGS.has(slug)) return "Этот адрес зарезервирован";
  return null;
}

export function validateVenueName(value: unknown): string | null {
  if (typeof value !== "string") return "Введите название заведения";
  const name = value.trim();
  if (!name) return "Введите название заведения";
  if (name.length > 120) return "Название не длиннее 120 символов";
  return null;
}

/** Canonical production origin for public venue pages (path-based, not DNS subdomain). */
export const VENUE_PUBLIC_ORIGIN = "https://nfcmenu.pro";

/** Public page path for a venue slug (path-based, not DNS subdomain). */
export function venuePublicPath(slug: string): string {
  return `/m/${normalizeVenueSlug(slug)}`;
}

/**
 * Absolute public URL shown in registration hints:
 * https://nfcmenu.pro/m/{slug} — never a *.nfcmenu.pro subdomain.
 */
export function venuePublicAbsoluteUrl(slug: string): string {
  const clean = normalizeVenueSlug(slug);
  if (!clean) return `${VENUE_PUBLIC_ORIGIN}/m/…`;
  return `${VENUE_PUBLIC_ORIGIN}/m/${clean}`;
}
