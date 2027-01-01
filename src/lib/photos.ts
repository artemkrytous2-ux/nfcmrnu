import { getSupabasePublicUrl, SUPABASE_PROJECT_URL } from "@/lib/supabase-url";

export const MENU_PHOTOS_BUCKET = "menu-photos";
export const MAX_MENU_PHOTO_BYTES = 5 * 1024 * 1024;

const STORAGE_PUBLIC_PREFIX = `/storage/v1/object/public/${MENU_PHOTOS_BUCKET}/`;

/**
 * Public Storage URL for next/image (and other optimizer inputs).
 * Uses the direct Supabase project host so the Timeweb image optimizer does not
 * hairpin through `https://nfcmenu.pro/sb`. The browser still loads bytes from
 * `nfcmenu.pro/_next/image?...` (same-origin).
 */
export function menuPhotoUrl(path: string) {
  const value = path.trim();
  if (!value) return "";
  if (value.startsWith("data:") || value.startsWith("blob:")) return value;

  const publicPath = extractMenuPhotosPublicPath(value);
  if (!publicPath) {
    if (value.startsWith("http://") || value.startsWith("https://")) return value;
    return "";
  }

  return `${SUPABASE_PROJECT_URL}${STORAGE_PUBLIC_PREFIX}${publicPath}`;
}

/**
 * Same-origin `/sb/...` URL for plain `<img>` / canvas in the browser.
 * Keeps guest/owner previews working without VPN (no direct supabase.co hop).
 */
export function menuPhotoBrowserUrl(path: string) {
  const value = path.trim();
  if (!value) return "";
  if (value.startsWith("data:") || value.startsWith("blob:")) return value;

  const publicPath = extractMenuPhotosPublicPath(value);
  if (!publicPath) {
    if (value.startsWith("http://") || value.startsWith("https://")) return value;
    if (value.startsWith("/sb/storage/v1/object/public/")) return value;
    return "";
  }

  const configured = getSupabasePublicUrl().replace(/\/$/, "");
  if (configured) {
    return `${configured}${STORAGE_PUBLIC_PREFIX}${publicPath}`;
  }
  return `/sb${STORAGE_PUBLIC_PREFIX}${publicPath}`;
}

/** Map an optimizer (direct) Storage URL back to the browser `/sb` proxy URL. */
export function toMenuPhotoBrowserUrl(optimizerUrl: string) {
  return menuPhotoBrowserUrl(optimizerUrl);
}

function extractMenuPhotosPublicPath(value: string): string | null {
  if (value.startsWith("/sb/storage/v1/object/public/")) {
    return normalizePublicObjectPath(value.slice("/sb/storage/v1/object/public/".length));
  }

  if (value.startsWith("http://") || value.startsWith("https://")) {
    try {
      const url = new URL(value);
      const marker = `/storage/v1/object/public/${MENU_PHOTOS_BUCKET}/`;
      const index = url.pathname.indexOf(marker);
      if (index < 0) return null;
      return normalizePublicObjectPath(url.pathname.slice(index + marker.length));
    } catch {
      return null;
    }
  }

  // Raw object key: `{businessId}/banner|products|pwa-icon/...`
  return normalizePublicObjectPath(value);
}

function normalizePublicObjectPath(raw: string) {
  const encoded = raw
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map((part) => {
      try {
        return encodeURIComponent(decodeURIComponent(part));
      } catch {
        return encodeURIComponent(part);
      }
    })
    .join("/");
  if (!encoded || encoded.includes("..")) return null;
  // Expect bucket-relative path (businessId/folder/file).
  if (!encoded.includes("/")) return null;
  return encoded;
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
