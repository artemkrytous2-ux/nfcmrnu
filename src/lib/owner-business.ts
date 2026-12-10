import type { SupabaseClient } from "@supabase/supabase-js";

export type OwnerBusinessRow = {
  id: string;
  slug: string;
  is_blocked: boolean;
  is_archived: boolean;
};

/** Resolve the single business owned by this user (owner_id UNIQUE). */
export async function loadOwnBusiness(
  supabase: SupabaseClient,
  ownerId: string,
): Promise<OwnerBusinessRow | null> {
  const { data, error } = await supabase
    .from("businesses")
    .select("id, slug, is_blocked, is_archived")
    .eq("owner_id", ownerId)
    .maybeSingle();

  if (error || !data || typeof data.id !== "string") return null;

  return {
    id: data.id,
    slug: typeof data.slug === "string" ? data.slug.trim().toLowerCase() : "",
    is_blocked: data.is_blocked === true,
    is_archived: data.is_archived === true,
  };
}
