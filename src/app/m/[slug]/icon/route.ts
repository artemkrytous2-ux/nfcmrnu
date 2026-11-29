import { loadVenuePwa, venueIconUrl } from "@/lib/venue-pwa";
import {
  fetchVenuePwaIconSource,
  loadDefaultVenuePwaIconSource,
  parseVenuePwaIconPurpose,
  parseVenuePwaIconSize,
  renderVenuePwaIconPng,
  type VenuePwaIconPurpose,
  type VenuePwaIconSize,
} from "@/lib/venue-pwa-icon";
import { getSupabaseServerUrl } from "@/lib/supabase-url";

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  const url = new URL(request.url);
  const size = parseVenuePwaIconSize(url.searchParams.get("size")) ?? 512;
  const purpose = parseVenuePwaIconPurpose(url.searchParams.get("purpose"));
  // Maskable is only published at 512 in the manifest.
  const renderSize: VenuePwaIconSize = purpose === "maskable" ? 512 : size;
  const renderPurpose: VenuePwaIconPurpose = purpose;

  const venue = await loadVenuePwa(slug);
  const supabaseUrl = getSupabaseServerUrl();
  const customUrl = venue?.iconPath && supabaseUrl ? venueIconUrl(venue.iconPath, supabaseUrl) : null;

  try {
    const source = customUrl ? await fetchVenuePwaIconSource(customUrl) : null;
    const input = source ?? (await loadDefaultVenuePwaIconSource(renderSize === 192 ? 192 : 512));
    const png = await renderVenuePwaIconPng(input, renderSize, renderPurpose);
    return pngResponse(png, source ? "public, max-age=300" : "public, max-age=86400");
  } catch {
    const fallback = await loadDefaultVenuePwaIconSource(512);
    const png = await renderVenuePwaIconPng(fallback, renderSize, renderPurpose);
    return pngResponse(png, "public, max-age=300");
  }
}

function pngResponse(bytes: Buffer, cacheControl: string) {
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
