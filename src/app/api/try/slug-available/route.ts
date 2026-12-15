import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { normalizeVenueSlug, validateVenueSlug } from "@/lib/venue-slug";

/**
 * Public slug availability check for /try registration.
 * Does not create anything; uniqueness also enforced by DB unique + RPC on register.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const slug = normalizeVenueSlug(url.searchParams.get("slug"));
  const invalid = validateVenueSlug(slug);
  if (invalid) {
    return Response.json({ ok: false, status: "invalid", available: false, message: invalid }, { status: 400 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json({ ok: false, status: "error", available: false }, { status: 503 });
  }

  const { data, error } = await admin.from("businesses").select("id").eq("slug", slug).maybeSingle();
  if (error) {
    return Response.json({ ok: false, status: "error", available: false }, { status: 500 });
  }

  if (data?.id) {
    return Response.json({
      ok: true,
      available: false,
      status: "slug_taken",
      message: "Такой адрес страницы уже занят",
    });
  }

  return Response.json({ ok: true, available: true, slug });
}
