import { getSupabasePublicUrl, SUPABASE_PROJECT_URL } from "@/lib/supabase-url";

export const MENU_PHOTOS_BUCKET = "menu-photos";
export const MAX_MENU_PHOTO_BYTES = 5 * 1024 * 1024;

/**
 * Public URL for a menu-photos object path.
 * Builds the URL without creating a Supabase JS client (keeps auth SDK out of guest graphs).
 * Uses NEXT_PUBLIC_SUPABASE_URL when set (production `/sb` proxy or direct project URL).
 */
export function menuPhotoUrl(path: string) {
  const value = path.trim();
  if (!value) return "";
  if (
    value.startsWith("data:") ||
    value.startsWith("blob:") ||
    value.startsWith("http://") ||
    value.startsWith("https://")
  ) {
    return value;
  }
  // Already a same-origin Storage proxy path.
  if (value.startsWith("/sb/storage/v1/object/public/")) {
    return value;
  }

  const encoded = value
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
  if (!encoded) return "";

  return `${menuPhotosPublicBase()}/${encoded}`;
}

function menuPhotosPublicBase() {
  const configured = getSupabasePublicUrl().replace(/\/$/, "");
  const base = configured || SUPABASE_PROJECT_URL;
  return `${base}/storage/v1/object/public/${MENU_PHOTOS_BUCKET}`;
}

export type MenuPhotoFolder = "banner" | "products" | "pwa-icon";

export function photoObjectPath(businessId: string, folder: MenuPhotoFolder, fileName: string) {
  const path = `${businessId}/${folder}/${fileName}`;
  return isOwnedPhotoPath(path, businessId, folder) ? path : "";
}

export function isOwnedPhotoPath(path: string, businessId: string, folder: MenuPhotoFolder) {
  if (!path || path.length > 240) return false;
  const prefix = `${businessId}/${folder}/`;
  if (!path.startsWith(prefix)) return false;
  const fileName = path.slice(prefix.length);
  return /^[A-Za-z0-9._-]{1,180}$/.test(fileName);
}
