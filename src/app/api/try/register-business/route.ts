import { syncBusinessCoverageState } from "@/lib/business-coverage";
import { businessKindForCreate } from "@/lib/business-kind";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { requireUserRequest, userRequestDenied } from "@/lib/user-request-server";
import { normalizeVenueSlug, validateVenueName, validateVenueSlug } from "@/lib/venue-slug";

/**
 * Authenticated owner self-registration: real businesses row + trial_14.
 * owner_id always taken from JWT (never from body).
 * RPC: public.register_owner_business_with_trial (migration 82).
 */
export async function POST(request: Request) {
  const access = await requireUserRequest(request);
  if (!access.ok) return userRequestDenied(access);

  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    slug?: unknown;
    kind?: unknown;
  } | null;

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const slug = normalizeVenueSlug(body?.slug);
  const kind = businessKindForCreate(body && "kind" in (body ?? {}) ? body?.kind : undefined);

  const nameError = validateVenueName(name);
  if (nameError) {
    return Response.json({ ok: false, status: "invalid", message: nameError }, { status: 400 });
  }
  const slugError = validateVenueSlug(slug);
  if (slugError) {
    return Response.json({ ok: false, status: "invalid", message: slugError }, { status: 400 });
  }
  if (!kind) {
    return Response.json({ ok: false, status: "invalid", message: "Выберите тип сайта" }, { status: 400 });
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен" },
      { status: 503 },
    );
  }

  // Fail closed if user already owns a venue (also enforced in RPC).
  const existing = await admin
    .from("businesses")
    .select("id, slug")
    .eq("owner_id", access.user.id)
    .maybeSingle();
  if (existing.error) {
    return Response.json({ ok: false, status: "error", message: "Не удалось проверить аккаунт" }, { status: 500 });
  }
  if (existing.data?.id) {
    return Response.json(
      {
        ok: false,
        status: "already_has_business",
        message: "У этого аккаунта уже есть заведение",
        businessId: existing.data.id,
        slug: typeof existing.data.slug === "string" ? existing.data.slug : "",
      },
      { status: 409 },
    );
  }

  const { data: created, error: createError } = await admin.rpc("register_owner_business_with_trial", {
    p_name: name,
    p_slug: slug,
    p_kind: kind,
    p_owner_user_id: access.user.id,
  });

  if (createError) {
    const text = (createError.message ?? "").toLowerCase();
    if (
      text.includes("register_owner_business_with_trial") ||
      text.includes("schema cache") ||
      text.includes("does not exist")
    ) {
      return Response.json(
        {
          ok: false,
          status: "migration_required",
          message: "Примените supabase/safe-migrations/82-register-owner-business-with-trial.sql",
        },
        { status: 503 },
      );
    }
    return Response.json({ ok: false, status: "error", message: "Не удалось создать заведение" }, { status: 500 });
  }

  const payload = created && typeof created === "object" ? (created as Record<string, unknown>) : null;
  if (!payload || payload.ok !== true || typeof payload.business_id !== "string") {
    const status = typeof payload?.status === "string" ? payload.status : "error";
    const message =
      typeof payload?.message === "string" && payload.message.trim()
        ? payload.message.trim()
        : "Не удалось создать заведение";
    const http =
      status === "invalid" || status === "reserved"
        ? 400
        : status === "slug_taken" || status === "already_has_business" || status === "already_used"
          ? 409
          : 500;
    return Response.json({ ok: false, status, message }, { status: http });
  }

  const businessId = payload.business_id;
  // Defense: owner_id in DB must match JWT user (RPC sets it; re-check).
  const { data: row } = await admin
    .from("businesses")
    .select("id, owner_id, slug, status, is_archived")
    .eq("id", businessId)
    .maybeSingle();
  if (!row?.id || row.owner_id !== access.user.id) {
    return Response.json({ ok: false, status: "error", message: "Ошибка привязки владельца" }, { status: 500 });
  }

  await syncBusinessCoverageState(admin, businessId);

  return Response.json({
    ok: true,
    business: {
      id: businessId,
      name: typeof payload.name === "string" ? payload.name : name,
      slug: typeof payload.slug === "string" ? payload.slug : slug,
      kind: typeof payload.kind === "string" ? payload.kind : kind,
      status: typeof payload.status === "string" ? payload.status : "active",
      daysRemaining: typeof payload.days_remaining === "number" ? payload.days_remaining : null,
      planCode: typeof payload.plan_code === "string" ? payload.plan_code : "trial_14",
    },
  });
}
