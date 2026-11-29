import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

export type VenuePwaIconSize = 192 | 512;
export type VenuePwaIconPurpose = "any" | "maskable";

const maxBytes = 5 * 1024 * 1024;
const maskableBackground = "#070807";
/** Important artwork stays inside ~80% — Android maskable safe zone. */
const maskableContentRatio = 0.8;

const allowedTypes = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

export function parseVenuePwaIconSize(value: string | null): VenuePwaIconSize | null {
  if (value === "192") return 192;
  if (value === "512") return 512;
  return null;
}

export function parseVenuePwaIconPurpose(value: string | null): VenuePwaIconPurpose {
  return value === "maskable" ? "maskable" : "any";
}

export async function renderVenuePwaIconPng(
  source: Buffer,
  size: VenuePwaIconSize,
  purpose: VenuePwaIconPurpose,
) {
  if (purpose === "maskable") {
    const contentSide = Math.max(1, Math.round(size * maskableContentRatio));
    const inner = await sharp(source)
      .resize(contentSide, contentSide, { fit: "cover", position: "centre" })
      .png()
      .toBuffer();
    return sharp({
      create: {
        width: size,
        height: size,
        channels: 4,
        background: maskableBackground,
      },
    })
      .composite([{ input: inner, gravity: "centre" }])
      .png()
      .toBuffer();
  }

  return sharp(source).resize(size, size, { fit: "cover", position: "centre" }).png().toBuffer();
}

export async function loadDefaultVenuePwaIconSource(size: VenuePwaIconSize) {
  const file = size === 192 ? "icon-192.png" : "icon-512.png";
  return readFile(path.join(process.cwd(), "public", "icons", file));
}

export async function fetchVenuePwaIconSource(url: string) {
  const response = await fetch(url, { cache: "no-store" });
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!response.ok || !allowedTypes.has(type)) return null;
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
  return bytes;
}

export function venuePwaIconPath(slug: string, size: VenuePwaIconSize, purpose: VenuePwaIconPurpose = "any") {
  const params = new URLSearchParams({ size: String(size) });
  if (purpose === "maskable") params.set("purpose", "maskable");
  return `/m/${slug}/icon?${params.toString()}`;
}
